import { memo } from "react";
import { ChevronRight } from "lucide-react";
import type { AgentMessage, ModelCallUsage } from "../../../../electron/agent/contracts.cjs";
import { MarkdownPreview } from "../../components/MarkdownPreview";
import { ordinaryInput, type sessionUsage } from "./usage";

type Answer = Extract<AgentMessage, { role: "assistant" }>;

const stages: Record<ModelCallUsage["stage"], string> = {
  summary: "대화 요약",
  summary_failed: "요약 실패",
  decision: "조회 판단",
  tools: "도구 요청",
  tools_unsupported: "도구 미지원",
  context_limit: "입력 한도 초과",
  cancelled: "생성 중단",
  answer: "답변 생성"
};

function tokens(value?: number) {
  return value == null ? "–" : value.toLocaleString("ko-KR");
}

type Cumulative = ReturnType<typeof sessionUsage>;

function UsageDetails({ message, cumulative }: { message: Answer; cumulative?: Cumulative }) {
  const { usage, callUsage } = message;
  const hasTokens = usage?.inputTokens != null || usage?.outputTokens != null || usage?.reasoningTokens != null;
  const lastTurns = callUsage?.at(-1)?.historyTurns;
  if (!hasTokens && lastTurns == null) return null;
  const missing = callUsage?.some((call) => call.stage === "cancelled" && (call.inputTokens == null || call.outputTokens == null));
  const total = hasTokens ? `${missing ? "확인된 사용량 · " : ""}입력 ${tokens(usage.inputTokens)} · 출력 ${tokens(usage.outputTokens)} 토큰`
    : missing ? "토큰 확인 불가"
    : `이전 대화 ${tokens(lastTurns)}턴`;
  if (!callUsage?.length) {
    return <small className="agent-usage">
      {total}
      {usage.reasoningTokens != null && ` · 출력 중 추론 ${tokens(usage.reasoningTokens)}`}
    </small>;
  }
  const rows: [string, (call: ModelCallUsage) => number | undefined][] = [
    ["전체 입력", (call) => call.inputTokens],
    ["일반 입력", ordinaryInput],
    ["캐시 읽기", (call) => call.cachedInputTokens],
    ["캐시 쓰기", (call) => call.cacheWriteTokens],
    ["출력", (call) => call.outputTokens],
    ["출력 중 추론", (call) => call.reasoningTokens]
  ];

  return <details className="agent-usage" onToggle={(event) => {
    if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "nearest" });
  }}>
    <summary><ChevronRight size={13} aria-hidden="true" />
      {total}
    </summary>
    <div>
      <table aria-label="API 호출별 토큰 사용 내역">
        <thead><tr>
          <th scope="col">항목</th>
          {callUsage.map((call, index) => <th scope="col" key={index}>{index + 1}차 · {stages[call.stage]}
            {call.model && <small>{call.model.profileName || call.model.providerId} · {call.model.modelId}</small>}
          </th>)}
        </tr></thead>
        <tbody>
          {callUsage.some((call) => call.historyTurns != null) && <tr>
            <th scope="row">이전 대화</th>
            {callUsage.map((call, index) => <td key={index}>
              {call.historyTurns == null ? "–" : `${tokens(call.historyTurns)}턴`}
            </td>)}
          </tr>}
          {rows.map(([label, value]) => (callUsage.some((call) => value(call) != null) ||
            (missing && (label === "전체 입력" || label === "출력"))) &&
          <tr key={label}>
            <th scope="row">{label}</th>
            {callUsage.map((call, index) => <td key={index}>{call.stage === "cancelled" && value(call) == null &&
              (label === "전체 입력" || label === "출력") ? "확인 불가" : tokens(value(call))}</td>)}
          </tr>)}</tbody>
      </table>
    </div>
    {cumulative && (cumulative.inputTokens != null || cumulative.outputTokens != null) && <footer>
      대화 누적 · 입력 {tokens(cumulative.inputTokens)} · 출력 {tokens(cumulative.outputTokens)}
      {cumulative.reasoningTokens != null && ` · 출력 중 추론 ${tokens(cumulative.reasoningTokens)}`}
      {cumulative.cachedInputTokens != null && <div>
        캐시 재사용 {tokens(cumulative.cachedInputTokens)} / {tokens(cumulative.measured)} 토큰
        {" "}({(100 * cumulative.cachedInputTokens / cumulative.measured).toFixed(1)}%)
      </div>}
    </footer>}
  </details>;
}

export const AgentAnswer = memo(function AgentAnswer({ content, message, cumulative }: {
  content: string; message?: Answer; cumulative?: Cumulative;
}) {
  return <>
    {content && <MarkdownPreview content={content} chat />}
    {message?.cancelled && <small>생성 중단</small>}
    {message?.summaryWarning && <small role="alert">{message.summaryWarning}</small>}
    {message && <UsageDetails message={message} cumulative={cumulative} />}
  </>;
});
