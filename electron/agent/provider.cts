import type {
  AgentError, AgentModel, ConversationMessage, GenerationOptions, ModelCapabilities,
  TokenUsage, ToolCall, ToolDefinition, ToolResult
} from "./contracts.cjs";

export type ModelRequest = {
  instructions: string;
  stageInstructions?: string;
  summary?: string;
  claudePromptCache?: boolean;
  messages: readonly ConversationMessage[];
  tools: readonly ToolDefinition[];
  toolResults?: readonly ToolResult[];
  options?: GenerationOptions;
};

export type ModelResponse =
  | { ok: false; error: AgentError; usage?: TokenUsage }
  | { ok: true; content: string; usage?: TokenUsage } & (
    | { reason: "complete" | "output_limit" }
    | { reason: "tool_calls"; toolCalls: [ToolCall, ...ToolCall[]] }
  );

export interface ModelProvider {
  capabilities(model: AgentModel): ModelCapabilities;
  // 요청 하나에서 이어지는 도구 호출에 필요한 제공사별 상태는 이 범위에서만 유지한다.
  createTurn(model: AgentModel): {
    generate(
      request: ModelRequest,
      signal: AbortSignal,
      onText: (text: string) => void,
      usage?: TokenUsage
    ): Promise<ModelResponse>;
  };
}
