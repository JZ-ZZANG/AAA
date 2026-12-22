import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Minus, Plus, X } from "lucide-react";
import type { EditorSnapshot, EntryKind, ProjectReference, ReferenceLabel, ToolTrace } from "../../../../electron/agent/contracts.cjs";
import { categorySelection, editorReference, labels, lookupDetail, referenceList, referenceTitle, sameReference, toolLabel } from "./references";

const categories: EntryKind[] = ["prompt", "lorebook", "situation"];
type OpenDocument = (kind: EntryKind | "work", id?: string) => void;

export function ReferencePicker({ projectId, items, readEditor, onChange, disabled }: {
  projectId: string;
  items: ProjectReference[];
  readEditor: () => EditorSnapshot | null;
  onChange: (items: ProjectReference[]) => void;
  disabled: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [documentRef, setDocumentRef] = useState<ProjectReference | null>(null);
  const [selectionRef, setSelectionRef] = useState<ProjectReference | null>(null);
  const [category, setCategory] = useState<EntryKind | null>(null);
  const [rows, setRows] = useState<ProjectReference[]>([]);
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (!open) {
      setDocumentRef(null);
      setSelectionRef(null);
      setRows([]);
      return;
    }
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [open]);

  useEffect(() => {
    if (!open || !category) return;
    let current = true;
    referenceList(projectId, category).then((list) => {
      if (!current) return;
      setRows(list);
      setStatus(list.length ? "" : "항목 없음");
    }).catch(() => { if (current) setStatus("목록 조회 실패"); });
    return () => { current = false; };
  }, [category, open, projectId]);

  const selection = category ? categorySelection(items, rows) : null;

  function option(item: ProjectReference | null, title: string) {
    const selected = !!item && (selection ? selection.selected.has(item.id) : items.some((ref) => sameReference(ref, item)));
    return <button key={title + ":" + (item?.id ?? "")} disabled={!item} aria-pressed={selected} title={title}
      onClick={() => onChange(selected ? items.filter((ref) => !sameReference(ref, item)) : [...items, item])}>
      <span>{title}</span>{selected && <Check size={14} />}
    </button>;
  }

  return <div className="agent-reference-picker" ref={root}
    onBlur={(event) => { if (event.relatedTarget && !root.current?.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={(event) => {
      if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); }
    }}>
    <button type="button" className="agent-icon" ref={trigger} disabled={disabled} aria-expanded={open}
      title="참고 자료 추가" aria-label="참고 자료 추가" onClick={() => {
        if (!open) {
          const editor = readEditor();
          setDocumentRef(editorReference(editor, false));
          setSelectionRef(editorReference(editor, true));
          setCategory(null);
        }
        setOpen(!open);
      }}><Plus size={17} /></button>
    {open && <div className="agent-reference-menu" role="group" aria-label="참고 자료">
      {category ? <>
        <button className="agent-reference-back" onClick={() => setCategory(null)}><ChevronLeft size={15} />{labels[category]}</button>
        {status && <small role="status">{status}</small>}
        {selection && <>
          <button aria-pressed={selection.partial ? "mixed" : selection.all} onClick={() => onChange(selection.toggleAll())}>
            <span>전체</span>{selection.all ? <Check size={14} /> : selection.partial && <Minus size={14} />}
          </button>
          <hr />
        </>}
        {rows.map((row) => option(row, row.title))}
      </> : <>
        {option(documentRef, "현재 편집 문서")}
        {option(selectionRef, "선택한 텍스트")}
        <hr />
        {option({ projectId, kind: "work", title: labels.work }, labels.work)}
        {categories.map((kind) => <button key={kind} onClick={() => {
          setRows([]); setStatus("불러오는 중…"); setCategory(kind);
        }}><span>{labels[kind]}</span><ChevronRight size={14} /></button>)}
        {option({ projectId, kind: "asset", title: labels.asset }, labels.asset)}
      </>}
    </div>}
  </div>;
}

export function ReferenceChips({ items, remove, open }: {
  items?: ReferenceLabel[]; remove?: (index: number) => void; open?: OpenDocument;
}) {
  if (!items?.length) return null;
  return <section className="agent-reference-chips" aria-label="참고 자료">
    {items.map((item, index) => {
      const title = referenceTitle(item);
      const kind = item.kind === "selection" ? item.source : item.kind;
      const target = kind && kind !== "asset" ? kind : null;
      return <span className="agent-reference-chip" key={index} title={labels[item.kind] + " · " + item.title}>
        {target && open ? <button onClick={() => open(target, item.id)}><span>{title}</span></button> : <span>{title}</span>}
        {remove && <button aria-label={title + " 첨부 해제"} onClick={() => remove(index)}><X size={13} /></button>}
      </span>;
    })}
  </section>;
}

export function LookupHistory({ items, open }: { items?: ToolTrace[]; open: OpenDocument }) {
  if (!items?.length) return null;
  return <details className="agent-lookups">
    <summary><ChevronRight size={14} />조회 내역 {items.length}건</summary>
    {items.map((item, index) => {
      const detail = lookupDetail(item);
      const row = <>
        {item.ok ? <Check size={13} aria-label="성공" /> : <X size={13} aria-label="실패" />}
        <span>{toolLabel(item.name)}</span><span title={detail}>{detail}</span>
      </>;
      return item.ok && item.kind && (item.kind === "work" || item.id) ?
        <button key={index} onClick={() => open(item.kind, item.id)}>{row}</button> :
        <div key={index} className={item.ok ? "" : "error"}>{row}</div>;
    })}
  </details>;
}
