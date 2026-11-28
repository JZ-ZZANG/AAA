import { useEffect, useMemo, useState } from "react";
import { LayoutGrid, RectangleHorizontal, RectangleVertical, Settings as SettingsIcon, Square, Trash2, X } from "lucide-react";
import { DeleteConfirmModal } from "../components/Shell";
import { AssetSettings } from "../features/classification/AssetSettings";
import { classificationTagAreas, combinations } from "../features/classification/layout";

function Classification({ project, layout, onLayoutChange, onSaved }) {
  const ruleTags = useMemo(() => project.tags.filter((tag) => project.pathTemplate.includes(`{tag:${tag.id}}`)), [project.tags, project.pathTemplate]);
  const { sidebarTagIds, cardTagIds, topbarTagIds } = useMemo(() => classificationTagAreas(ruleTags, { sidebarTagIds: layout.sidebarTagIds, topbarTagIds: layout.topbarTagIds }), [ruleTags, layout.sidebarTagIds, layout.topbarTagIds]);
  const sidebarTags = ruleTags.filter((tag) => sidebarTagIds.includes(tag.id));
  const topbarTags = ruleTags.filter((tag) => topbarTagIds.includes(tag.id));
  const [selections, setSelections] = useState(() => Object.fromEntries(project.tags.map((tag) => [tag.id, tag.values[0]?.id || ""])));
  const [cardDetails, setCardDetails] = useState(null);
  const [inventoryVersion, setInventoryVersion] = useState(0);
  const [status, setStatus] = useState("");
  const [draggingCard, setDraggingCard] = useState("");
  const [savingCard, setSavingCard] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [viewSettingsOpen, setViewSettingsOpen] = useState(false);
  const cards = useMemo(() => combinations(ruleTags.filter((tag) => cardTagIds.includes(tag.id))), [ruleTags, cardTagIds]);
  const sidebarOptions = combinations(sidebarTags);
  const cardSelections = useMemo(() => cards.map((card) => ({ ...selections, ...card.selections })), [cards, selections]);
  const boardReady = Boolean(project.savePath && project.tags.length && project.pathTemplate);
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
      if (active) setCardDetails({ projectId: project.id, selections: cardSelections, items });
    }).catch((error) => { if (active) setStatus(error.message); });
    return () => { active = false; };
  }, [boardReady, project.id, project.updatedAt, cardSelections, inventoryVersion]);

  useEffect(() => {
    setSelections((current) => {
      const next = Object.fromEntries(project.tags.map((tag) => [tag.id, tag.values.some((value) => value.id === current[tag.id]) ? current[tag.id] : tag.values[0]?.id || ""]));
      const unchanged = Object.keys(current).length === project.tags.length && project.tags.every((tag) => current[tag.id] === next[tag.id]);
      return unchanged ? current : next;
    });
  }, [project.tags]);

  async function classifyFile(file, card, cardKey, overwrite = false) {
    setSavingCard(cardKey);
    try {
      const selectedValues = { ...selections, ...card.selections };
      const result = await window.aaa.assets.classify({ projectId: project.id, sourcePath: window.aaa.getPathForFile(file), selections: selectedValues, overwrite });
      if (result.collision) {
        if (confirm(`${result.relativePath} 파일이 이미 있습니다. 교체할까요?`)) await classifyFile(file, card, cardKey, true);
        return;
      }
      refreshInventory();
      setStatus(`${result.relativePath} 저장됨`);
    } catch (reason) { setStatus(reason.message); }
    finally { setSavingCard(""); }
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

  return <><div className="asset-board with-sidebar" style={{ "--board-columns": layout.columns, "--asset-ratio": layout.ratio === "portrait" ? "832 / 1216" : layout.ratio === "landscape" ? "1216 / 832" : "1 / 1" } as React.CSSProperties}>
    <aside className="board-sidebar"><div className="sidebar-layout-controls"><button aria-label={`${layout.columns}단`} data-tooltip={`${layout.columns}단`} onClick={cycleColumns}><LayoutGrid size={17} /><span>{layout.columns}</span></button><button aria-label={ratioLabels[layout.ratio]} data-tooltip={ratioLabels[layout.ratio]} onClick={cycleRatio}>{layout.ratio === "landscape" ? <RectangleHorizontal size={19} /> : layout.ratio === "portrait" ? <RectangleVertical size={19} /> : <Square size={17} />}</button><button aria-label="설정" data-tooltip="설정" onClick={() => setViewSettingsOpen(true)}><SettingsIcon size={17} /></button></div>{sidebarTags.length > 0 && <div className="sidebar-option-list"><strong>{sidebarTags.map((tag) => tag.name).join(" · ")}</strong>{sidebarOptions.map((option) => { const active = Object.entries(option.selections).every(([tagId, valueId]) => selections[tagId] === valueId); return <button className={active ? "active" : ""} key={Object.values(option.selections).join(":")} onClick={() => setSelections({ ...selections, ...option.selections })}><SelectionCaption tags={sidebarTags} selections={option.selections} /></button>; })}</div>}</aside>
    <section className="board-content">
      {topbarTags.length > 0 && <div className="board-filters">{topbarTags.map((tag) => <div className="filter-group" key={tag.id}><strong>{tag.name}</strong><div>{tag.values.map((value) => <button className={selections[tag.id] === value.id ? "active" : ""} key={value.id} onClick={() => setSelections({ ...selections, [tag.id]: value.id })}><ValueCaption value={value} /></button>)}</div></div>)}</div>}
      {status && <p className="board-status">{status}</p>}
      {!boardReady ? <div className="empty-state">저장위치와 규칙을 설정해 주세요</div> : <div className="board-grid">{cards.map((card, index) => {
        const cardKey = Object.values(card.selections).join(":") || String(index);
        const details = cardDetails?.projectId === project.id && cardDetails.selections === cardSelections ? cardDetails.items[index] : null;
        const existing = details?.asset;
        const displayedName = details?.name;
        return <article
          className={`board-card ${draggingCard === cardKey ? "dragging" : ""}`}
          key={cardKey}
          onDragOver={(event) => { event.preventDefault(); setDraggingCard(cardKey); }}
          onDragLeave={() => setDraggingCard("")}
          onDrop={(event) => { event.preventDefault(); setDraggingCard(""); const file = [...event.dataTransfer.files].find((item) => item.type.startsWith("image/")); if (file) classifyFile(file, card, cardKey); }}
        >
          {existing ? <img src={`aaa-asset://${existing.id}?v=${encodeURIComponent(existing.modifiedAt)}`} onError={() => { removeCardAsset(existing.id); window.aaa.assets.forget(existing.id).then(refreshInventory).catch(() => {}); }} /> : <div className="card-drop">{savingCard === cardKey ? "저장 중" : "이미지 드롭"}</div>}
          <div className="card-info"><strong>{card.labels.join(" · ") || "이미지"}</strong><small>{displayedName}</small>{existing && <button className="asset-delete-button" aria-label={`${displayedName} 삭제`} title="이미지 삭제" onClick={() => setDeleteTarget(existing)}><Trash2 size={15} /></button>}</div>
          {existing && <span className="registered">등록됨</span>}
        </article>;
      })}</div>}
    </section>
  </div>{viewSettingsOpen && <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setViewSettingsOpen(false)}><section className="modal asset-settings-modal"><div className="modal-heading"><h2>설정</h2><button className="modal-close icon-button" aria-label="닫기" onClick={() => setViewSettingsOpen(false)}><X size={18} /></button></div><AssetSettings project={project} onSaved={onSaved} layout={layout} onLayoutChange={onLayoutChange} onAssetsChanged={refreshInventory} /></section></div>}{deleteTarget && <DeleteConfirmModal title="이미지 삭제" target={deleteTarget.relativePath} busy={deleting} onClose={() => setDeleteTarget(null)} onConfirm={deleteAsset} />}</>;
}

export { Classification };
