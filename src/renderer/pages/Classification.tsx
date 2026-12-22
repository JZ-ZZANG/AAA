import { useEffect, useMemo, useState } from "react";
import { ChartPie, LayoutGrid, RectangleHorizontal, RectangleVertical, Settings as SettingsIcon, Square, Trash2, X } from "lucide-react";
import { ConfirmModal, DeleteConfirmModal } from "../components/Shell";
import { AssetSettings } from "../features/classification/AssetSettings";
import { Progress } from "../features/classification/Progress";
import { classificationProjectAreas, classificationRulesForSelection, combinations } from "../features/classification/layout";
import { classificationPathRules } from "../features/classification/path-rule-editor";

function Classification({ project, sidebarCollapsed, layout, onLayoutChange, onSaved }) {
  const [selectedValues, setSelections] = useState<Record<string, string>>({});
  const selections = useMemo(() => Object.fromEntries(project.tags.map((tag) => [
    tag.id, tag.values.some((value) => value.id === selectedValues[tag.id]) ? selectedValues[tag.id] : tag.values[0]?.id || ""
  ])), [project.tags, selectedValues]);
  const pathRules = useMemo(() => classificationPathRules(project.pathTemplate, project.tags), [project.pathTemplate, project.tags]);
  const { ruleTags, sidebarTagIds, cardTagIds, topbarTagIds } = useMemo(
    () => classificationProjectAreas(project.tags, pathRules, layout),
    [project.tags, pathRules, layout.sidebarTagIds, layout.topbarTagIds]
  );
  const activeRules = useMemo(() => classificationRulesForSelection(pathRules, ruleTags, cardTagIds, selections),
    [pathRules, ruleTags, cardTagIds, selections]);
  const visibleTagIds = new Set([
    ...pathRules.flatMap((rule) => rule.groupTagIds),
    ...activeRules.flatMap((rule) => rule.tags.map((tag) => tag.id))
  ]);
  const visibleTags = ruleTags.filter((tag) => visibleTagIds.has(tag.id));
  const sidebarTags = visibleTags.filter((tag) => sidebarTagIds.includes(tag.id));
  const topbarTags = visibleTags.filter((tag) => topbarTagIds.includes(tag.id));
  const [cardDetails, setCardDetails] = useState(null);
  const [inventoryVersion, setInventoryVersion] = useState(0);
  const [status, setStatus] = useState("");
  const [draggingCard, setDraggingCard] = useState("");
  const [savingCard, setSavingCard] = useState("");
  const [replaceQueue, setReplaceQueue] = useState([]);
  const replaceTarget = replaceQueue[0];
  const dismissReplacement = () => setReplaceQueue((queue) => queue.slice(1));
  const [replacing, setReplacing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [viewSettingsOpen, setViewSettingsOpen] = useState(false);
  const [showProgressModal, setShowProgressModal] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const cards = useMemo(() => activeRules.flatMap((rule) => {
    const cardTags = rule.tags.filter((tag) => cardTagIds.includes(tag.id));
    const filterSelections = Object.fromEntries(rule.tags
      .filter((tag) => !cardTagIds.includes(tag.id))
      .map((tag) => [tag.id, selections[tag.id]]));
    return combinations(cardTags).map((card) => ({
      ...card, ruleId: rule.id, selections: { ...filterSelections, ...card.selections }
    }));
  }), [activeRules, cardTagIds, selections]);
  const sidebarOptions = combinations(sidebarTags);
  const cardSelections = useMemo(() => cards.map(({ ruleId, selections }) => ({ ruleId, selections })), [cards]);
  const boardReady = Boolean(project.savePath && project.tags.length && pathRules.length);
  const refreshInventory = () => setInventoryVersion((current) => current + 1);
  const ratioLabels = { square: "정사각형", portrait: "세로", landscape: "가로" };

  function ValueCaption({ value }) {
    const label = value.label || value.value;
    return label === value.value ? label : <><span>{label}</span><span className="classification-value">{value.value}</span></>;
  }

  function SelectionCaption({ tags, selections }) {
    const values = tags.map((tag) => {
      const value = tag.values.find((item) => item.id === selections[tag.id]);
      return value || null;
    }).filter(Boolean);
    return values.map((value, index) => <span className="classification-selection" key={value.id}>{index > 0 && <span className="classification-separator"> · </span>}<ValueCaption value={value} /></span>);
  }

  function cycleColumns() {
    onLayoutChange({ ...layout, columns: layout.columns === 5 ? 3 : layout.columns + 1 });
  }

  function cycleRatio() {
    const next = layout.ratio === "square" ? "portrait" : layout.ratio === "portrait" ? "landscape" : "square";
    onLayoutChange({ ...layout, ratio: next });
  }

  useEffect(() => {
    if (!boardReady) return;
    let active = true;
    window.aaa.assets.classificationCards(project.id, cardSelections).then((items) => {
      if (active) setCardDetails({ projectId: project.id, updatedAt: project.updatedAt, selections: cardSelections, items });
    }).catch((error) => { if (active) setStatus(error.message); });
    return () => { active = false; };
  }, [boardReady, project.id, project.updatedAt, cardSelections, inventoryVersion]);

  async function classifyFile(file, card, cardKey, overwrite = false) {
    if (overwrite) setReplacing(true);
    setSavingCard(cardKey);
    try {
      const result = await window.aaa.assets.classify({ projectId: project.id, sourcePath: window.aaa.getPathForFile(file), selections: card.selections, ruleId: card.ruleId, overwrite });
      if (result.collision) {
        setReplaceQueue((queue) => [...queue, { file, card, cardKey, relativePath: result.relativePath }]);
        return;
      }
      refreshInventory();
      setStatus(`${result.relativePath} 저장됨`);
    } catch (reason) { setStatus(reason.message); }
    finally {
      if (overwrite) {
        setReplacing(false);
        dismissReplacement();
      }
      setSavingCard("");
    }
  }

  async function deleteAsset() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await window.aaa.assets.delete(deleteTarget.id);
      removeCardAsset(deleteTarget.id);
      refreshInventory();
      setDeleteTarget(null);
      setStatus("이미지를 삭제했습니다.");
    } catch (reason) { setStatus(reason.message); }
    finally { setDeleting(false); }
  }

  function removeCardAsset(assetId) {
    setCardDetails((current) => current && {
      ...current,
      items: current.items.map((item) => item.asset?.id === assetId ? { ...item, asset: null } : item)
    });
  }

  return <><div className={`asset-board ${sidebarCollapsed ? "sidebar-collapsed" : "with-sidebar"}`} style={{ "--board-columns": layout.columns, "--asset-ratio": layout.ratio === "portrait" ? "832 / 1216" : layout.ratio === "landscape" ? "1216 / 832" : "1 / 1" } as React.CSSProperties}>
    <aside className="board-sidebar" id="classification-sidebar">
      <div className="asset-sidebar-heading">
        <strong>에셋 분류</strong>
        <div className="sidebar-layout-controls">
          <button aria-label={`${layout.columns}단`} data-tooltip={`${layout.columns}단`} onClick={cycleColumns}><LayoutGrid size={17} /><span>{layout.columns}</span></button>
          <button aria-label={ratioLabels[layout.ratio]} data-tooltip={ratioLabels[layout.ratio]} onClick={cycleRatio}>{layout.ratio === "landscape" ? <RectangleHorizontal size={19} /> : layout.ratio === "portrait" ? <RectangleVertical size={19} /> : <Square size={17} />}</button>
          <button aria-label="에셋 작업률 확인" data-tooltip="에셋 작업률 확인" disabled={!project.savePath} onClick={() => setShowProgressModal(true)}><ChartPie size={17} /></button>
          <button aria-label="설정" data-tooltip="설정" onClick={() => setViewSettingsOpen(true)}><SettingsIcon size={17} /></button>
        </div>
      </div>
      {sidebarTags.length > 0 && <div className="sidebar-option-list"><strong>{sidebarTags.map((tag) => tag.name).join(" · ")}</strong>{sidebarOptions.map((option) => { const active = Object.entries(option.selections).every(([tagId, valueId]) => selections[tagId] === valueId); return <button className={active ? "active" : ""} key={Object.values(option.selections).join(":")} onClick={() => setSelections({ ...selections, ...option.selections })}><SelectionCaption tags={sidebarTags} selections={option.selections} /></button>; })}</div>}</aside>
    <section className="board-content">
      {topbarTags.length > 0 && <div className="board-filters">
        {topbarTags.map((tag) => <div className="filter-group" key={tag.id}><strong>{tag.name}</strong><div>{tag.values.map((value) => <button className={selections[tag.id] === value.id ? "active" : ""} key={value.id} onClick={() => setSelections({ ...selections, [tag.id]: value.id })}><ValueCaption value={value} /></button>)}</div></div>)}
      </div>}
      {status && <p className="board-status">{status}</p>}
      {!boardReady ? <div className="empty-state">저장위치와 규칙을 설정해 주세요</div> : !cards.length
        ? <div className="empty-state">선택한 분류 값에 해당하는 카드가 없습니다.</div>
        : <div className="board-grid">{cards.map((card, index) => {
        const cardKey = JSON.stringify([card.ruleId, cardSelections[index].selections]);
        const details = cardDetails?.projectId === project.id && cardDetails.updatedAt === project.updatedAt
          && cardDetails.selections === cardSelections ? cardDetails.items[index] : null;
        const existing = details?.asset;
        const displayedName = details?.name;
        return <article
          className={`board-card ${draggingCard === cardKey ? "dragging" : ""}`}
          key={cardKey}
          onDragOver={(event) => { event.preventDefault(); setDraggingCard(cardKey); }}
          onDragLeave={() => setDraggingCard("")}
          onDrop={(event) => { event.preventDefault(); setDraggingCard(""); const file = [...event.dataTransfer.files].find((item) => item.type.startsWith("image/")); if (file) classifyFile(file, card, cardKey); }}
        >
          {existing ? <img src={`aaa-asset://${existing.id}?v=${encodeURIComponent(existing.modifiedAt)}`} onError={() => {
            if (settingsBusy) return;
            removeCardAsset(existing.id);
            window.aaa.assets.forget(existing.id).then(refreshInventory).catch(() => {});
          }} /> : <div className="card-drop">{savingCard === cardKey ? "저장 중" : "이미지 드롭"}</div>}
          <div className="card-info"><strong>{card.labels.join(" · ") || "이미지"}</strong><small>{displayedName}</small>{existing && <button className="asset-delete-button" aria-label={`${displayedName} 삭제`} title="이미지 삭제" onClick={() => setDeleteTarget(existing)}><Trash2 size={15} /></button>}</div>
          {existing && <span className="registered">등록됨</span>}
        </article>;
      })}</div>}
    </section>
  </div>
  {showProgressModal && <div className="modal-backdrop progress-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setShowProgressModal(false)}>
    <section className="modal progress-modal" role="dialog" aria-modal="true" aria-labelledby="asset-progress-title">
      <div className="modal-heading"><h2 id="asset-progress-title">에셋 작업률</h2><button className="modal-close icon-button" aria-label="닫기" onClick={() => setShowProgressModal(false)}><X size={18} /></button></div>
      <div className="progress-modal-content"><Progress project={project} refreshVersion={inventoryVersion} /></div>
    </section>
  </div>}
  {viewSettingsOpen && <div className="modal-backdrop" onMouseDown={(event) => {
    if (!settingsBusy && event.target === event.currentTarget) setViewSettingsOpen(false);
  }}><section className="modal asset-settings-modal" inert={settingsBusy}>
    <div className="modal-heading"><h2>설정</h2><button className="modal-close icon-button" aria-label="닫기" onClick={() => setViewSettingsOpen(false)}><X size={18} /></button></div>
    <div className="asset-settings-body">
      <AssetSettings project={project} onSaved={onSaved} layout={layout} onLayoutChange={onLayoutChange} onAssetsChanged={refreshInventory} onBusyChange={setSettingsBusy} />
    </div>
  </section></div>}
  {replaceTarget && <ConfirmModal title="이미지 교체" target={replaceTarget.relativePath}
    message="파일이 이미 있습니다. 교체하시겠습니까?" action="교체" busy={replacing}
    onClose={dismissReplacement}
    onConfirm={() => classifyFile(replaceTarget.file, replaceTarget.card, replaceTarget.cardKey, true)} />}
  {deleteTarget && <DeleteConfirmModal title="이미지 삭제" target={deleteTarget.relativePath} busy={deleting} onClose={() => setDeleteTarget(null)} onConfirm={deleteAsset} />}</>;
}

export { Classification };
