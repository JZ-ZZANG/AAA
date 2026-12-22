import type { AgentError, AgentEvent, AgentRequestScope, AgentRequest, AgentModel, ModelCallUsage, TokenUsage, ToolCall, ToolResult, ToolTrace } from "./contracts.cjs";
import type { ProfileStore } from "./profiles.cjs";
import type { AgentHistoryStore } from "./store.cjs";
import type { ContextPlan } from "./context.cjs";
import type { AgentPreferences, PreviewMode, PreviewProtocol, ProviderPreset } from "./contracts.cjs";
import type { ReadTools } from "./tools.cjs";
import type { ModelProvider, ModelRequest, ModelResponse } from "./provider.cjs";

const { AgentIssue, issueMessage, apiFailure, httpFailure, systemFailure } = require(__filename.endsWith(".cts") ? "./errors.cts" : "./errors.cjs");
const { ToolStream, wireTools, wireResults } = require(__filename.endsWith(".cts") ? "./tool-protocol.cts" : "./tool-protocol.cjs");
const { planContext, clip, validatePreferences } = require(__filename.endsWith(".cts") ? "./context.cts" : "./context.cjs");
const { chatRequest, answerRequest, decisionRequest, decisionAnswer, summaryRequest } = require(__filename.endsWith(".cts") ? "./prompt.cts" : "./prompt.cjs");

type Connection = Awaited<ReturnType<ProfileStore["connection"]>>;

type Replay = Record<string, unknown>[];

type PayloadConnection = {
  protocol: ProviderPreset["protocol"];
  profile: { providerId: string };
  model: Pick<Connection["model"], "id" | "options">;
};

function payload(connection: PayloadConnection, request: ModelRequest, replay: Replay) {
  const { protocol, model } = connection;
  const { maxOutputTokens, temperature, reasoningLevel } = request.options ?? model.options;
  const history = request.messages.filter((item) => item.role !== "tool")
    .map(({ role, content }) => ({ role, content }));
  if (request.summary && history[0]?.role === "user") {
    history[0].content = "이전 대화 요약 (JSON)\n" + JSON.stringify(request.summary) + "\n\n사용자 요청\n" + history[0].content;
  }
  replay.push(...wireResults(protocol, request.toolResults));
  const messages = [...history, ...replay];
  const tools = wireTools(protocol, request.tools);
  const common = { model: model.id, stream: true, temperature, tools };
  const provider = connection.profile?.providerId;
  // GPT-6.2부터 Responses의 instructions는 입력 뒤에 붙어 캐시 대상에서 제외된다.
  const version = /^gpt-(\d+)\.(\d+)(?:-|$)/.exec(model.id);
  const separate = protocol === "responses" && provider === "openai" && version &&
    (Number(version[1]) > 6 || (Number(version[1]) === 6 && Number(version[2]) >= 2));
  if (separate && request.instructions) messages.unshift({ role: "developer", content: request.instructions });
  const instructions = (separate ? request.stageInstructions :
    [request.instructions, request.stageInstructions].filter(Boolean).join("\n")) || undefined;
  if (protocol === "responses") return {
    path: "/responses",
    body: { ...common, store: false, instructions, input: messages, max_output_tokens: maxOutputTokens,
      reasoning: reasoningLevel ? { effort: reasoningLevel } : undefined }
  };
  if (protocol === "messages") {
    // Claude의 캐시 경계는 도구 명세와 고정 지침 뒤, 단계별 지침과 대화 앞에 둔다.
    const cache = request.claudePromptCache && provider === "anthropic";
    const system = cache && request.instructions ? [
      { type: "text", text: request.instructions, cache_control: { type: "ephemeral" } },
      ...(request.stageInstructions ? [{ type: "text", text: request.stageInstructions }] : [])
    ] : instructions;
    if (cache && !request.instructions && tools?.length) {
      Object.assign(tools.at(-1), { cache_control: { type: "ephemeral" } });
    }
    return {
      path: "/messages",
      body: { ...common, system, messages, max_tokens: maxOutputTokens ?? 4096,
        output_config: reasoningLevel ? { effort: reasoningLevel } : undefined }
    };
  }
  const reasoning = !reasoningLevel ? {} :
    provider === "openrouter" ? { reasoning: { effort: reasoningLevel } } :
    provider === "deepseek" && reasoningLevel === "none" ? { thinking: { type: "disabled" } } :
    { reasoning_effort: reasoningLevel };
  return {
    path: "/chat/completions",
    body: { ...common, ...reasoning, messages: instructions ? [{ role: "system", content: instructions }, ...messages] : messages,
      max_tokens: maxOutputTokens, stream_options: provider === "custom" ? undefined : { include_usage: true } }
  };
}

