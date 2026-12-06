import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Plus, X } from "lucide-react";
import { DeleteConfirmModal } from "../../components/Shell";
import { EXTENSIONS, ORIGINAL_EXTENSION, TRACKED_EXTENSIONS } from "../../shared/image-formats";
import { withProjectCensorshipDefaults } from "../censorship/settings";
import { classificationProjectAreas } from "./layout";
import { expandNumberRange, fillNumberRange, findNumberRange, parseNumberRange } from "./number-range";
import { classificationPathRules, editableRule, isGroupSeparator, parseTagValues, pathRuleTokens, storedRule, tagValueLines } from "./path-rule-editor";
import { Progress } from "./Progress";

type RangeMenu = NonNullable<ReturnType<typeof findNumberRange>> & {
  tagId: string;
  input: HTMLTextAreaElement;
  text: string;
  x: number;
  y: number;
};

type RangeFill = ReturnType<typeof fillNumberRange>;
type RangeFillDialog = {
  menu: RangeMenu;
  skip: RangeFill;
  overwrite: RangeFill;
};

type DeleteTarget =
  | { kind: "tag"; id: string; name: string; groupBreaks?: number[] }
  | { kind: "rule"; id: string; name: string };

type RenamePreview = { count: number; originals: number; cleaned: number; unmatched: number; missing: number; rootChanged: boolean; key: string };

const renameProgressLabels = {
  planning: "에셋 저장 경로 확인 중",
  checking: "에셋별 이동 경로 확인 중",
  staging: "1단계 · 파일을 임시 이름으로 이동 중",
  placing: "2단계 · 파일에 새 이름 적용 중",
  recoveringFinalPaths: "새 파일 이름 되돌리는 중",
  recovering: "원래 파일 이름 복구 중"
};

type RenameProgress = { requestId: string; phase: keyof typeof renameProgressLabels; completed: number; total: number };

function makeId() {
  return crypto.randomUUID();
}

function rangeFillError({ count, duplicate }: RangeFill) {
  if (duplicate !== undefined) return `이미 사용 중인 저장값과 겹칩니다 (${duplicate}).`;
  return count ? "" : "이 범위에 사용할 수 있는 번호가 없습니다.";
}

function editableRules(project) {
  const templates = project.pathTemplate.split(/\r?\n/).filter(Boolean);
  return (templates.length ? templates : [""]).map((template) => ({ id: makeId(), text: editableRule(template, project.tags) }));
}

