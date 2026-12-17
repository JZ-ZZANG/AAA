import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Pencil, X } from "lucide-react";
import { classificationAssetGroups, classificationProjectAreas } from "../features/classification/layout";
import { classificationPathRules } from "../features/classification/path-rule-editor";
import { censorshipList } from "../features/censorship/asset-list";
import { ManualCensorEditor } from "../features/censorship/ManualCensorEditor";
import { flushCensorEdits } from "../features/censorship/edit-flushers";
import { saveQuickSelectionSettings, savedQuickSelectionSettings } from "../features/censorship/quick-selection/settings";
import { savedCensorshipSettings } from "../features/censorship/settings";
import { matchesInputShortcut, savedCensorShortcuts } from "../preferences/shortcuts";

function Censorship({ project, layout, sidebarCollapsed, onToggleSidebar }) {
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
  const [editorError, setEditorError] = useState("");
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
  const groups = useMemo(() => {
    const rules = classificationPathRules(project.pathTemplate, project.tags);
    const areas = classificationProjectAreas(project.tags, rules, layout);
    return classificationAssetGroups(assets, rules, areas);
  }, [assets, project.pathTemplate, project.tags, layout.sidebarTagIds, layout.topbarTagIds]);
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
  const labels = { unreviewed: "대기", auto: "자동완료", manual: "수동완료", failed: "실패" };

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

  return <><div className={`censorship-workspace ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}><aside className="censorship-sidebar">
      <div className="asset-sidebar-heading">
        <strong>에셋 검열</strong>
        {editorError && <p className="error">{editorError}</p>}
      </div>
      <div className="censorship-list-tools"><div className="censorship-list-filter"><select aria-label="검열 상태 필터" value={filter} disabled={listEditSaving} onChange={(event) => changeFilter(event.target.value)}><option value="all">전체</option><option value="unreviewed">대기</option><option value="auto">자동완료</option><option value="manual">수동완료</option><option value="failed">실패</option></select><button className={`outline-button censorship-list-edit-button ${listEditing ? "active" : ""}`} aria-label={listEditing ? "목록 편집 종료" : "목록 편집"} data-tooltip={listEditing ? "편집 종료" : "편집"} disabled={listEditSaving} onClick={toggleListEditing}>{listEditing ? <X size={17} /> : <Pencil size={16} />}</button></div>{listEditing && <div className="censorship-bulk-editor"><button className="outline-button censorship-select-all-button" aria-label={allVisibleListSelected ? "현재 목록 전체 선택 해제" : "현재 목록 전체 선택"} title={allVisibleListSelected ? "전체 선택 해제" : "전체 선택"} disabled={!visibleListIds.length || listEditSaving} onClick={toggleVisibleListSelection}><span className={`censorship-list-check ${allVisibleListSelected ? "checked" : ""}`}>{allVisibleListSelected && <Check size={12} />}</span></button><select aria-label="변경할 검열 상태 또는 작업" value={listTargetStatus} disabled={listEditSaving} onChange={(event) => setListTargetStatus(event.target.value)}><option value="unreviewed">대기</option><option value="auto">자동완료</option><option value="manual">수동완료</option><option value="failed">실패</option><option value="reset">작업 초기화</option></select><button className="primary-button" disabled={!listSelectedIds.length || listEditSaving} onClick={applyListStatus}>변경</button></div>}</div>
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
    </aside><main className="censorship-main">{selected ? <ManualCensorEditor key={selected.id} asset={selected} project={project} editorSettings={editorSettings} onEditorSettingsChange={setEditorSettings} embedded onToggleSidebar={onToggleSidebar} onSaved={load} onSaveError={setEditorError} onReset={async () => { await window.aaa.assets.setReview(selected.id, "unreviewed"); await load(); }} onMarkManual={async () => { await window.aaa.assets.setReview(selected.id, "manual"); await load(); }} /> : <div className="empty-state">이미지가 없습니다.</div>}</main></div>
    {listResetConfirmOpen && <div className="modal-backdrop"><section className="modal delete-modal"><div className="modal-heading"><h2>작업 초기화</h2><button className="modal-close icon-button" aria-label="닫기" disabled={listEditSaving} onClick={() => setListResetConfirmOpen(false)}><X size={18} /></button></div><p><strong>선택한 에셋 {listSelectedIds.length}개</strong><span>상태와 자동·수동 검열 결과를 모두 원본 상태로 초기화합니다.</span><span>이 작업은 되돌릴 수 없습니다.</span></p><div className="modal-actions"><button className="text-button" disabled={listEditSaving} onClick={() => setListResetConfirmOpen(false)}>취소</button><button className="danger-button" disabled={listEditSaving} onClick={resetSelectedWork}>{listEditSaving ? "초기화 중…" : "작업 초기화"}</button></div></section></div>}
  </>;
}

export { Censorship };