function decisionContext(settings: AgentPreferences) {
  return { ...settings, recentTurns: settings.decisionTurns, autoSummary: false };
}

function previewRequest(input: AgentPreferences, format: PreviewProtocol, mode: PreviewMode, withReferences = false) {
  const settings: AgentPreferences = validatePreferences(input);
  const protocol = format === "responses-gpt62" ? "responses" : format;
  if (!["responses", "chat", "messages"].includes(protocol)) throw new AgentIssue("요청 형식 오류");
  const turns = [
    { position: 3, question: "주인공의 직업은?", answer: "항해사입니다." },
    { position: 1, question: "무대는 어디야?", answer: "항구 도시입니다." }
  ];
  const plan: ContextPlan = planContext(turns, mode === "decision" ? decisionContext(settings) : settings);
  const tools = mode === "noTools" ? [] : settings.toolSpecs.filter((tool) => tool.enabled);
  const refs = mode === "references" || withReferences ? [{ kind: "prompt", title: "주인공", content: "항해사" }] : undefined;
  let request: ModelRequest = mode === "summary" ? summaryRequest(settings, "이전 요약", [{ question: turns[0].question, answer: turns[0].answer }]) :
    chatRequest(settings, tools, plan.recent, settings.autoSummary ? "이전 요약 예시" : "", "첫 장면을 작성해 줘.", refs);
  const replay: Replay = [];
  if (mode === "decision") {
    request = decisionRequest(settings, tools, plan.recent, "첫 장면을 작성해 줘.");
  } else if (mode === "decisionResult") {
    request = decisionAnswer(settings, request, [{ name: tools[0]?.name, data: { example: "조회 결과 예시" } }]);
  } else if (mode === "toolResult") {
    const tool = tools[0];
    if (!tool) throw new AgentIssue("사용 중인 도구 없음");
    request = answerRequest(settings, request);
    const name = tool.name;
    const id = "call_example";
    const args = Object.fromEntries(tool.parameters.required.map((key) => [key, key === "query" ? "항구" : "example"]));
    if (protocol === "responses") replay.push({ type: "function_call", call_id: id, name, arguments: JSON.stringify(args) });
    else if (protocol === "messages") replay.push({ role: "assistant", content: [{ type: "tool_use", id, name, input: args }] });
    else replay.push({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    request.toolResults = [{ callId: id, ok: true, data: { example: "조회 결과 예시" } }];
  }
  const sample: PayloadConnection = format === "responses-gpt62"
    ? { protocol, profile: { providerId: "openai" }, model: { id: "gpt-6.3-astra", options: {} } }
    : { protocol, profile: { providerId: protocol === "messages" ? "anthropic" : "example" }, model: { id: "example", options: {} } };
  return JSON.stringify(payload(sample, request, replay), null, 2);
}

async function* streamData(response: Response) {
  if (!response.body) throw new Error();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (done) buffer += "\n\n";
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const data = buffer.slice(0, boundary.index).split(/\r?\n/).filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart()).join("\n");
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (!data) continue;
        if (data.trim() === "[DONE]") return;
        yield JSON.parse(data);
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function failure(code: AgentError["code"], message: string, retryable = false): ModelResponse {
  return { ok: false, error: { code, message, retryable } };
}

async function generate(connection: Connection, request: ModelRequest, signal: AbortSignal, onText: (part: string) => void,
  send = fetch, replay: Replay = [], usage: TokenUsage = {}): Promise<ModelResponse> {
  const { path, body } = payload(connection, request, replay);
  const stream = new ToolStream(connection.protocol);
  const timeout = AbortSignal.timeout(300000);
  let received = false;
  try {
    const response = await send(connection.baseUrl + path, {
      method: "POST", headers: { ...connection.headers, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body), signal: AbortSignal.any([signal, timeout]), redirect: "error"
    });
    received = true;
    if (!response.ok) return { ok: false, error: await httpFailure(response) };
    let content = "";
    let reason: "complete" | "output_limit" | undefined;
    let reportedInput: number | undefined;
    for await (const part of streamData(response)) {
      signal.throwIfAborted();
      if (part.error || part.type === "response.failed" || part.type === "error") {
        return { ok: false, error: apiFailure(part.error ?? part.response?.error ?? part, undefined, "응답 생성 실패") };
      }
      stream.push(part);
      const choice = part.choices?.[0];
      const delta = part.type === "response.output_text.delta" || part.type === "response.refusal.delta" ? part.delta :
        part.type === "content_block_delta" ? part.delta?.text : choice?.delta?.content;
      if (typeof delta === "string" && delta) {
        content += delta;
        onText(delta);
      }
      const counts = part.response?.usage ?? part.message?.usage ?? part.usage;
      if (counts) {
        const input = counts.input_tokens ?? counts.prompt_tokens;
        const details = counts.input_tokens_details ?? counts.prompt_tokens_details;
        const cached = details?.cached_tokens ?? counts.cache_read_input_tokens ?? counts.prompt_cache_hit_tokens;
        const written = details?.cache_write_tokens ?? counts.cache_creation_input_tokens;
        const output = counts.output_tokens ?? counts.completion_tokens;
        const reasoning = counts.output_tokens_details?.reasoning_tokens ?? counts.completion_tokens_details?.reasoning_tokens;
        if (Number.isSafeInteger(input) && input >= 0) reportedInput = input;
        if (Number.isSafeInteger(cached) && cached >= 0) usage.cachedInputTokens = cached;
        if (Number.isSafeInteger(written) && written >= 0) usage.cacheWriteTokens = written;
        // Messages는 일반 입력만 보고한다. 스트림의 누적값을 매번 원래 입력에서 다시 계산한다.
        if (reportedInput != null) usage.inputTokens = connection.protocol === "messages"
          ? reportedInput + (usage.cachedInputTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
          : reportedInput;
        if (Number.isSafeInteger(output)) usage.outputTokens = output;
        if (Number.isSafeInteger(reasoning)) usage.reasoningTokens = reasoning;
      }
      if (part.type === "response.incomplete" && part.response?.incomplete_details?.reason !== "max_output_tokens") {
        const reason = part.response?.incomplete_details?.reason;
        return { ok: false, error: apiFailure({ code: reason }, undefined, "응답 미완료") };
      }
      if (choice?.finish_reason === "length" || part.type === "response.incomplete" || part.delta?.stop_reason === "max_tokens") reason = "output_limit";
      if (choice?.finish_reason === "stop" || choice?.finish_reason === "tool_calls" ||
          part.type === "response.completed" || part.type === "message_stop") reason ??= "complete";
      if (["response.completed", "response.incomplete", "message_stop"].includes(part.type)) break;
    }
    if (reason === "complete") {
      try {
        const { calls, replay: items } = stream.finish(content);
        if (calls.length) {
          replay.push(...items);
          return { ok: true, reason: "tool_calls", content, usage, toolCalls: calls };
        }
      } catch { return failure("invalid_response", "도구 호출 형식 오류", true); }
    }
    if (!reason || (!content && reason !== "output_limit")) return failure("invalid_response", "텍스트 응답 누락", true);
    return { ok: true, reason, content, usage };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (timeout.aborted) return failure("timeout", systemFailure("응답 시간 초과", timeout.reason), true);
    return received ? failure("invalid_response", systemFailure("응답 끊김 또는 형식 오류", error), true) :
      failure("network", systemFailure("모델 서버 연결 실패", error), true);
  }
}

function modelProvider(connection: Connection, send: typeof fetch): ModelProvider {
  return {
    capabilities: () => ({
      streaming: true, toolCalling: true, temperature: connection.model.temperature,
      reasoningLevels: connection.model.reasoningLevels
    }),
    createTurn: () => {
      let replay: Replay = [];
      return { generate: async (request, signal, onText, usage) => {
        // 전송에 실패한 요청의 도구 결과가 재시도 시 다시 누적되지 않도록 한다.
        const attempt = replay.slice();
        const result = await generate(connection, request, signal, onText, send, attempt, usage);
        if (result.ok) replay = attempt;
        return result;
      } };
    }
  };
}

const maxToolRounds = 8;
const maxToolCalls = 16;
const maxContextRetries = 3;

function agentModel({ profile, model }: Connection): AgentModel {
  return { providerId: profile.providerId, profileId: profile.id, profileName: profile.name, modelId: model.id };
}

function supportKey({ profile, model }: Connection) {
  return JSON.stringify([profile.id, profile.revision, model.id]);
}

function lookupTrace(call: ToolCall, result: ToolResult, input: AgentRequest): ToolTrace {
  const trace: ToolTrace = { callId: call.callId, name: call.name, ok: result.ok };
  if ((call.name === "search_entries" || call.name === "list_asset_classifications") && typeof call.arguments?.query === "string") {
    trace.query = call.arguments.query;
  }
  if (result.ok === false) return { ...trace, error: result.error.message };
  const data = result.data;
  if (data === null) return { ...trace, count: 0 };
  if (!data || typeof data !== "object" || Array.isArray(data)) return trace;
  const editor = input.editor;
  if (call.name === "get_selection" && editor?.projectId === input.projectId) {
    trace.kind = editor.kind;
    trace.title = editor.kind === "work" ? editor.projectName : editor.title;
    if (editor.kind !== "work") trace.id = editor.id;
  }
  if (Array.isArray(data.items)) trace.count = data.items.length;
  const kind = data.kind;
  if (kind === "work" || kind === "prompt" || kind === "lorebook" || kind === "situation") trace.kind = kind;
  if (typeof data.id === "string") trace.id = data.id;
  const title = data.title ?? data.projectName;
  if (typeof title === "string") trace.title = title;
  return trace;
}

function addUsage(total: TokenUsage, usage: TokenUsage = {}) {
  for (const field of ["inputTokens", "cachedInputTokens", "cacheWriteTokens", "outputTokens", "reasoningTokens"] as const) {
    if (usage[field] != null) total[field] = (total[field] ?? 0) + usage[field];
  }
}

class AgentChat {
  private unsupportedTools = new Set<string>();
  private running = new Map<string, { scope: AgentRequestScope; controller: AbortController }>();
  private readTools?: (input: AgentRequest) => ReadTools;

  constructor(readTools?: (input: AgentRequest) => ReadTools) {
    this.readTools = readTools;
  }

  cancel(owner: number, scope: AgentRequestScope) {
    const job = this.running.get(owner + ":" + scope.sessionId);
    if (job && job.scope.requestId === scope.requestId && job.scope.projectId === scope.projectId) job.controller.abort();
  }

  async run(owner: number, input: AgentRequest, history: AgentHistoryStore, profiles: ProfileStore, emit: (event: AgentEvent) => void, send = fetch) {
    const { projectId, sessionId, requestId } = input;
    const scope = { projectId, sessionId, requestId };
    const key = owner + ":" + sessionId;
    const original = input.regenerateId ? history.question(projectId, sessionId, input.regenerateId) : undefined;
    if (original) {
      const selections = (input.references ?? []).filter((ref) => ref.kind === "selection");
      const references = (original.references ?? []).map((ref) => {
        if (ref.kind !== "selection") return { ...ref, projectId };
        const index = selections.findIndex((item) => item.projectId === projectId && item.id === ref.id && item.source === ref.source);
        if (index < 0) throw new AgentIssue("선택한 텍스트 재첨부 필요");
        return selections.splice(index, 1)[0];
      });
      input = { ...input, prompt: original.content, references };
    }
    if (!input.prompt?.trim()) throw new AgentIssue("메시지 누락");
    if (!requestId) throw new AgentIssue("요청 ID 누락");
    if (this.running.has(key)) throw new AgentIssue("중복 요청");
    const controller = new AbortController();
    this.running.set(key, { scope, controller });
    const { signal } = controller;
    let saveCancelled: (() => void) | undefined;
    try {
      const connection = await profiles.connection(input.profileId, input.revision, input.modelId);
      const roles = profiles.roleModels();
      const toolSupportKey = supportKey(connection);
      const { current: settings } = history.preferences();
      const before = original?.position;
      const priorTurns = () => history.completedTurns(projectId, sessionId, before);
      const cached = settings.autoSummary ? history.summary(projectId, sessionId) : undefined;
      const plan: ContextPlan = planContext(priorTurns(), settings, before != null && cached?.position >= before ? undefined : cached);
      const model = agentModel(connection);
      const provider = modelProvider(connection, send);
      signal.throwIfAborted();
      const refs = input.references ?? [];
      if (!Array.isArray(refs)) throw new AgentIssue("참고 자료 오류");
      const reader = this.readTools?.(input);
      reader?.configure(settings.toolSpecs);
      if (refs.length && !reader) throw new AgentIssue("참고 자료 조회 불가");
      const selected = refs.length ? reader.resolveReferences(refs) : null;
      const selectionOnly = selected && refs.every((ref) => ref.kind === "selection");
      const available = !selectionOnly && reader?.definitions.length ? reader : null;
      const judge = roles.decision && available
        ? await profiles.connection(roles.decision.profileId, roles.decision.revision, roles.decision.modelId) : null;
      const summaryConnection = plan.update && roles.summary
        ? await profiles.connection(roles.summary.profileId, roles.summary.revision, roles.summary.modelId) : null;
      signal.throwIfAborted();
      let tools = !this.unsupportedTools.has(toolSupportKey) && provider.capabilities(model).toolCalling ? available : null;
      if (!input.regenerateId) {
        const user = history.appendMessage(scope, { role: "user", content: input.prompt,
          ...(selected ? { references: selected.labels } : {}) });
        emit({ ...scope, type: "message", message: user });
      }
      const callUsage: ModelCallUsage[] = [];
      const lookups: ToolTrace[] = [];
      let partial = "";
      let inFlight: { historyTurns: number; model?: AgentModel; usage: TokenUsage } | undefined;
      let summaryWarning = "";
      const saveAnswer = (content: string, cancelled = false) => {
        const usage: TokenUsage = {};
        for (const call of callUsage) addUsage(usage, call);
        const message = history.appendMessage(scope, {
          role: "assistant", content, model, usage, modelCalls: callUsage.length, callUsage,
          ...(cancelled ? { cancelled: true } : {}),
          ...(summaryWarning ? { summaryWarning } : {}),
          ...(lookups.length ? { lookups } : {})
        }, input.regenerateId);
        emit({ ...scope, type: "message", message });
      };
      saveCancelled = () => {
        if (inFlight) {
          const { usage, ...source } = inFlight;
          callUsage.push({ stage: "cancelled", ...source, ...usage });
        }
        if (partial || callUsage.length) saveAnswer(partial, true);
      };
      if (plan.update) {
        emit({ ...scope, type: "summarizing" });
        signal.throwIfAborted();
        const source = { historyTurns: plan.update.turns.length, ...(summaryConnection ? { model: agentModel(summaryConnection) } : {}) };
        inFlight = { ...source, usage: {} };
        const summary = await generate(summaryConnection ?? connection,
          summaryRequest(settings, plan.summary, plan.update.turns), signal, () => {}, send, [], inFlight.usage);
        signal.throwIfAborted();
        inFlight = undefined;
        if (summary.ok && summary.reason === "complete" && summary.content.trim()) {
          callUsage.push({ stage: "summary", ...source, ...summary.usage });
          plan.summary = clip(summary.content.trim(), settings.summaryChars || Infinity);
          if (!input.regenerateId) history.saveSummary(projectId, sessionId, { position: plan.update.position, content: plan.summary }, settings);
        } else {
          callUsage.push({ stage: "summary_failed", ...source, ...summary.usage });
          summaryWarning = "대화 요약 실패 · " + (summary.ok === false ? summary.error.message :
            summary.reason === "output_limit" ? "최대 출력 토큰 도달" : "요약 응답 오류");
        }
        emit({ ...scope, type: "generating" });
      }
      // 한 질문에서 판단과 답변이 총 세 번의 재시도 기회를 공유한다.
      let retries = 0;
      const withHistory = (target: Connection, role: "decision" | "answer", context: ContextPlan) => {
        const targetModel = agentModel(target);
        const turn = modelProvider(target, send).createTurn(targetModel);
        const modelKey = JSON.stringify([role, target.profile.providerId, target.profile.id, target.model.id]);
        const limit = settings.autoReduceContext ? history.contextLimit(projectId, sessionId, modelKey) : undefined;
        let historyTurns = Math.min(context.recent.length / 2, limit ?? Infinity);
        const source = role === "decision" ? { model: targetModel } : {};
        return async (base: ModelRequest, onText: (text: string) => void, temporary = false) => {
          const initialTurns = historyTurns;
          for (;;) {
            signal.throwIfAborted();
            // 현재 질문은 항상 유지하고 앞에서부터 이전 질문·답변을 쌍으로 제외한다.
            const messages = base.messages.slice(-(historyTurns * 2 + 1));
            let started = false;
            inFlight = { historyTurns, ...source, usage: {} };
            const result = await turn.generate({ ...base, messages }, signal, (text) => {
              started = true;
              onText(text);
            }, inFlight.usage);
            signal.throwIfAborted();
            inFlight = undefined;
            const usage = { historyTurns, ...source, ...result.usage };
            if (result.ok === true) {
              if (!temporary && historyTurns < initialTurns) history.saveContextLimit(projectId, sessionId, modelKey, historyTurns);
              return { result, usage };
            }
            if (result.error.code !== "context_limit" || started || !settings.autoReduceContext ||
                historyTurns === 0 || retries >= maxContextRetries) return { result, usage };
            callUsage.push({ stage: "context_limit", ...usage });
            retries++;
            historyTurns--;
          }
        };
      };
      const answer = withHistory(connection, "answer", plan);
      const makeRequest = (): ModelRequest => chatRequest(settings, tools?.definitions ?? [], plan.recent,
        plan.summary, input.prompt, selected?.materials);
      let request = makeRequest();
      // 원문은 이미 요청에 포함되어 있으므로 이번 질문 안에서 위치만 기억한다.
      const sources = selected?.sources ?? new Map<string, string>();
      let toolResults: ToolResult[] = [];
      let toolRounds = 0;
      let toolCalls = 0;
      const execute = async (calls: ToolCall[], decision = false) => {
        if (toolRounds >= maxToolRounds || toolCalls + calls.length > maxToolCalls) {
          emit({ ...scope, type: "failed", error: { code: "request_limit", message: "도구 호출 한도 초과", retryable: false } });
          return null;
        }
        toolRounds++;
        toolCalls += calls.length;
        const results: ToolResult[] = [];
        for (const call of calls) {
          signal.throwIfAborted();
          const { name, key, run } = available.prepare(call);
          const source = key && sources.get(key);
          if (source) {
            // 각 호출 ID에는 결과가 필요하다. 판단 모델의 호출 ID는 답변 모델에 넘기지 않는다.
            results.push({ callId: call.callId, ok: true, data: { alreadyProvided: source } });
            continue;
          }
          emit({ ...scope, type: "tool-start", callId: call.callId, name });
          await new Promise<void>((resolve) => setImmediate(resolve));
          signal.throwIfAborted();
          const output = run();
          if (output.ok && key) {
            sources.set(key, decision ? "작품 조회 결과[" + results.length + "]" : "도구 결과 " + call.callId);
          }
          const lookup = lookupTrace({ ...call, name }, output, input);
          lookups.push(lookup);
          results.push(output);
          emit({ ...scope, type: "tool-end", lookup });
        }
        return results;
      };
      if (judge && !this.unsupportedTools.has(supportKey(judge))) {
        emit({ ...scope, type: "deciding" });
        const context: ContextPlan = planContext(priorTurns(), decisionContext(settings));
        const decide = withHistory(judge, "decision", context);
        const { result: decision, usage } = await decide(
          decisionRequest(settings, available.definitions, context.recent, input.prompt), () => {});
        if (decision.ok === false) {
          if (decision.error.code !== "tools_unsupported") {
            return emit({ ...scope, type: "failed", error: { ...decision.error, message: "판단 모델 · " + decision.error.message } });
          }
          callUsage.push({ stage: "tools_unsupported", ...usage });
          this.unsupportedTools.add(supportKey(judge));
          if (supportKey(judge) === toolSupportKey) {
            tools = null;
            request = makeRequest();
          }
        } else {
          callUsage.push({ stage: "decision", ...usage });
          if (decision.reason === "tool_calls") {
            const results = await execute(decision.toolCalls, true);
            if (!results) return;
            request = decisionAnswer(settings, request, results.map((result, index) => ({
              name: decision.toolCalls[index].name, arguments: decision.toolCalls[index].arguments,
              ...(result.ok === false ? { error: result.error.message } : { data: result.data })
            })));
          } else if (decision.reason === "complete") {
            request = decisionAnswer(settings, request, []);
          }
        }
        emit({ ...scope, type: "generating" });
      }
      const onText = (text: string) => {
        partial += text;
        emit({ ...scope, type: "text-delta", text });
      };
      for (let round = 0; ; round++) {
        signal.throwIfAborted();
        // 특정 첨부나 조회 결과 때문에 줄인 턴 수는 다음 질문까지 제한하지 않는다.
        const temporary = !!selected || lookups.length > 0 || toolResults.length > 0;
        let { result, usage: call } = await answer({ ...request, toolResults }, onText, temporary);
        if (result.ok === false && result.error.code === "tools_unsupported" && request.tools.length && round === 0) {
          callUsage.push({ stage: "tools_unsupported", ...call });
          signal.throwIfAborted();
          this.unsupportedTools.add(toolSupportKey);
          tools = null;
          request = lookups.length ? { ...request, tools: [] } : makeRequest();
          ({ result, usage: call } = await answer(request, onText, temporary));
        }
        signal.throwIfAborted();
        if (result.ok === false) return emit({ ...scope, type: "failed", error: result.error });
        callUsage.push({ stage: result.reason === "tool_calls" ? "tools" : "answer", ...call });
        if (result.reason !== "tool_calls") {
          if (result.content) saveAnswer(result.content);
          return emit({ ...scope, type: "finished", reason: result.reason });
        }
        if (!tools || !request.tools.length) throw new AgentIssue("미지원 도구 요청");
        partial = "";
        const previousLookups = lookups.length;
        const results = await execute(result.toolCalls);
        if (!results) return;
        toolResults = results;
        if (round === 0) request = answerRequest(settings, request);
        else if (lookups.length === previousLookups) request = { ...request, tools: [] };
      }
    } catch (error) {
      if (signal.aborted) {
        saveCancelled?.();
        emit({ ...scope, type: "finished", reason: "cancelled" });
      }
      else emit({ ...scope, type: "failed", error: { code: "unknown", message: issueMessage(error, "대화 처리 실패"), retryable: false } });
    } finally {
      this.running.delete(key);
    }
  }
}

module.exports = { AgentChat, generate, previewRequest };
