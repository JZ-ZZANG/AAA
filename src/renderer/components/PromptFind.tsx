import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronRight, Replace, ReplaceAll } from "lucide-react";
import { FindRow } from "./FindRow";
import { findInPrompt, replacementEdit, type FindMatch, type FindOptions } from "./prompt-search";
import { DEFAULT_FIND_SHORTCUTS, findShortcutFromEvent } from "../preferences/shortcuts";

export const FindShortcutContext = createContext(DEFAULT_FIND_SHORTCUTS);

// 입력란의 문자 위치를 마크다운 표시층에 대응시킨다. 줄 번호는 검색에서 제외한다.
function matchRanges(view: HTMLElement, text: string, matches: FindMatch[]) {
  const lines = view.querySelectorAll(".prompt-code-content");
  let row = 0;
  let start = 0;
  let newline = text.indexOf("\n");
  function locate(offset: number): [Node, number] {
    while (newline !== -1 && offset > newline) {
      start = newline + 1;
      newline = text.indexOf("\n", start);
      row++;
    }
    const line = lines[row];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let remaining = offset - start;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (remaining <= node.textContent.length) return [node, remaining];
      remaining -= node.textContent.length;
    }
    return [line, line.childNodes.length];
  }
  return matches.map(({ start, end }) => {
    const range = new Range();
    range.setStart(...locate(start));
    range.setEnd(...locate(end));
    return range;
  });
}

type Props = {
  open: boolean;
  setOpen: (open: boolean) => void;
  editor: RefObject<HTMLTextAreaElement>;
  view: RefObject<HTMLElement>;
  value: string;
  onChange: (value: string) => void;
};

export function PromptFind({ open, setOpen, editor, view, value, onChange }: Props) {
  const shortcuts = useContext(FindShortcutContext);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [options, setOptions] = useState<FindOptions>({ matchCase: false, wholeWord: false, regex: false });
  const [anchor, setAnchor] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const replaceField = useRef<HTMLInputElement>(null);
  const ranges = useRef<Range[]>([]);
  const text = value.replace(/\r\n?/g, "\n");
  const { matches, expression, invalid } = useMemo(
    () => findInPrompt(text, open ? query : "", options), [text, open, query, options]
  );
  const index = Math.max(0, matches.findIndex((match) => match.start >= anchor));
  const current = matches[index];

  function focusField(input: HTMLInputElement) {
    input.focus({ preventScroll: true });
    input.select();
  }

  function show(replace: boolean) {
    const input = editor.current;
    if (!open || document.activeElement === input) {
      const selected = input.value.slice(input.selectionStart, input.selectionEnd);
      if (selected && !selected.includes("\n")) setQuery(selected);
      setAnchor(input.selectionStart);
    }
    if (!open || replace) setExpanded(replace);
    setOpen(true);
    if (open) focusField(replace && expanded && query ? replaceField.current : field.current);
  }

  function close() {
    setOpen(false);
    editor.current.focus({ preventScroll: true });
  }

  function move(step: number) {
    if (!current) return;
    setAnchor(matches[(index + step + matches.length) % matches.length].start);
  }

  function replace(all: boolean) {
    const input = editor.current;
    if (!current || !expression || input.value !== text) return;
    const edit = replacementEdit(text, expression, replacement, options.regex, all ? undefined : current);
    if (text.slice(edit.start, edit.end) !== edit.inserted) {
      // 한 번의 편집으로 처리해 전체 바꾸기도 Ctrl+Z 한 번으로 되돌릴 수 있게 한다.
      input.focus({ preventScroll: true });
      input.setSelectionRange(edit.start, edit.end);
      const changed = edit.inserted
        ? document.execCommand("insertText", false, edit.inserted)
        : document.execCommand("delete");
      if (!changed && input.value === text) onChange(text.slice(0, edit.start) + edit.inserted + text.slice(edit.end));
      replaceField.current.focus({ preventScroll: true });
    }
    setAnchor(all ? 0 : edit.start + edit.inserted.length + (edit.start === edit.end ? 1 : 0));
  }

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = event.target as HTMLElement;
      if (document.querySelector("dialog[open], .modal-backdrop") || target.closest("[contenteditable=true]")) return;
      const inPanel = panel.current?.contains(target);
      const shortcut = findShortcutFromEvent(event);
      if (shortcut === shortcuts.find || shortcut === shortcuts.openReplace) {
        event.preventDefault();
        event.stopPropagation();
        show(shortcut === shortcuts.openReplace);
      } else if (open && (inPanel || target === editor.current)) {
        if (event.key === "Escape") { event.preventDefault(); close(); }
        else if (inPanel && expanded && event.key === "Enter" && event.ctrlKey && event.altKey) {
          event.preventDefault();
          replace(true);
        } else if (event.key === "Enter" && target === field.current) {
          event.preventDefault();
          move(event.shiftKey ? -1 : 1);
        } else if (event.key === "Enter" && target === replaceField.current) {
          event.preventDefault();
          replace(false);
        }
      }
    }
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });

  useLayoutEffect(() => {
    if (open) focusField(expanded && field.current.value ? replaceField.current : field.current);
  }, [open, expanded]);

  useLayoutEffect(() => {
    if (!open || !matches.length) return;
    ranges.current = matchRanges(view.current, text, matches);
    const highlight = new Highlight();
    for (const range of ranges.current) highlight.add(range);
    CSS.highlights.set("prompt-find", highlight);
    return () => {
      CSS.highlights.delete("prompt-find");
      ranges.current = [];
    };
  }, [open, matches, text]);

  useLayoutEffect(() => {
    const range = ranges.current[index];
    if (!open || !range || !current) return;
    const active = new Highlight(range);
    active.priority = 1;
    CSS.highlights.set("prompt-current", active);
    if (panel.current.contains(document.activeElement)) {
      const input = editor.current;
      input.setSelectionRange(current.start, current.end);
      const box = input.getBoundingClientRect();
      const hit = range.getBoundingClientRect();
      const offset = hit.top - view.current.getBoundingClientRect().top;
      const hitTop = box.top + offset - input.scrollTop;
      const top = panel.current.getBoundingClientRect().bottom + 4;
      if (hitTop < top || hitTop + hit.height > box.bottom) {
        input.scrollTop = offset + box.top - (top + box.bottom - hit.height) / 2;
      }
    }
    return () => { CSS.highlights.delete("prompt-current"); };
  }, [open, current, index, expanded]);

  if (!open) return null;
  return <div className="prompt-find" ref={panel} role="search" aria-label="본문 검색">
    <button type="button" className="find-toggle" title={`바꾸기 (${shortcuts.openReplace})`} aria-label="바꾸기 표시" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
    </button>
    <FindRow field={field} shortcut={shortcuts.find} query={query} setQuery={setQuery} options={options} setOptions={setOptions}
      invalid={invalid} index={index} count={matches.length} move={move} close={close} />
    {expanded && <div className="find-row">
      <div className="find-field">
        <input ref={replaceField} placeholder="바꾸기" aria-label="바꿀 내용" value={replacement} spellCheck={false} onChange={(event) => setReplacement(event.target.value)} />
      </div>
      <button type="button" title="바꾸기 (Enter)" aria-label="바꾸기" disabled={!current} onClick={() => replace(false)}><Replace size={16} /></button>
      <button type="button" title="모두 바꾸기 (Ctrl+Alt+Enter)" aria-label="모두 바꾸기" disabled={!current} onClick={() => replace(true)}><ReplaceAll size={16} /></button>
    </div>}
  </div>;
}