function TagValuesInput({ value, onChange, onContextMenu }: {
  value: string;
  onChange: (text: string) => void;
  onContextMenu: (event: MouseEvent<HTMLTextAreaElement>) => void;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLPreElement>(null);
  const [composing, setComposing] = useState(false);
  const lines = value.split("\n").map((text) => ({
    text,
    style: isGroupSeparator(text) ? "tag-value-divider" : parseNumberRange(text) ? "tag-value-range" : ""
  }));
  const showPreview = !composing && lines.some((line) => line.style);

  function syncPreview() {
    const input = inputRef.current;
    const preview = previewRef.current;
    if (!input || !preview) return;
    preview.scrollTop = input.scrollTop;
    preview.scrollLeft = input.scrollLeft;
  }

  useLayoutEffect(syncPreview, [value, showPreview]);

  return <div className="tag-values-editor">
    {showPreview && <pre className="tag-values-preview" aria-hidden="true" ref={previewRef}>
      {lines.map(({ text, style }, index) => <Fragment key={index}>
        {index > 0 && "\n"}{style ? <span className={style}>{text}</span> : text}
      </Fragment>)}
      {value.endsWith("\n") && "\u200b"}
    </pre>}
    <textarea
      ref={inputRef}
      className={showPreview ? "tag-values-highlighted" : undefined}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onContextMenu={onContextMenu}
      onScroll={syncPreview}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
      placeholder={"키워드=저장값\n---\n키워드=저장값"}
    />
  </div>;
}

function AssetSettings({ project, onSaved, layout, onLayoutChange, onAssetsChanged, onBusyChange }) {
  const [draft, setDraft] = useState(() => withProjectCensorshipDefaults(project));
  const [rules, setRules] = useState(() => editableRules(project));
  const ruleInputs = useRef(new Map<string, HTMLInputElement>());
  const activeRuleId = useRef("");
  const [message, setMessage] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [rangeMenu, setRangeMenu] = useState<RangeMenu | null>(null);
  const [rangeFillDialog, setRangeFillDialog] = useState<RangeFillDialog | null>(null);
  const [skipAssigned, setSkipAssigned] = useState(true);
  const [showProgressModal, setShowProgressModal] = useState(false);
  const [syncingExternal, setSyncingExternal] = useState(false);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [trackedExtension, setTrackedExtension] = useState(".png");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [savePrompt, setSavePrompt] = useState<{ input: typeof draft; preview: RenamePreview } | null>(null);
  const [renameProgress, setRenameProgress] = useState<RenameProgress | null>(null);
  const saveProgressDialog = useRef<HTMLElement>(null);
  const [draftLayout, setDraftLayout] = useState(layout);
  const selectedFill = rangeFillDialog && (skipAssigned ? rangeFillDialog.skip : rangeFillDialog.overwrite);
  const fillError = selectedFill ? rangeFillError(selectedFill) : "";
  const template = rules.map((rule) => storedRule(rule.text, draft.tags)).filter(Boolean).join("\n");
  const pathRules = classificationPathRules(template, draft.tags);
  const { ruleTags, sidebarTagIds, cardTagIds, topbarTagIds } = classificationProjectAreas(draft.tags, pathRules, draftLayout);
  const sidebarTags = ruleTags.filter((tag) => sidebarTagIds.includes(tag.id));
  const topbarTags = ruleTags.filter((tag) => topbarTagIds.includes(tag.id));
  const cardTags = ruleTags.filter((tag) => cardTagIds.includes(tag.id));
  const cardCount = (pathRules[0]?.tags ?? []).filter((tag) => cardTagIds.includes(tag.id))
    .reduce((count, tag) => count * tag.values.length, 1);

  useEffect(() => {
    if (saving && !savePrompt) saveProgressDialog.current?.focus();
  }, [saving, savePrompt]);

  function setTagArea(tagId, area) {
    const nextSidebarTagIds = sidebarTagIds.filter((id) => id !== tagId);
    const nextTopbarTagIds = topbarTagIds.filter((id) => id !== tagId);
    if (area === "sidebar") nextSidebarTagIds.push(tagId);
    if (area === "topbar") nextTopbarTagIds.push(tagId);
    setDraftLayout({ ...draftLayout, sidebarTagIds: nextSidebarTagIds, topbarTagIds: nextTopbarTagIds });
  }

  function editRule(id: string, text: string) {
    setRules((current) => current.map((rule) => rule.id === id ? { ...rule, text } : rule));
    setMessage("");
  }

  function addRule() {
    const id = makeId();
    setRules((current) => [...current, { id, text: "" }]);
    activeRuleId.current = id;
    requestAnimationFrame(() => ruleInputs.current.get(id)?.focus());
  }

  function insertToken(name: string) {
    const rule = rules.find((item) => item.id === activeRuleId.current) ?? rules[0];
    const input = ruleInputs.current.get(rule.id);
    const token = `{${name}}`;
    const start = input?.selectionStart ?? rule.text.length;
    const end = input?.selectionEnd ?? start;
    editRule(rule.id, `${rule.text.slice(0, start)}${token}${rule.text.slice(end)}`);
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  function updateDirectory(value) {
    setMessage("");
    setDraft({ ...draft, savePath: value });
  }

  function updateTag(id, patch) {
    const current = draft.tags.find((tag) => tag.id === id);
    if (current?.name && typeof patch.name === "string" && current.name !== patch.name) {
      const previous = pathRuleTokens([current]);
      const renamed = pathRuleTokens([{ ...current, name: patch.name }]);
      if (renamed.length) {
        const names = new Map(previous.map(({ name }, index) => [name, renamed[index].name]));
        setRules((items) => items.map((rule) => ({
          ...rule, text: rule.text.replace(/\{([^{}]+)\}/g, (token, name) => names.has(name) ? `{${names.get(name)}}` : token)
        })));
      }
    }
    setDraft({ ...draft, tags: draft.tags.map((tag) => tag.id === id ? { ...tag, ...patch } : tag) });
  }

  function updateValues(tag, text) {
    updateTag(tag.id, parseTagValues(tag, text, makeId));
  }

  function showRangeMenu(event: MouseEvent<HTMLTextAreaElement>, tag) {
    const input = event.currentTarget;
    const range = findNumberRange(tagValueLines(tag), input.selectionStart);
    if (!range) {
      setRangeMenu(null);
      return;
    }

    event.preventDefault();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    const bounds = input.getBoundingClientRect();
    setRangeMenu({
      ...range,
      tagId: tag.id,
      input,
      text: input.value,
      x: Math.max(0, Math.min(keyboard ? bounds.left : event.clientX, window.innerWidth - 150)),
      y: Math.max(0, Math.min(keyboard ? bounds.bottom : event.clientY, window.innerHeight - 54))
    });
  }

  function focusRangeInput({ input, start }: RangeMenu) {
    requestAnimationFrame(() => {
      input.focus({ preventScroll: true });
      input.setSelectionRange(start, start);
    });
  }

  function closeRangeFillDialog() {
    if (!rangeFillDialog) return;
    setRangeFillDialog(null);
    focusRangeInput(rangeFillDialog.menu);
  }

  function applyRangeFill(menu: RangeMenu, fill: RangeFill) {
    setRangeFillDialog(null);
    if (menu.input.value !== menu.text) return;
    const error = rangeFillError(fill);
    if (error) {
      setMessage(error);
    } else {
      updateTag(menu.tagId, { values: fill.values });
      setMessage("");
    }
    focusRangeInput(menu);
  }

  function applyNumberRange() {
    if (!rangeMenu) return;
    const { tagId, input, text, lineIndex } = rangeMenu;
    setRangeMenu(null);
    const tag = draft.tags.find((item) => item.id === tagId);
    if (!tag || input.value !== text) return;
    const valueIndex = lineIndex - tagValueLines(tag).slice(0, lineIndex).filter(isGroupSeparator).length;
    const placeholder = tag.values[valueIndex];
    if (!placeholder) return;

    if (rangeMenu.fill) {
      const overwrite = fillNumberRange(tag.values, valueIndex, rangeMenu, false);
      if (overwrite.hasAssignedValues) {
        const skip = fillNumberRange(tag.values, valueIndex, rangeMenu, true);
        setSkipAssigned(true);
        setRangeFillDialog({ menu: rangeMenu, skip, overwrite });
      } else {
        applyRangeFill(rangeMenu, overwrite);
      }
      return;
    }

    const entries = expandNumberRange(rangeMenu).map((number, index) => ({
      id: index === 0 ? placeholder.id : makeId(),
      label: number,
      value: number
    }));
    updateTag(tagId, {
      values: tag.values.toSpliced(valueIndex, 1, ...entries),
      groupBreaks: (tag.groupBreaks ?? []).map((index) => index > valueIndex ? index + entries.length - 1 : index)
    });
    focusRangeInput(rangeMenu);
  }

  useEffect(() => {
    if (!rangeMenu) return;
    const close = () => setRangeMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [rangeMenu]);

  function cleanDraft() {
    const hasValue = (item) => (item.label || "").trim() || (item.value || "").trim();
    return {
      ...draft,
      name: project.name,
      tags: draft.tags.map((tag) => ({
        ...tag,
        values: tag.values.filter(hasValue),
        groupBreaks: (tag.groupBreaks ?? []).map((index) => tag.values.slice(0, index).filter(hasValue).length)
      })),
      pathTemplate: template,
      externalTracking: false
    };
  }

  function finishSaving() {
    setSaving(false);
    onBusyChange(false);
  }

  async function persist(input: typeof draft, preview: RenamePreview, renameFiles = false) {
    setSavePrompt(null);
    const requestId = renameFiles ? makeId() : "";
    let unsubscribe;
    try {
      if (renameFiles) {
        setRenameProgress({ requestId, phase: "planning", completed: 0, total: 0 });
        unsubscribe = window.aaa.projects.onAssetRenameProgress((progress: RenameProgress) => {
          if (progress.requestId === requestId) setRenameProgress(progress);
        });
      }
      const rename = renameFiles ? { requestId, key: preview.key } : undefined;
      const saved = withProjectCensorshipDefaults(await window.aaa.projects.save(input, rename));
      setDraft(saved);
      setRules(editableRules(saved));
      setMessage(renameFiles ? `원본 ${preview.originals.toLocaleString()}개, 검열본 ${preview.cleaned.toLocaleString()}개의 파일 이름을 변경하고 저장했습니다.` : "저장됨");
      onLayoutChange(draftLayout);
      onSaved(saved);
    } catch (reason) { setMessage(reason.message); }
    finally {
      unsubscribe?.();
      setRenameProgress(null);
      finishSaving();
      if (renameFiles) {
        onAssetsChanged();
        setRefreshVersion((current) => current + 1);
      }
    }
  }

  async function save() {
    setMessage("");
    setSaving(true);
    onBusyChange(true);
    try {
      if (!draft.savePath.trim()) throw new Error("에셋 위치를 지정해 주세요.");
      const input = cleanDraft();
      const preview: RenamePreview = await window.aaa.projects.previewAssetRenames(input);
      if (preview.count || preview.unmatched || preview.missing || preview.rootChanged) setSavePrompt({ input, preview });
      else await persist(input, preview);
    } catch (reason) {
      setMessage(reason.message);
      finishSaving();
    }
  }

  function cancelSave() {
    setSavePrompt(null);
    finishSaving();
  }

  function confirmDelete() {
    if (!deleteTarget) return;
    if (deleteTarget.kind === "rule") {
      setRules((current) => current.length > 1 ? current.filter((rule) => rule.id !== deleteTarget.id) : current);
      setMessage("");
    } else {
      const removed = new Set(pathRuleTokens([deleteTarget]).map(({ name }) => name));
      setRules((current) => current.map((rule) => ({
        ...rule, text: rule.text.replace(/\{([^{}]+)\}/g, (token, name) => removed.has(name) ? "" : token)
      })));
      setDraft({ ...draft, tags: draft.tags.filter((tag) => tag.id !== deleteTarget.id) });
    }
    setDeleteTarget(null);
  }

  async function syncExternalFiles() {
    setSyncingExternal(true); setMessage("");
    try {
      await window.aaa.assets.syncExternal(project.id, trackedExtension);
      onAssetsChanged();
      setRefreshVersion((current) => current + 1);
      setMessage("외부 변경 사항 갱신됨");
      setShowSyncModal(false);
    } catch (reason) { setMessage(reason.message); }
    finally { setSyncingExternal(false); }
  }

  return <>{showSyncModal && <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setShowSyncModal(false)}><section className="modal"><div className="modal-heading"><h2>추적할 파일 확장자 선택</h2><button className="modal-close" onClick={() => setShowSyncModal(false)}>×</button></div><label>파일 확장자<select autoFocus value={trackedExtension} onChange={(event) => setTrackedExtension(event.target.value)}>{TRACKED_EXTENSIONS.map((extension) => <option value={extension} key={extension}>{extension.slice(1).toUpperCase()}</option>)}</select></label><div className="modal-actions"><button className="text-button" onClick={() => setShowSyncModal(false)}>취소</button><button className="primary-button" disabled={syncingExternal} onClick={syncExternalFiles}>{syncingExternal ? "갱신 중" : "갱신"}</button></div></section></div>}<div className="settings-layout">
    <div className="settings-column">
      <section className="settings-main"><div className="asset-location-settings"><label>에셋 위치 지정<div className="directory-field"><input readOnly value={draft.savePath} /><button type="button" className="outline-button" onClick={async () => { const value = await window.aaa.chooseDirectory(); if (value) updateDirectory(value); }}>찾아보기</button><button type="button" className="outline-button" disabled={!draft.savePath} onClick={async () => { try { await window.aaa.openDirectory(draft.savePath); setMessage(""); } catch (reason) { setMessage(reason.message); } }}>폴더 열기</button></div></label><label>검열 에셋 저장 형식<select value={draft.censorshipConfig.enabled ? draft.censorshipConfig.outputExtension || ".png" : "none"} onChange={(event) => setDraft({ ...draft, censorshipConfig: { ...draft.censorshipConfig, enabled: event.target.value !== "none", ...(event.target.value !== "none" ? { outputExtension: event.target.value } : {}) } })}><option value="none">검열 없음</option><option value={ORIGINAL_EXTENSION}>원본과 동일</option>{EXTENSIONS.map((extension) => <option value={extension} key={extension}>{extension.slice(1).toUpperCase()}</option>)}</select></label></div></section>
      <section className="classification-settings"><div className="settings-heading"><h2>에셋 분류 기준</h2><button className="outline-button" onClick={() => setDraft({ ...draft, tags: [...draft.tags, { id: makeId(), name: "", values: [{ id: makeId(), label: "", value: "" }] }] })}>＋ 추가</button></div><div className="tag-list">{draft.tags.map((tag) => <article className="tag-card" key={tag.id}><input className="tag-name" value={tag.name} onChange={(event) => updateTag(tag.id, { name: event.target.value })} placeholder="에셋 분류 키워드" />
        <TagValuesInput
          value={tagValueLines(tag).join("\n")}
          onChange={(text) => updateValues(tag, text)}
          onContextMenu={(event) => showRangeMenu(event, tag)}
        />
        <button className="remove-button" aria-label={`${tag.name || "에셋 분류 기준"} 삭제`} onClick={() => setDeleteTarget({ ...tag, kind: "tag" })}>×</button></article>)}</div></section>
      <section className="classification-settings"><div className="settings-heading"><h2>표시 영역</h2></div><p>저장 규칙에 포함된 각 기준을 표시할 영역을 선택하세요.</p><div className="classification-area-options">{ruleTags.map((tag) => { const area = sidebarTagIds.includes(tag.id) ? "sidebar" : topbarTagIds.includes(tag.id) ? "topbar" : "card"; return <article className="classification-area-row" key={tag.id}><span className="classification-area-meta"><strong>{tag.name}</strong><small>{tag.values.length}개 값</small></span><div className="classification-area-choices" role="radiogroup" aria-label={`${tag.name} 표시 영역`}>{[["sidebar", "사이드바"], ["topbar", "상단바"], ["card", "카드"]].map(([value, label]) => <button type="button" role="radio" aria-checked={area === value} className={area === value ? "active" : ""} key={value} onClick={() => setTagArea(tag.id, value)}>{label}</button>)}</div></article>; })}</div><div className="classification-view-summary"><span>현재 배치</span><strong>사이드바 {sidebarTags.length} · 상단바 {topbarTags.length} · 카드 {cardTags.length}</strong>{pathRules.length === 1 && <small>카드 {cardCount.toLocaleString()}개</small>}</div></section>
    </div>
    <aside className="settings-side-column">
      <section className="rule-card">
        <div className="rule-heading">
          <h2>에셋 저장 규칙</h2>
          <button type="button" className="icon-button outline-button" aria-label="규칙 추가" title="규칙 추가" onClick={addRule}>
            <Plus size={18} />
          </button>
        </div>
        {rules.map((rule, index) => <div className="asset-rule-row" key={rule.id}>
          <div className="rule-text-field">
            <input
              ref={(input) => {
                if (input) ruleInputs.current.set(rule.id, input);
                else ruleInputs.current.delete(rule.id);
              }}
              aria-label={`저장 규칙 ${index + 1}`}
              value={rule.text}
              onFocus={() => { activeRuleId.current = rule.id; }}
              onChange={(event) => editRule(rule.id, event.target.value)}
              spellCheck="false"
            />
            <span>.확장자</span>
          </div>
          <button
            type="button"
            className="icon-button"
            disabled={rules.length === 1}
            aria-label={`저장 규칙 ${index + 1} 삭제`}
            onClick={() => setDeleteTarget({ kind: "rule", id: rule.id, name: rule.text.trim() || `저장 규칙 ${index + 1}` })}
          >
            <X size={16} />
          </button>
        </div>)}
        <div className="token-list">{pathRuleTokens(draft.tags).map(({ token, name }) =>
          <button type="button" key={token} onClick={() => insertToken(name)}>{name}</button>
        )}</div>

        {message && <p className={message === "저장됨" || message.endsWith("갱신됨") || message.endsWith("변경하고 저장했습니다.") ? "success" : "error"}>{message}</p>}
        <button className="primary-button full" disabled={saving || !draft.savePath} onClick={save}>{saving ? "저장 중" : project.savePath ? "설정 저장" : "에셋 활성화"}</button>
      </section>
      <section className="progress-launch-card"><h2>에셋 작업률</h2><button className="outline-button full" disabled={!project.savePath} onClick={() => setShowProgressModal(true)}>에셋 작업률 확인</button>{showProgressModal && <div className="modal-backdrop progress-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setShowProgressModal(false)}><section className="modal progress-modal"><div className="modal-heading"><h2>에셋 작업률</h2><button className="modal-close" onClick={() => setShowProgressModal(false)}>×</button></div><div className="progress-modal-content"><Progress project={project} refreshVersion={refreshVersion} /></div></section></div>}</section><section className="progress-launch-card"><h2>외부 변경 추적</h2><button className="outline-button full" disabled={syncingExternal || saving || !project.savePath || draft.savePath !== project.savePath} onClick={() => setShowSyncModal(true)}>{syncingExternal ? "갱신 중" : "외부 변경 추적 갱신"}</button>{draft.savePath !== project.savePath && <p>변경한 에셋 위치를 먼저 저장해 주세요.</p>}</section>
    </aside>
  </div>
    {savePrompt && createPortal(<div className="modal-backdrop">
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="asset-rename-confirm-title" onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          cancelSave();
        }
      }}>
        <div className="modal-heading"><h2 id="asset-rename-confirm-title">{savePrompt.preview.count ? "에셋 파일 이름도 변경할까요?" : "에셋 설정 저장"}</h2></div>
        {savePrompt.preview.count > 0 && <p>프로젝트 전체에서 이름을 변경할 파일은 원본 {savePrompt.preview.originals.toLocaleString()}개, 검열본 {savePrompt.preview.cleaned.toLocaleString()}개입니다.</p>}
        {savePrompt.preview.unmatched > 0 && <p>새 규칙에 연결할 수 없는 에셋 {savePrompt.preview.unmatched.toLocaleString()}개는 기존 경로에 남습니다.</p>}
        {savePrompt.preview.missing > 0 && <p>등록된 파일을 찾을 수 없는 에셋 {savePrompt.preview.missing.toLocaleString()}개는 변경 대상에서 제외됩니다.</p>}
        {savePrompt.preview.rootChanged && <p>에셋 위치가 바뀌므로 기존 파일은 현재 폴더에 남습니다.</p>}
        <div className="modal-actions">
          <button type="button" className="text-button" autoFocus onClick={cancelSave}>취소</button>
          <button type="button" className={savePrompt.preview.count ? "outline-button" : "primary-button"} onClick={() => persist(savePrompt.input, savePrompt.preview)}>설정만 저장</button>
          {savePrompt.preview.count > 0 && <button type="button" className="primary-button" onClick={() => persist(savePrompt.input, savePrompt.preview, true)}>파일 이름 변경 후 저장</button>}
        </div>
      </section>
    </div>, document.body)}
    {saving && !savePrompt && createPortal(<div className="modal-backdrop">
      <section className="modal" ref={saveProgressDialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="asset-rename-progress-title">
        <div className="modal-heading"><h2 id="asset-rename-progress-title">{renameProgress ? "에셋 파일 이름 변경" : "에셋 설정 저장"}</h2></div>
        <p role="status">{renameProgress ? renameProgressLabels[renameProgress.phase] : "에셋 설정과 파일 경로 확인 중"}</p>
        {renameProgress?.total > 0 && <>
          <div className="progress-track" role="progressbar" aria-label={renameProgressLabels[renameProgress.phase]} aria-valuemin={0} aria-valuemax={renameProgress.total} aria-valuenow={renameProgress.completed}>
            <div className="progress-fill" style={{ width: `${renameProgress.completed / renameProgress.total * 100}%` }} />
          </div>
          <p>{renameProgress.phase === "checking" ? "에셋" : "파일"} {renameProgress.completed.toLocaleString()} / {renameProgress.total.toLocaleString()}개</p>
        </>}
      </section>
    </div>, document.body)}
    {deleteTarget && <DeleteConfirmModal
      title={deleteTarget.kind === "rule" ? "에셋 저장 규칙 삭제" : "에셋 분류 기준 삭제"}
      target={deleteTarget.name || "이름 없는 에셋 분류 기준"}
      onClose={() => setDeleteTarget(null)}
      onConfirm={confirmDelete}
    />}
    {rangeFillDialog && selectedFill && <div className="modal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) closeRangeFillDialog();
    }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="asset-range-fill-title" onKeyDown={(event) => {
        if (event.key === "Escape") closeRangeFillDialog();
      }}>
        <div className="modal-heading">
          <h2 id="asset-range-fill-title">기존 저장값 처리</h2>
          <button type="button" className="modal-close icon-button" aria-label="닫기" onClick={closeRangeFillDialog}><X size={18} /></button>
        </div>
        <div className="asset-range-fill-options" role="radiogroup" aria-labelledby="asset-range-fill-title">
          <label><input type="radio" name="asset-range-fill" autoFocus checked={skipAssigned} onChange={() => setSkipAssigned(true)} />건너뛰기</label>
          <label><input type="radio" name="asset-range-fill" checked={!skipAssigned} onChange={() => setSkipAssigned(false)} />덮어쓰기</label>
        </div>
        {fillError && <p className="error" role="alert">{fillError}</p>}
        <div className="modal-actions">
          <button type="button" className="text-button" onClick={closeRangeFillDialog}>취소</button>
          <button type="button" className="primary-button" disabled={Boolean(fillError)} onClick={() => applyRangeFill(rangeFillDialog.menu, selectedFill)}>적용</button>
        </div>
      </section>
    </div>}
    {rangeMenu && createPortal(
      <div className="asset-range-context-menu" style={{ left: rangeMenu.x, top: rangeMenu.y }} onPointerDown={(event) => event.stopPropagation()}>
        <button
          type="button"
          autoFocus
          onBlur={() => setRangeMenu(null)}
          onClick={applyNumberRange}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            setRangeMenu(null);
            rangeMenu.input.focus({ preventScroll: true });
          }}
        >{rangeMenu.fill ? "저장값에 번호 붙이기" : "숫자 범위 자동완성"}</button>
      </div>,
      document.body
    )}
  </>;
}

export { AssetSettings };
