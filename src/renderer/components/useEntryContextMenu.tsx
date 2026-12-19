import { useEffect, useState, type MouseEvent } from "react";
import { Copy, Trash2 } from "lucide-react";

export function useEntryContextMenu<T extends { id: string; title: string }>(
  entries: T[],
  onDuplicate: (entry: T) => void,
  onDelete: (entry: T) => void,
) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);

  function openEntryMenu(event: MouseEvent<HTMLButtonElement>, id: string) {
    event.preventDefault();
    setMenu({ id, x: event.clientX, y: event.clientY });
  }

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [menu]);

  const entry = menu && entries.find((item) => item.id === menu.id);
  const entryMenu = entry && (
    <div
      className="entry-context-menu"
      role="group"
      aria-label={entry.title}
      style={{ left: `min(${menu.x}px, 100vw - 148px)`, top: `min(${menu.y}px, 100vh - 88px)` }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null); }}
    >
      <button autoFocus className="button-with-icon" onClick={() => { setMenu(null); onDuplicate(entry); }}>
        <Copy size={15} />사본 생성
      </button>
      <button className="button-with-icon danger" onClick={() => { setMenu(null); onDelete(entry); }}>
        <Trash2 size={15} />삭제
      </button>
    </div>
  );

  return { openEntryMenu, entryMenu };
}
