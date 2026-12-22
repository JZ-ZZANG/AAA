export type AgentSession = {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

export type AgentModel = {
  providerId: string;
  modelId: string;
  profileId?: string;
  profileName?: string;
};

export type ProviderPreset = {
  id: string;
  name: string;
  protocol: "responses" | "chat" | "messages";
  baseUrl: string;
  editableUrl?: boolean;
  local?: boolean;
  keyOptional?: boolean;
};

export type ModelControls = {
  reasoningLevels: string[];
  temperature: boolean;
  temperatureRequiresNone?: boolean;
  maxTemperature?: number;
  outputLimit?: boolean;
  maxOutputTokens?: number;
};

export type ProfileModel = ModelControls & {
  id: string;
  enabled: boolean;
  manual?: boolean;
  options: GenerationOptions;
  reported?: Partial<ModelControls>;
};

export type AgentProfile = {
  id: string;
  name: string;
  providerId: string;
  baseUrl: string;
  hasKey: boolean;
  needsAddressReview?: boolean;
  models: ProfileModel[];
  checkedAt: string | null;
  revision: string;
};

export type ProfileInput = Pick<AgentProfile, "name" | "providerId" | "baseUrl"> & {
  id?: string;
  revision?: string;
  apiKey?: string;
  addressReviewed?: boolean;
  models: Pick<ProfileModel, "id" | "manual" | "enabled" | "options">[];
};

export type EntryKind = "prompt" | "lorebook" | "situation";
export type ReferenceLabel = {
  kind: EntryKind | "work" | "asset" | "selection";
  id?: string;
  title: string;
  source?: EntryKind | "work";
};
export type ProjectReference = ReferenceLabel & { projectId: string; text?: string };

export type EditorSnapshot = {
  projectId: string;
  content: string;
  selection: { start: number; end: number } | null;
} & (
  | { kind: "work"; projectName: string; tags: string[]; characterPreference: string; ageRating: string }
  | { kind: EntryKind; id: string; title: string; keywords?: string[] }
);

export type AgentRequest = AgentRequestScope & {
  prompt: string;
  regenerateId?: string;
  profileId: string;
  revision: string;
  modelId: string;
  editor?: EditorSnapshot | null;
  references?: ProjectReference[];
};

export type PreviewProtocol = ProviderPreset["protocol"] | "responses-gpt62";
export type PreviewMode = "chat" | "references" | "toolResult" | "noTools" | "summary" | "decision" | "decisionResult";
export type ModelSelection = { profileId: string; modelId: string };
export type AuxiliaryRole = "decision" | "summary";

export type AgentPreferences = {
  recentTurns: number;
  autoReduceContext: boolean;
  recentChars: number;
  decisionTurns: number;
  decisionPrompt: string;
  autoSummary: boolean;
  summaryInterval: number;
  summaryInputChars: number;
  summaryChars: number;
  commonPrompt: string;
  claudePromptCache: boolean;
  systemPrompt: string;
  answerPrompt: string;
  allowFollowupTools: boolean;
  summaryPrompt: string;
  toolSpecs: ToolSpec[];
};

export type AgentPreferenceOptions = {
  current: AgentPreferences;
  defaults: AgentPreferences;
  ranges: Record<"recentTurns" | "recentChars" | "decisionTurns" | "summaryInterval" | "summaryInputChars" | "summaryChars", { min: number; max: number }>;
};

export interface AgentApi {
  preferences(): Promise<AgentPreferenceOptions>;
  savePreferences(input: AgentPreferences): Promise<AgentPreferences>;
  preview(input: AgentPreferences, protocol: PreviewProtocol, mode: PreviewMode, withReferences?: boolean): Promise<string>;
  profiles(): Promise<{
    presets: ProviderPreset[];
    profiles: AgentProfile[];
    defaultModel: ModelSelection | null;
    roleModels: Record<AuxiliaryRole, ModelSelection | null>;
  }>;
  setDefaultModel(profileId: string, modelId: string): Promise<void>;
  clearDefaultModel(): Promise<void>;
  setRoleModel(role: AuxiliaryRole, selection: ModelSelection | null): Promise<void>;
  save(input: ProfileInput, refresh: boolean): Promise<AgentProfile>;
  remove(id: string): Promise<void>;
  send(request: AgentRequest): Promise<void>;
  cancel(scope: AgentRequestScope): Promise<void>;
  onEvent(callback: (event: AgentEvent) => void): () => void;
}

export type ModelCapabilities = {
  streaming: boolean;
  toolCalling: boolean;
  temperature: boolean;
  reasoningLevels: readonly string[];
  contextTokens?: number;
  maxOutputTokens?: number;
};

export type GenerationOptions = {
  maxOutputTokens?: number;
  temperature?: number;
  reasoningLevel?: string;
};

export type TokenUsage = {
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
};

export type ModelCallUsage = TokenUsage & {
  stage: "summary" | "summary_failed" | "decision" | "tools" | "tools_unsupported" | "context_limit" | "answer" | "cancelled";
  historyTurns?: number;
  model?: AgentModel;
};

export type AgentError = {
  code: "authentication" | "rate_limit" | "network" | "timeout" | "context_limit"
    | "unsupported" | "tools_unsupported" | "invalid_response" | "tool_error" | "request_limit" | "unknown";
  message: string;
  retryable: boolean;
};

export type ToolName = "get_work" | "list_prompts" | "get_prompt" | "list_lorebooks" | "get_lorebook"
  | "list_situations" | "get_situation" | "list_asset_classifications" | "search_entries" | "get_current_editor" | "get_selection";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type ToolDefinition = {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, JsonValue>; required?: string[]; additionalProperties?: boolean };
};
export type ToolSpec = ToolDefinition & { id: ToolName; enabled: boolean };

