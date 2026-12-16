import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Palette, Pencil, ScrollText, Search, X } from "lucide-react";
import { classificationAssetGroups, classificationProjectAreas } from "../features/classification/layout";
import { classificationPathRules } from "../features/classification/path-rule-editor";
import { censorshipList } from "../features/censorship/asset-list";
import { ManualCensorEditor } from "../features/censorship/ManualCensorEditor";
import { ModelTargetsField } from "../features/censorship/ModelTargetsField";
import { flushCensorEdits } from "../features/censorship/edit-flushers";
import { saveQuickSelectionSettings, savedQuickSelectionSettings } from "../features/censorship/quick-selection/settings";
import { savedCensorshipSettings } from "../features/censorship/settings";
import { matchesInputShortcut, savedCensorShortcuts } from "../preferences/shortcuts";

function aiLogTime(timestamp) {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("ko-KR", { hour12: false });
}

function normalizedSearchText(value) {
  return String(value || "").normalize("NFKC").replaceAll("\\", "/").toLocaleLowerCase();
}

function Censorship({ project, layout }) {
  const [assets, setAssets] = useState([]);
  const [filter, setFilter] = useState("all");
  const [selectedId, setSelectedId] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState(new Set<string>());
  const listRequest = useRef(0);
  const [listEditing, setListEditing] = useState(false);
  const [listSelectedIds, setListSelectedIds] = useState([]);
  const listSelectionAnchorId = useRef<string | null>(null);
  const [listTargetStatus, setListTargetStatus] = useState("unreviewed");
  const [listEditSaving, setListEditSaving] = useState(false);
  const [listResetConfirmOpen, setListResetConfirmOpen] = useState(false);
  const [aiModal, setAiModal] = useState(false);
  const [aiScope, setAiScope] = useState("unreviewed");
  const [aiSelectedIds, setAiSelectedIds] = useState([]);
  const [aiManualSearch, setAiManualSearch] = useState("");
  const [aiSettings, setAiSettings] = useState(() => savedCensorshipSettings());
  const [aiRunning, setAiRunning] = useState(false);
  const [aiCancelling, setAiCancelling] = useState(false);
  const [aiProgress, setAiProgress] = useState(null);
  const [aiError, setAiError] = useState("");
  const [editorError, setEditorError] = useState("");
  const [aiResult, setAiResult] = useState(null);
  const [aiLogModal, setAiLogModal] = useState(false);
  const [aiCompletionLog, setAiCompletionLog] = useState(false);
  const [aiLogs, setAiLogs] = useState([]);
  const [aiLogError, setAiLogError] = useState("");
  const [aiRuntimeAvailable, setAiRuntimeAvailable] = useState(false);
  const shortcuts = savedCensorShortcuts();
  const [editorSettings, setEditorSettings] = useState(() => {
    const censorshipSettings = savedCensorshipSettings();
    return {
      mode: "brush", tool: censorshipSettings.method, shape: censorshipSettings.shape, color: censorshipSettings.color,
      size: censorshipSettings.size, hardness: censorshipSettings.hardness, opacity: censorshipSettings.opacity,
      ...savedQuickSelectionSettings()
    };
  });
  const { quickSensitivity, quickAntialiasing, quickExpansion } = editorSettings;
  useEffect(() => {
    saveQuickSelectionSettings({ quickSensitivity, quickAntialiasing, quickExpansion });
  }, [quickSensitivity, quickAntialiasing, quickExpansion]);
  const load = useCallback(async () => {
    const request = ++listRequest.current;
    const assets = await window.aaa.assets.listForCensorship(project.id);
    if (request === listRequest.current) setAssets(assets);
  }, [project.id]);
  useEffect(() => {
    let active = true;
    load().catch((error) => { if (active) setEditorError(error.message); });
    return () => { active = false; listRequest.current++; };
  }, [load, project.updatedAt]);
  useEffect(() => {
    let active = true;
    const updateAvailability = (status) => { if (active) setAiRuntimeAvailable(Boolean(status?.available)); };
    const refreshAvailability = () => window.aaa.aiRuntime.status().then(updateAvailability).catch(() => updateAvailability(null));
    const handleRuntimeChange = (event) => updateAvailability(event.detail);
    refreshAvailability();
    window.addEventListener("aaa-ai-runtime-changed", handleRuntimeChange);
    return () => { active = false; window.removeEventListener("aaa-ai-runtime-changed", handleRuntimeChange); };
  }, []);
  const groups = useMemo(() => {
    const rules = classificationPathRules(project.pathTemplate, project.tags);
    const areas = classificationProjectAreas(project.tags, rules, layout);
    return classificationAssetGroups(assets, rules, areas);
  }, [assets, project.pathTemplate, project.tags, layout.sidebarTagIds, layout.topbarTagIds]);
  const eligibleAssets = useMemo(() => groups.flatMap((group) => group.assets), [groups]);
  const { filteredGroups, visibleListIds, selected, previousId, nextId } = useMemo(
    () => censorshipList(groups, { filter, selectedId, listEditing, collapsedGroups }),
    [groups, filter, selectedId, listEditing, collapsedGroups]
  );
  const checkedIds = new Set(listSelectedIds);
  const allVisibleListSelected = visibleListIds.length > 0 && visibleListIds.every((id) => checkedIds.has(id));

  function toggleGroup(key: string) {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function selectAsset(id) {
    if (!id || id === selected?.id) return;
    try { await flushCensorEdits(); setEditorError(""); setSelectedId(id); }
    catch (error) { setEditorError(`현재 이미지 저장에 실패해 이동하지 않았습니다: ${error.message}`); }
  }
  async function changeFilter(value) {
    try { await flushCensorEdits(); setEditorError(""); setFilter(value); setSelectedId(""); }
    catch (error) { setEditorError(`현재 이미지 저장에 실패해 필터를 변경하지 않았습니다: ${error.message}`); }
  }
  useEffect(() => { if (selected?.id && selected.id !== selectedId) setSelectedId(selected.id); }, [selected?.id, selectedId]);
  useEffect(() => {
    if (listEditing || !selected?.id) return undefined;
    const frame = requestAnimationFrame(() => document.querySelector(".censorship-file-group > button.active")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [selected?.id, listEditing, filter]);
  useEffect(() => {
    const listener = (event) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName) || !visibleListIds.length) return;
      if (matchesInputShortcut(event, shortcuts.previous)) {
        event.preventDefault();
        selectAsset(previousId);
      } else if (matchesInputShortcut(event, shortcuts.next)) {
        event.preventDefault();
        selectAsset(nextId);
      }
    };
    window.addEventListener("keydown", listener);
    window.addEventListener("wheel", listener, { passive: false });
    return () => {
      window.removeEventListener("keydown", listener);
      window.removeEventListener("wheel", listener);
    };
  }, [visibleListIds, previousId, nextId, selected?.id, shortcuts]);
  useEffect(() => window.aaa.assets.onAiProgress(setAiProgress), []);
  useEffect(() => {
    if (!aiRunning) return undefined;
    const block = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    window.addEventListener("keydown", block, true);
    window.addEventListener("wheel", block, { capture: true, passive: false });
    return () => { window.removeEventListener("keydown", block, true); window.removeEventListener("wheel", block, true); };
  }, [aiRunning]);
  const labels = { unreviewed: "대기", auto: "자동완료", manual: "수동완료", failed: "실패" };
  const aiTargets = aiScope === "all" ? eligibleAssets : aiScope === "manual" ? eligibleAssets.filter((asset) => aiSelectedIds.includes(asset.id)) : eligibleAssets.filter((asset) => asset.reviewStatus === aiScope);
  const aiManualSearchTerm = normalizedSearchText(aiManualSearch.trim());
  const aiManualAssets = aiScope !== "manual" || !aiManualSearchTerm ? eligibleAssets : eligibleAssets.filter((asset) => normalizedSearchText(asset.relativePath).includes(aiManualSearchTerm));
  const progressPercent = !aiProgress ? 0 : aiProgress.stage === "loading" ? 5 : aiProgress.stage === "detecting" ? 10 + Math.round(55 * aiProgress.completed / Math.max(1, aiProgress.total)) : 65 + Math.round(35 * aiProgress.completed / Math.max(1, aiProgress.total));

  function openAiModal() {
    if (!aiRuntimeAvailable) return;
    setAiSettings(savedCensorshipSettings());
    setAiScope("unreviewed");
    setAiSelectedIds([]);
    setAiManualSearch("");
    setAiError("");
    setAiResult(null);
    setAiProgress(null);
    setAiModal(true);
  }

  async function openAiLogModal() {
    setAiLogError("");
    setAiCompletionLog(false);
    setAiLogModal(true);
    try { setAiLogs(await window.aaa.assets.aiLogs()); }
    catch (error) { setAiLogError(error.message); }
  }

  function closeAiLogModal() {
    setAiLogModal(false);
    if (!aiCompletionLog) return;
    setAiCompletionLog(false);
    setAiModal(false);
    setAiProgress(null);
  }

  function toggleAiSelection(id) {
    setAiSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function toggleListEditing() {
    setListEditing((current) => !current);
    setListSelectedIds([]);
    listSelectionAnchorId.current = null;
    setEditorError("");
  }

  function toggleListSelection(id, event) {
    const anchorIndex = visibleListIds.indexOf(listSelectionAnchorId.current);
    const clickedIndex = visibleListIds.indexOf(id);
    if (event.shiftKey && anchorIndex >= 0 && clickedIndex >= 0) {
      const start = Math.min(anchorIndex, clickedIndex);
      const end = Math.max(anchorIndex, clickedIndex);
      const rangeIds = visibleListIds.slice(start, end + 1);
      setListSelectedIds((current) => [...new Set([...current, ...rangeIds])]);
      return;
    }
    listSelectionAnchorId.current = id;
    setListSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function toggleVisibleListSelection() {
    const visibleIds = new Set(visibleListIds);
    setListSelectedIds((current) => allVisibleListSelected ? current.filter((id) => !visibleIds.has(id)) : [...new Set([...current, ...visibleListIds])]);
    listSelectionAnchorId.current = null;
  }

  async function applyListStatus() {
    if (!listSelectedIds.length || listEditSaving) return;
    if (listTargetStatus === "reset") {
      setListResetConfirmOpen(true);
      return;
    }
    setListEditSaving(true);
    setEditorError("");
    try {
      await flushCensorEdits();
      await Promise.all(listSelectedIds.map((id) => window.aaa.assets.setReview(id, listTargetStatus, listTargetStatus === "unreviewed" ? { preserveCensored: true } : undefined)));
      await load();
      setSelectedId("");
      setListSelectedIds([]);
      listSelectionAnchorId.current = null;
    } catch (error) { setEditorError(`상태를 변경하지 못했습니다: ${error.message}`); }
    finally { setListEditSaving(false); }
  }

  async function resetSelectedWork() {
    if (!listSelectedIds.length || listEditSaving) return;
    setListEditSaving(true);
    setEditorError("");
    try {
      await flushCensorEdits();
      await Promise.all(listSelectedIds.map((id) => window.aaa.assets.setReview(id, "unreviewed", { preserveCensored: false })));
      await load();
      setSelectedId("");
      setListSelectedIds([]);
      listSelectionAnchorId.current = null;
      setListTargetStatus("unreviewed");
    } catch (error) { setEditorError(`작업을 초기화하지 못했습니다: ${error.message}`); }
    finally {
      setListEditSaving(false);
      setListResetConfirmOpen(false);
    }
  }

  async function startAiCensorship() {
    if (!aiTargets.length) { setAiError("작업할 이미지를 선택해 주세요."); return; }
    if (!Array.isArray(aiSettings.targets) || !aiSettings.targets.length) { setAiError("검열 대상을 하나 이상 선택해 주세요."); return; }
    if (!aiSettings.modelPath?.toLowerCase().endsWith(".pt")) { setAiError("설정에서 .pt 모델 파일을 지정해 주세요."); return; }
    setAiError("");
    setAiResult(null);
    setAiRunning(true);
    setAiProgress({ stage: "loading", completed: 0, total: aiTargets.length, message: "AI 모델 불러오는 중" });
    try {
      const result = await window.aaa.assets.aiCensor({ projectId: project.id, assetIds: aiTargets.map((asset) => asset.id), settings: aiSettings });
      setAiResult(result);
      await load();
    } catch (reason) { setAiError(reason.message); }
    finally {
      setAiCancelling(false);
      setAiLogError("");
      try { setAiLogs(await window.aaa.assets.aiLogs()); }
      catch (error) { setAiLogError(error.message); }
      setAiCompletionLog(true);
      setAiLogModal(true);
      setAiRunning(false);
    }
  }

  async function cancelAiCensorship() {
    if (!aiRunning || aiCancelling) return;
    setAiCancelling(true);
    setAiProgress((current) => ({ ...(current || {}), message: "AI 검열 작업 취소 중" }));
    try { await window.aaa.assets.cancelAi(); }
    catch (reason) { setAiError(reason.message); setAiCancelling(false); }
  }


  return <><div className="censorship-workspace"><aside className="censorship-sidebar"><div><div className="ai-censorship-actions"><button className="primary-button full" disabled={!aiRuntimeAvailable} title={aiRuntimeAvailable ? "" : "AI 검열 패키지가 설치되어 있지 않습니다."} onClick={openAiModal}>AI 검열</button><button className="outline-button ai-log-button" aria-label="AI 검열 로그" data-tooltip="로그" onClick={openAiLogModal}><ScrollText size={17} /></button></div>{editorError && <p className="error">{editorError}</p>}</div><div className="censorship-list-tools"><div className="censorship-list-filter"><select aria-label="검열 상태 필터" value={filter} disabled={listEditSaving} onChange={(event) => changeFilter(event.target.value)}><option value="all">전체</option><option value="unreviewed">대기</option><option value="auto">자동완료</option><option value="manual">수동완료</option><option value="failed">실패</option></select><button className={`outline-button censorship-list-edit-button ${listEditing ? "active" : ""}`} aria-label={listEditing ? "목록 편집 종료" : "목록 편집"} data-tooltip={listEditing ? "편집 종료" : "편집"} disabled={listEditSaving} onClick={toggleListEditing}>{listEditing ? <X size={17} /> : <Pencil size={16} />}</button></div>{listEditing && <div className="censorship-bulk-editor"><button className="outline-button censorship-select-all-button" aria-label={allVisibleListSelected ? "현재 목록 전체 선택 해제" : "현재 목록 전체 선택"} title={allVisibleListSelected ? "전체 선택 해제" : "전체 선택"} disabled={!visibleListIds.length || listEditSaving} onClick={toggleVisibleListSelection}><span className={`censorship-list-check ${allVisibleListSelected ? "checked" : ""}`}>{allVisibleListSelected && <Check size={12} />}</span></button><select aria-label="변경할 검열 상태 또는 작업" value={listTargetStatus} disabled={listEditSaving} onChange={(event) => setListTargetStatus(event.target.value)}><option value="unreviewed">대기</option><option value="auto">자동완료</option><option value="manual">수동완료</option><option value="failed">실패</option><option value="reset">작업 초기화</option></select><button className="primary-button" disabled={!listSelectedIds.length || listEditSaving} onClick={applyListStatus}>변경</button></div>}</div>
      <div className={`censorship-file-list ${listEditing ? "editing" : ""}`}>
        {filteredGroups.map((group) => {
          const checkedCount = listEditing ? group.assets.filter((asset) => checkedIds.has(asset.id)).length : 0;
          return <div className="censorship-file-group" key={group.key}>
            <div className="censorship-group-heading">
              <button type="button" aria-expanded={!group.collapsed} onClick={() => toggleGroup(group.key)}>
                {group.collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                <strong title={group.label}>{group.label}</strong>
                <span>{checkedCount ? `${checkedCount} / ` : ""}{group.assets.length}</span>
              </button>
            </div>
            {!group.collapsed && group.assets.map((asset) => {
              const checked = checkedIds.has(asset.id);
              const active = listEditing ? checked : selected?.id === asset.id;
              return <button className={active ? "active" : ""} key={asset.id} title={asset.relativePath}
                onClick={(event) => listEditing ? toggleListSelection(asset.id, event) : selectAsset(asset.id)}>
                {listEditing
                  ? <span className={`censorship-list-check ${checked ? "checked" : ""}`}>{checked && <Check size={12} />}</span>
                  : <span className={`review-dot ${asset.reviewStatus}`} />}
                <span>{asset.relativePath}</span>
                <small>{labels[asset.reviewStatus]}</small>
              </button>;
            })}
          </div>;
        })}
      </div>
    </aside><main className="censorship-main">{selected ? <ManualCensorEditor key={selected.id} asset={selected} project={project} editorSettings={editorSettings} onEditorSettingsChange={setEditorSettings} embedded onSaved={load} onSaveError={setEditorError} onReset={async () => { await window.aaa.assets.setReview(selected.id, "unreviewed"); await load(); }} onMarkManual={async () => { await window.aaa.assets.setReview(selected.id, "manual"); await load(); }} /> : <div className="empty-state">이미지가 없습니다.</div>}</main></div>
    {listResetConfirmOpen && <div className="modal-backdrop"><section className="modal delete-modal"><div className="modal-heading"><h2>작업 초기화</h2><button className="modal-close icon-button" aria-label="닫기" disabled={listEditSaving} onClick={() => setListResetConfirmOpen(false)}><X size={18} /></button></div><p><strong>선택한 에셋 {listSelectedIds.length}개</strong><span>상태와 자동·수동 검열 결과를 모두 원본 상태로 초기화합니다.</span><span>이 작업은 되돌릴 수 없습니다.</span></p><div className="modal-actions"><button className="text-button" disabled={listEditSaving} onClick={() => setListResetConfirmOpen(false)}>취소</button><button className="danger-button" disabled={listEditSaving} onClick={resetSelectedWork}>{listEditSaving ? "초기화 중…" : "작업 초기화"}</button></div></section></div>}
    {aiLogModal && <div className={`modal-backdrop ai-log-backdrop ${aiCompletionLog ? "completion" : ""}`} onMouseDown={(event) => { if (!aiCompletionLog && event.target === event.currentTarget) closeAiLogModal(); }}>{aiCompletionLog && <div className="ai-window-drag-region" aria-hidden="true" />}<section className="modal ai-log-modal">
      <div className="modal-heading"><h2>{aiCompletionLog ? "AI 검열 작업 로그" : "AI 검열 로그"}</h2>{!aiCompletionLog && <button className="modal-close" onClick={closeAiLogModal}>×</button>}</div>
      {aiLogError ? <p className="error">{aiLogError}</p> : aiLogs.length ? <div className="ai-log-list">{[...aiLogs].reverse().map((entry) => <div className={`ai-log-entry ${entry.level}`} key={entry.id}><time>{aiLogTime(entry.timestamp)}</time><span>{entry.message}</span></div>)}</div> : <div className="empty-state">로그가 없습니다.</div>}
      {aiCompletionLog && <div className="modal-actions"><button className="primary-button" onClick={closeAiLogModal}>확인</button></div>}
    </section></div>}
    {aiModal && <div className={`modal-backdrop ai-censorship-backdrop ${aiRunning || aiCompletionLog ? "privacy" : ""}`} onMouseDown={(event) => { if (!aiRunning && !aiCompletionLog && event.target === event.currentTarget) setAiModal(false); }}>{(aiRunning || aiCompletionLog) && <div className="ai-window-drag-region" aria-hidden="true" />}<section className="modal ai-censorship-modal">
      <div className="modal-heading"><h2>AI 검열 작업</h2>{!aiRunning && !aiCompletionLog && <button className="modal-close" onClick={() => setAiModal(false)}>×</button>}</div>
      {aiRunning || aiCompletionLog ? <div className="ai-job-progress"><strong>{aiProgress?.message || "작업 준비 중"}</strong><div className="progress-track"><div className="progress-fill censorship" style={{ width: `${progressPercent}%` }} /></div><span>{progressPercent}%</span><p>{aiCompletionLog ? "작업이 종료되었습니다." : aiCancelling ? "실행 중인 AI 프로세스를 종료하고 있습니다." : "AI 검열 작업을 진행하고 있습니다."}</p>{aiRunning && <button className="danger-button" disabled={aiCancelling} onClick={cancelAiCensorship}>{aiCancelling ? "취소 중" : "작업 취소"}</button>}</div> : <>
        <section className="ai-job-section"><h3>작업 범위</h3><div className="ai-scope-layout">
          <div className="ai-scope-panel"><label className="ai-scope-field"><select aria-label="작업 범위" value={aiScope} onChange={(event) => setAiScope(event.target.value)}><option value="all">전체 ({eligibleAssets.length})</option><option value="unreviewed">대기 중 ({eligibleAssets.filter((asset) => asset.reviewStatus === "unreviewed").length})</option><option value="failed">실패 ({eligibleAssets.filter((asset) => asset.reviewStatus === "failed").length})</option><option value="manual">수동 선택 ({aiSelectedIds.length})</option></select></label><p className="ai-selection-count">선택된 이미지 {aiTargets.length}개</p></div>
          <div className="ai-file-picker">{aiScope === "manual" && <div className="ai-file-picker-search"><Search size={15} aria-hidden="true" /><input aria-label="수동 선택 파일 검색" placeholder="파일 검색" value={aiManualSearch} onChange={(event) => setAiManualSearch(event.target.value)} /></div>}{(aiScope === "manual" ? aiManualAssets : aiTargets).length ? (aiScope === "manual" ? aiManualAssets.map((asset) => <div className="ai-file-picker-row selectable" key={asset.id} onClick={() => toggleAiSelection(asset.id)}><input type="checkbox" aria-label={`${asset.relativePath} 선택`} checked={aiSelectedIds.includes(asset.id)} onClick={(event) => event.stopPropagation()} onChange={() => toggleAiSelection(asset.id)} /><span>{asset.relativePath}</span><small className={asset.reviewStatus}>{labels[asset.reviewStatus]}</small></div>) : aiTargets.map((asset) => <div className="ai-file-picker-row" key={asset.id}><i className="ai-checkbox-placeholder" aria-hidden="true" /><span>{asset.relativePath}</span><small className={asset.reviewStatus}>{labels[asset.reviewStatus]}</small></div>)) : <div className="ai-file-picker-empty">{aiScope === "manual" && aiManualSearch.trim() ? "검색 결과가 없습니다." : "파일이 없습니다."}</div>}</div>
        </div></section>
        <section className="ai-job-section"><h3>모델 설정</h3><div className="ai-settings-grid">
          <label className="wide">모델 파일<div className="directory-field"><input readOnly value={aiSettings.modelPath || ""} /><button className="outline-button" onClick={async () => { const modelPath = await window.aaa.chooseModel(); if (modelPath) setAiSettings({ ...aiSettings, modelPath }); }}>찾아보기</button></div></label>
          <ModelTargetsField className="wide" modelPath={aiSettings.modelPath} targets={aiSettings.targets} onChange={(targets) => setAiSettings((current) => ({ ...current, targets }))} />
          <label>입력 해상도<input type="number" min="320" max="4096" step="32" value={aiSettings.imageSize || 1024} onChange={(event) => setAiSettings({ ...aiSettings, imageSize: Math.max(320, Math.min(4096, Number(event.target.value) || 1024)) })} /></label>
          <label>탐지 신뢰도<div className="number-with-unit"><input type="number" min="1" max="100" value={aiSettings.confidence || 50} onChange={(event) => setAiSettings({ ...aiSettings, confidence: Math.max(1, Math.min(100, Number(event.target.value) || 1)) })} /><span>%</span></div></label>
        </div></section>
        <section className="ai-job-section"><h3>브러쉬 설정</h3><div className="ai-settings-grid">
          <label>방식<select value={aiSettings.method} onChange={(event) => setAiSettings({ ...aiSettings, method: event.target.value })}><option value="solid">단색</option><option value="blur">블러</option><option value="mosaic">모자이크</option></select></label>
          <label onClick={(event) => { if (!(event.target as Element).closest(".brush-color-control")) event.preventDefault(); }}>색상<div className={`brush-color-control ${aiSettings.method !== "solid" ? "disabled" : ""}`}><span aria-hidden="true"><Palette size={17} /></span><input type="color" aria-label="AI 검열 브러쉬 색상" disabled={aiSettings.method !== "solid"} value={aiSettings.color} onChange={(event) => setAiSettings({ ...aiSettings, color: event.target.value })} /></div></label>
          <label>경도<div className="number-with-unit"><input type="number" min="0" max="100" value={aiSettings.hardness} onChange={(event) => setAiSettings({ ...aiSettings, hardness: Math.max(0, Math.min(100, Number(event.target.value) || 0)) })} /><span>%</span></div></label>
          <label>불투명도<div className="number-with-unit"><input type="number" min="0" max="100" value={aiSettings.opacity} onChange={(event) => setAiSettings({ ...aiSettings, opacity: Math.max(0, Math.min(100, Number(event.target.value) || 0)) })} /><span>%</span></div></label>
          <label>마스크 확장<div className="number-with-unit"><input type="number" min="0" max="100" value={aiSettings.dilation || 0} onChange={(event) => setAiSettings({ ...aiSettings, dilation: Math.max(0, Math.min(100, Number(event.target.value) || 0)) })} /><span>px</span></div></label>
        </div></section>
        {aiResult && <p className="success">완료 · 성공 {aiResult.succeeded}개 · 실패 {aiResult.failed}개</p>}{aiError && <p className="error">{aiError}</p>}
        <div className="modal-actions"><button className="text-button" onClick={() => setAiModal(false)}>닫기</button><button className="primary-button" disabled={!aiTargets.length} onClick={startAiCensorship}>작업 시작</button></div>
      </>}
    </section></div>}
  </>;
}

export { Censorship };
