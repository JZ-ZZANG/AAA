import type { AgentMessage, TokenUsage } from "../../../../electron/agent/contracts.cjs";

export function ordinaryInput(usage: TokenUsage) {
  if (usage.inputTokens == null || usage.cachedInputTokens == null) return undefined;
  const count = usage.inputTokens - usage.cachedInputTokens - (usage.cacheWriteTokens ?? 0);
  return count >= 0 ? count : undefined;
}

export function sessionUsage(messages: readonly AgentMessage[]) {
  const total: TokenUsage = {};
  let measured = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const calls = message.callUsage?.length ? message.callUsage : message.usage ? [message.usage] : [];
    for (const call of calls) {
      for (const field of ["inputTokens", "outputTokens", "reasoningTokens"] as const) {
        if (call[field] != null) total[field] = (total[field] ?? 0) + call[field];
      }
      // 캐시 사용량이 없는 과거 대화는 재사용률의 분모에서도 제외한다.
      if (call.inputTokens && call.cachedInputTokens != null && ordinaryInput(call) != null) {
        measured += call.inputTokens;
        total.cachedInputTokens = (total.cachedInputTokens ?? 0) + call.cachedInputTokens;
      }
    }
  }
  return { ...total, measured };
}