// 모델이 보낸 이름과 인자는 등록된 도구 및 매개변수와 대조하기 전까지 신뢰하지 않는다.
export type ToolCall = {
  callId: string;
  name: string;
  arguments: Record<string, JsonValue>;
};

export type ToolResult = { callId: string } & (
  | { ok: true; data: JsonValue }
  | { ok: false; error: AgentError }
);

// 기록에는 조회 결과 원문을 제외하고 문서 위치, 검색어와 건수만 남긴다.
export type ToolTrace = {
  callId: string;
  name: string;
  ok: boolean;
  kind?: EntryKind | "work";
  id?: string;
  title?: string;
  count?: number;
  query?: string;
  error?: string;
};

type UserMessage = { role: "user"; content: string; references?: ReferenceLabel[] };
type AssistantMessage = { role: "assistant"; content: string; toolCalls?: ToolCall[] };
type ToolMessage = { role: "tool"; result: ToolResult };

export type ConversationMessage = UserMessage | AssistantMessage | ToolMessage;

// 한 번의 사용자 요청과 그에 따른 여러 모델 호출 및 도구 결과는 requestId를 공유한다.
export type AgentMessageBody =
  | UserMessage
  | (AssistantMessage & {
      model: AgentModel;
      usage?: TokenUsage;
      modelCalls?: number;
      callUsage?: ModelCallUsage[];
      lookups?: ToolTrace[];
      summaryWarning?: string;
      cancelled?: boolean;
    })
  | ToolMessage;

export type AgentMessage = AgentMessageBody & {
  id: string;
  sessionId: string;
  requestId: string;
  position: number;
  createdAt: string;
};

export type AgentConversation = { session: AgentSession; messages: AgentMessage[] };
export type ModelUsage = AgentModel & TokenUsage & { calls: number };

export interface AgentHistoryApi {
  list(projectId: string): Promise<AgentSession[]>;
  create(projectId: string, title?: string): Promise<AgentSession>;
  open(projectId: string, sessionId: string): Promise<AgentConversation>;
  restore(projectId: string): Promise<AgentConversation | null>;
  rename(projectId: string, sessionId: string, title: string): Promise<AgentSession>;
  delete(projectId: string, sessionId: string): Promise<void>;
  deleteMessage(projectId: string, sessionId: string, messageId: string): Promise<void>;
  usage(projectId: string, sessionId: string): Promise<ModelUsage[]>;
}

export type AgentRequestScope = {
  projectId: string;
  sessionId: string;
  requestId: string;
};

export type FinishReason = "complete" | "output_limit" | "cancelled";

// 스트리밍 중에는 조각을 표시하고 완료 또는 중단 시 저장한 메시지로 교체한다.
export type AgentEvent = AgentRequestScope & (
  | { type: "summarizing" | "generating" | "deciding" }
  | { type: "text-delta"; text: string }
  | { type: "tool-start"; callId: string; name: string }
  | { type: "tool-end"; lookup: ToolTrace }
  | { type: "message"; message: AgentMessage }
  | { type: "finished"; reason: FinishReason }
  | { type: "failed"; error: AgentError }
);
