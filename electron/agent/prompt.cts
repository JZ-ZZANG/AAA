import type { AgentPreferences, ConversationMessage, JsonValue, ToolDefinition } from "./contracts.cjs";
import type { HistoryTurn } from "./context.cjs";
import type { ModelRequest } from "./provider.cjs";

function chatRequest(settings: AgentPreferences, tools: readonly ToolDefinition[], recent: ConversationMessage[],
  summary: string, question: string, references?: JsonValue[]): ModelRequest {
  const messages: ConversationMessage[] = [];
  for (const item of recent) {
    if (item.role !== "tool") messages.push({ role: item.role, content: item.content });
  }
  const content = references?.length ? question + "\n\n참고 자료 (JSON)\n" + JSON.stringify(references) : question;
  messages.push({ role: "user", content });
  return {
    instructions: settings.commonPrompt, stageInstructions: tools.length ? settings.systemPrompt : undefined,
    claudePromptCache: settings.claudePromptCache, summary, messages, tools
  };
}

function answerRequest(settings: AgentPreferences, initial: ModelRequest): ModelRequest {
  return {
    ...initial,
    stageInstructions: settings.answerPrompt,
    tools: settings.allowFollowupTools ? initial.tools : []
  };
}

function decisionRequest(settings: AgentPreferences, tools: readonly ToolDefinition[], recent: ConversationMessage[], question: string): ModelRequest {
  return {
    instructions: settings.decisionPrompt,
    claudePromptCache: settings.claudePromptCache,
    messages: [...recent, { role: "user", content: question }],
    tools
  };
}

// 다른 모델의 도구 호출 ID와 서명은 이어 쓸 수 없으므로 조회한 자료만 질문에 덧붙인다.
function decisionAnswer(settings: AgentPreferences, initial: ModelRequest, results: JsonValue[]): ModelRequest {
  if (!results.length) return { ...initial, tools: [], stageInstructions: undefined };
  const messages = initial.messages.slice();
  const last = messages.at(-1);
  if (last?.role === "user") {
    messages[messages.length - 1] = { ...last, content: last.content + "\n\n작품 조회 결과 (JSON)\n" + JSON.stringify(results) };
  }
  return answerRequest(settings, { ...initial, messages });
}

function summaryRequest(settings: AgentPreferences, previousSummary: string, turns: Pick<HistoryTurn, "question" | "answer">[]): ModelRequest {
  return {
    instructions: settings.summaryPrompt + (settings.summaryChars ? "\n최대 " + settings.summaryChars + "자로 작성합니다." : ""),
    claudePromptCache: settings.claudePromptCache,
    messages: [{ role: "user", content: JSON.stringify({ previousSummary, turns }) }],
    tools: []
  };
}

module.exports = { chatRequest, answerRequest, decisionRequest, decisionAnswer, summaryRequest };
