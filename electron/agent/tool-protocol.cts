import type { ProviderPreset, ToolCall, ToolDefinition, ToolResult } from "./contracts.cjs";


type Protocol = ProviderPreset["protocol"];
type WireItem = Record<string, any>;

function wireTools(protocol: Protocol, definitions: readonly ToolDefinition[]) {
  if (!definitions?.length) return undefined;
  return definitions.map(({ name, description, parameters }) => {
    if (protocol === "messages") return { name, description, input_schema: parameters };
    if (protocol === "responses") return { type: "function", name, description, parameters, strict: false };
    return { type: "function", function: { name, description, parameters } };
  });
}

function wireResults(protocol: Protocol, results: readonly ToolResult[]): WireItem[] {
  if (!results?.length) return [];
  const items = results.map((result) => {
    const content = JSON.stringify(result.ok === false ? { error: result.error.message } : result.data);
    if (protocol === "responses") return { type: "function_call_output", call_id: result.callId, output: content };
    if (protocol === "messages") return { type: "tool_result", tool_use_id: result.callId, content, is_error: !result.ok };
    return { role: "tool", tool_call_id: result.callId, content };
  });
  return protocol === "messages" ? [{ role: "user", content: items }] : items;
}

function parseArgs(raw: unknown) {
  if (typeof raw === "string" && raw.length > 65536) throw new Error();
  const args = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error();
  return args;
}

// 한 번의 모델 응답에서 스트리밍된 조각을 인덱스별로 모은다.
// 제공사 서명과 추론 데이터는 같은 요청을 이어 갈 때만 사용한다.
class ToolStream {
  private protocol: Protocol;
  private items = new Map<number, WireItem>();
  private json = new Map<number, string>();
  private reasoning = "";
  private expectsCalls = false;

  constructor(protocol: Protocol) {
    this.protocol = protocol;
  }

  private append(index: number, delta: string) {
    const raw = (this.json.get(index) ?? "") + delta;
    if (raw.length > 65536) throw new Error();
    this.json.set(index, raw);
  }

  push(part: WireItem) {
    if (this.protocol === "responses") {
      const index = part.output_index;
      if (part.type === "response.output_item.added" || part.type === "response.output_item.done") {
        this.items.set(index, part.item);
      } else if (part.type === "response.function_call_arguments.delta") {
        this.append(index, part.delta);
      } else if (part.type === "response.function_call_arguments.done") {
        this.json.set(index, part.arguments);
      } else if (part.type === "response.completed" && Array.isArray(part.response?.output)) {
        part.response.output.forEach((item: WireItem, i: number) => this.items.set(i, item));
      }
      return;
    }
    if (this.protocol === "messages") {
      const index = part.index;
      if (part.type === "content_block_start") this.items.set(index, { ...part.content_block });
      if (part.type === "content_block_delta") {
        const block = this.items.get(index);
        const delta = part.delta;
        if (delta.type === "input_json_delta") this.append(index, delta.partial_json);
        if (block?.type === "text" && delta.type === "text_delta") block.text += delta.text;
        if (block?.type === "thinking" && delta.type === "thinking_delta") block.thinking += delta.thinking;
        if (block?.type === "thinking" && delta.type === "signature_delta") block.signature = delta.signature;
      }
      if (part.delta?.stop_reason === "tool_use") this.expectsCalls = true;
      return;
    }
    const choice = part.choices?.[0];
    if (choice?.finish_reason === "tool_calls") this.expectsCalls = true;
    const delta = choice?.delta;
    if (typeof delta?.reasoning_content === "string") this.reasoning += delta.reasoning_content;
    for (const piece of delta?.tool_calls ?? []) {
      const index = piece.index ?? 0;
      const call = this.items.get(index) ?? { type: "function", function: { name: "", arguments: "" } };
      if (piece.id) {
        if (call.id && call.id !== piece.id) throw new Error();
        call.id = piece.id;
      }
      if (piece.extra_content) call.extra_content = piece.extra_content;
      if (piece.function?.name) call.function.name += piece.function.name;
      if (typeof piece.function?.arguments === "string") this.append(index, piece.function.arguments);
      this.items.set(index, call);
    }
  }

  finish(content: string) {
    const calls: ToolCall[] = [];
    const items: WireItem[] = [];
    const ids = new Set<string>();
    const add = (callId: string, name: string, raw: unknown) => {
      if (typeof callId !== "string" || !callId.trim() || callId.length > 512 || ids.has(callId) ||
          typeof name !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(name)) throw new Error();
      ids.add(callId);
      calls.push({ callId, name, arguments: parseArgs(raw) });
    };
    for (const [index, item] of [...this.items].sort(([a], [b]) => a - b)) {
      const raw = this.json.get(index);
      if (this.protocol === "responses") {
        if (item.type === "function_call") {
          if (item.status && item.status !== "completed") throw new Error();
          item.arguments = item.arguments || raw;
          add(item.call_id, item.name, item.arguments);
        } else if (item.type !== "message" && item.type !== "reasoning") continue;
      } else if (this.protocol === "messages") {
        if (item.type === "tool_use") {
          if (raw) item.input = parseArgs(raw);
          add(item.id, item.name, item.input);
        }
      } else {
        item.function.arguments = raw;
        add(item.id, item.function.name, raw);
      }
      items.push(item);
    }
    if (this.expectsCalls && !calls.length) throw new Error();
    if (this.protocol === "responses") return { calls, replay: items };
    if (this.protocol === "messages") return { calls, replay: [{ role: "assistant", content: items }] };
    return { calls, replay: [{ role: "assistant", content: content || null, tool_calls: items,
      reasoning_content: this.reasoning || undefined }] };
  }
}

module.exports = { ToolStream, wireTools, wireResults };
