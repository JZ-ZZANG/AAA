import type { RefObject } from "react";
import { ArrowDown, ArrowUp, CaseSensitive, Regex, WholeWord, X } from "lucide-react";
import type { FindOptions } from "./prompt-search";

const switches = [
  ["matchCase", "대/소문자 구분", CaseSensitive],
  ["wholeWord", "단어 단위로 찾기", WholeWord],
  ["regex", "정규식 사용", Regex]
] as const;

type Props = {
  field: RefObject<HTMLInputElement>;
  shortcut?: string;
  query: string;
  setQuery: (value: string) => void;
  options: FindOptions;
  setOptions: (value: FindOptions) => void;
  invalid: boolean;
  index: number;
  count: number;
  move: (step: number) => void;
  close: () => void;
};

export function FindRow({ field, shortcut, query, setQuery, options, setOptions, invalid, index, count, move, close }: Props) {
  return <div className="find-row">
    <div className="find-field">
      <input ref={field} placeholder="찾기" title={shortcut ? `찾기 (${shortcut})` : "채팅 기록 검색"} aria-label="찾기" aria-invalid={invalid} value={query} spellCheck={false} onChange={(event) => setQuery(event.target.value)} />
      {switches.map(([key, label, Icon]) => <button key={key} type="button" title={label} aria-label={label} aria-pressed={options[key]}
        onClick={() => setOptions({ ...options, [key]: !options[key] })}><Icon size={16} /></button>)}
    </div>
    <span className="find-count" role="status">{invalid ? "정규식 오류" : query ? count ? (index + 1) + " / " + count : "결과 없음" : ""}</span>
    <button type="button" title={shortcut ? "이전 결과 (Shift+Enter)" : "이전 결과"} aria-label="이전 결과" disabled={!count} onClick={() => move(-1)}><ArrowUp size={16} /></button>
    <button type="button" title={shortcut ? "다음 결과 (Enter)" : "다음 결과"} aria-label="다음 결과" disabled={!count} onClick={() => move(1)}><ArrowDown size={16} /></button>
    <button type="button" title={shortcut ? "닫기 (Esc)" : "닫기"} aria-label="검색 닫기" onClick={close}><X size={16} /></button>
  </div>;
}
