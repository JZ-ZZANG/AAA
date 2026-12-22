import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Search } from "lucide-react";
import type { AgentMessage } from "../../../../electron/agent/contracts.cjs";
import { FindRow } from "../../components/FindRow";
import { findExpression, type FindOptions } from "../../components/prompt-search";
import { historyRanges } from "./history-search";

function reveal(feed: HTMLElement, range: Range) {
  const hit = range.getBoundingClientRect();
  const box = feed.getBoundingClientRect();
  if (hit.top < box.top || hit.bottom > box.bottom) {
    feed.scrollTop += hit.top - box.top - Math.max(0, (box.height - hit.height) / 2);
  }
  const scroller = range.startContainer.parentElement?.closest("pre, .markdown-preview-table-wrap");
  if (scroller) {
    const bounds = scroller.getBoundingClientRect();
    if (hit.left < bounds.left || hit.right > bounds.right) scroller.scrollLeft += hit.left - bounds.left - 10;
  }
}

export function AgentHistoryFind({ feed, messages }: {
  feed: RefObject<HTMLDivElement>;
  messages?: readonly AgentMessage[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<FindOptions>({ matchCase: false, wholeWord: false, regex: false });
  const [ranges, setRanges] = useState<Range[]>([]);
  const [index, setIndex] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const expression = useMemo(() => findExpression(open ? query : "", options), [open, query, options]);

  useLayoutEffect(() => {
    if (open) {
      field.current.focus({ preventScroll: true });
      field.current.select();
    }
  }, [open]);

  useLayoutEffect(() => {
    if (!expression || !feed.current) return;
    const hits = historyRanges(feed.current, expression);
    setRanges(hits);
    const highlight = new Highlight();
    for (const range of hits) highlight.add(range);
    CSS.highlights.set("agent-find", highlight);
    return () => { CSS.highlights.delete("agent-find"); };
  }, [expression, feed, messages]);

  const count = expression ? ranges.length : 0;
  const current = count ? index % count : 0;
  useLayoutEffect(() => {
    if (!count) return;
    const active = new Highlight(ranges[current]);
    active.priority = 1;
    CSS.highlights.set("agent-current", active);
    reveal(feed.current, ranges[current]);
    return () => { CSS.highlights.delete("agent-current"); };
  }, [feed, ranges, current, count]);

  function close() {
    setOpen(false);
    setRanges([]);
    trigger.current.focus({ preventScroll: true });
  }

  return <>
    <button type="button" ref={trigger} className="agent-icon" title="채팅 기록 검색" aria-label="채팅 기록 검색"
      aria-expanded={open} onClick={() => open ? close() : setOpen(true)}><Search size={16} /></button>
    {open && <div className="prompt-find agent-history-find" role="search" aria-label="채팅 기록 검색">
      <FindRow field={field} query={query} setQuery={(value) => { setQuery(value); setIndex(0); }}
        options={options} setOptions={(value) => { setOptions(value); setIndex(0); }}
        invalid={!!query && !expression} index={current} count={count}
        move={(step) => setIndex((current + step + count) % count)} close={close} />
    </div>}
  </>;
}
