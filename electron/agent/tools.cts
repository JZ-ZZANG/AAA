import type { AgentReadStore } from "../store.cjs";
import type { EditorSnapshot, EntryKind, JsonValue, ProjectReference, ReferenceLabel, ToolCall, ToolDefinition, ToolName, ToolResult, ToolSpec } from "./contracts.cjs";

const { AgentIssue } = require(__filename.endsWith(".cts") ? "./errors.cts" : "./errors.cjs");

const kinds: EntryKind[] = ["prompt", "lorebook", "situation"];
type Field = { type: "string"; minLength: number; enum?: string[] };

const id: Field = { type: "string", minLength: 1 };
const query: Field = { type: "string", minLength: 1 };
const folder = { folderId: { type: "string", minLength: 0 } as Field };

const descriptions: Record<string, string> = {
  id: "목록 또는 검색 결과에서 얻은 문서 ID",
  query: "검색할 문자열",
  folderId: "폴더 ID. 생략하면 전체, 빈 문자열이면 미분류",
  kind: "검색할 문서 종류. 생략하면 전체"
};

function define(name: ToolName, description: string, fields: Record<string, Field>, required: string[] = []): ToolDefinition & { name: ToolName } {
  const properties = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, {
    ...field, description: descriptions[key]
  }]));
  return { name, description, parameters: { type: "object", properties, required, additionalProperties: false } };
}

const definitions = [
  define("get_work", "현재 작품의 이름, 소개, 태그, 캐릭터 선호도, 이용 등급 조회", {}),
  define("list_prompts", "프롬프트 ID, 제목, 폴더 목록. 빈 folderId는 미분류", folder),
  define("get_prompt", "ID로 프롬프트 본문 조회", { id }, ["id"]),
  define("list_lorebooks", "로어북 ID, 제목, 키워드, 폴더 목록. 빈 folderId는 미분류", folder),
  define("get_lorebook", "ID로 로어북 키워드와 본문 조회", { id }, ["id"]),
  define("list_situations", "시작 상황 ID, 제목, 폴더 목록. 빈 folderId는 미분류", folder),
  define("get_situation", "ID로 시작 상황 본문 조회", { id }, ["id"]),
  define("list_asset_classifications", "에셋 분류 기준별 표시명과 저장값 목록. query로 기준명이나 값을 검색. 실제 이미지 보유 여부는 확인할 수 없음", { query }),
  define("search_entries", "제목, 본문, 로어북 키워드에서 문자열 검색. kind 생략 시 전체 문서 검색",
    { query, kind: { type: "string", enum: kinds, minLength: 1 } }, ["query"]),
  define("get_current_editor", "질문 전송 시 편집 중인 작품 소개 또는 문서 조회", {}),
  define("get_selection", "질문 전송 시 편집기에서 선택한 텍스트만 조회", {})
];

const defaultToolSpecs: ToolSpec[] = definitions.map((def) => ({ id: def.name, enabled: true, ...def }));

function validateSchema(spec: ToolSpec, base: ToolDefinition) {
  const schema = spec.parameters;
  const fail = (key: string) => { throw new AgentIssue(spec.id + " · " + key + " 명세 오류"); };
  if (!schema || schema.type !== "object" || schema.additionalProperties !== false ||
      !schema.properties || typeof schema.properties !== "object" || Array.isArray(schema.properties) ||
      Object.keys(schema).some((key) => !["type", "properties", "required", "additionalProperties"].includes(key))) fail("parameters");
  const required = schema.required ?? [];
  if (!Array.isArray(required) || new Set(required).size !== required.length ||
      required.some((key) => typeof key !== "string" || !Object.hasOwn(schema.properties, key)) ||
      base.parameters.required.some((key) => !required.includes(key))) fail("required");
  for (const [key, raw] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(base.parameters.properties, key) || !raw || typeof raw !== "object" || Array.isArray(raw)) fail(key);
    const original = base.parameters.properties[key] as Field;
    const field = raw as Field & { description?: string };
    if (field.type !== original.type || Object.keys(field).some((k) => !Object.hasOwn(original, k)) ||
        (field.description !== undefined && typeof field.description !== "string")) fail(key);
    if (!Number.isSafeInteger(field.minLength) || field.minLength < original.minLength) fail(key);
    if (original.enum && (!Array.isArray(field.enum) || !field.enum.length ||
        field.enum.some((value) => !original.enum.includes(value)))) fail(key);
  }
}

function validateToolSpecs(specs: ToolSpec[]): ToolSpec[] {
  if (!Array.isArray(specs) || specs.length !== definitions.length) throw new AgentIssue("도구 목록 오류");
  const ids = new Set<string>();
  const names = new Set<string>();
  return specs.map((spec) => {
    const base = definitions.find((item) => item.name === spec?.id);
    if (!base || ids.has(spec.id) || typeof spec.enabled !== "boolean") throw new AgentIssue("도구 목록 오류");
    if (typeof spec.name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(spec.name) || names.has(spec.name) ||
        definitions.some((item) => item.name === spec.name && item.name !== spec.id)) throw new AgentIssue(spec.id + " · 도구 이름 오류");
    if (typeof spec.description !== "string" || !spec.description.trim()) throw new AgentIssue(spec.id + " · 도구 설명 누락");
    validateSchema(spec, base);
    ids.add(spec.id);
    names.add(spec.name);
    return { id: spec.id, enabled: spec.enabled, name: spec.name, description: spec.description,
      parameters: { ...spec.parameters, required: spec.parameters.required ?? [] } };
  });
}

type Args = { id?: string; query?: string; kind?: EntryKind; folderId?: string };
type Entry = { id: string; title: string; projectId: string; folderId: string; folderName: string; keywords?: string[]; content?: string };

function validArguments(def: ToolDefinition, args: ToolCall["arguments"]) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  if (!def.parameters.required.every((key) => Object.hasOwn(args, key))) return false;
  return Object.entries(args).every(([key, value]) => {
    if (!Object.hasOwn(def.parameters.properties, key)) return false;
    const field = def.parameters.properties[key] as Field;
    return typeof value === "string" && value.trim().length >= field.minLength &&
      (!field.enum || field.enum.includes(value));
  });
}

function restoreToolSpecs(specs: ToolSpec[]): ToolSpec[] {
  return specs.map((spec) => {
    const properties = { ...spec.parameters.properties };
    for (const key of ["offset", "limit", "length"]) delete properties[key];
    for (const field of Object.values(properties)) {
      if (field && typeof field === "object" && !Array.isArray(field)) delete field.maxLength;
    }
    const required = (spec.parameters.required ?? []).filter((key) => Object.hasOwn(properties, key));
    return { ...spec, parameters: { ...spec.parameters, properties, required } };
  });
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

function failed(callId: string, message: string): ToolResult {
  return { callId, ok: false, error: { code: "tool_error", message, retryable: false } };
}

// 인자 순서와 검색어의 대소문자·양끝 공백은 결과에 영향을 주지 않는다.
// 전체 폴더(undefined)와 미분류 폴더("")는 구분한다.
function lookupKey(name: string, args: Args) {
  return JSON.stringify([name, args.id, args.folderId, args.kind, args.query?.trim().toLowerCase()]);
}

class ProjectReadTools {
  private store: AgentReadStore;
  private projectId: string;
  private editor: EditorSnapshot | null;
  private scope: "project" | "selection";
  definitions: readonly ToolDefinition[];
  private active: ToolSpec[];

  constructor(store: AgentReadStore, projectId: string, editor?: EditorSnapshot | null, scope: "project" | "selection" = "project") {
    this.store = store;
    this.projectId = projectId;
    this.scope = scope;
    this.editor = editor?.projectId === projectId ? structuredClone(editor) : null;
    this.configure(defaultToolSpecs);
  }

  configure(specs: ToolSpec[]) {
    this.active = specs.filter((item) => item.enabled && (this.scope === "project" || item.id === "get_selection"));
    this.definitions = this.active.map(({ name, description, parameters }) => ({ name, description, parameters }));
  }

  prepare(call: ToolCall): { name: string; key?: string; run: () => ToolResult } {
    const callId = call?.callId;
    if (typeof callId !== "string" || !callId.trim()) return { name: call?.name, run: () => failed("", "도구 호출 ID 누락") };
    const spec = this.active.find((item) => item.name === call.name);
    const def = definitions.find((item) => item.name === spec?.id);
    if (!def) return { name: call.name, run: () => failed(callId, "허용되지 않은 도구") };
    const name = def.name;
    if (!validArguments(spec, call.arguments) || !validArguments(def, call.arguments)) {
      return { name, run: () => failed(callId, "도구 인자 오류") };
    }
    const editor = name === "get_current_editor" ? this.editor : null;
    const key = editor ? lookupKey("get_" + editor.kind, editor.kind === "work" ? {} : { id: editor.id })
      : lookupKey(name, call.arguments);
    return { name, key, run: () => this.executeRead(callId, name, call.arguments) };
  }

  execute(call: ToolCall): ToolResult {
    return this.prepare(call).run();
  }

  private executeRead(callId: string, name: ToolName, args: Args): ToolResult {
    try {
      if (!this.store.hasProject(this.projectId)) return failed(callId, "프로젝트 없음");
      const data = this.read(name, args);
      if (data === undefined) return failed(callId, "문서 없음");
      return { callId, ok: true, data };
    } catch {
      return failed(callId, "작품 자료 조회 실패");
    }
  }

  resolveReferences(references: ProjectReference[]) {
    if (!Array.isArray(references) || references.some((ref) => !ref) || !this.store.hasProject(this.projectId)) {
      throw new AgentIssue("참고 자료 오류");
    }
    const labels: ReferenceLabel[] = [];
    const materials: JsonValue[] = [];
    const sources = new Map<string, string>();
    if (this.scope === "selection" && references.some((item) => item.kind !== "selection")) {
      throw new AgentIssue("선택 영역 외 조회 불가");
    }
    for (const ref of references) {
      if (ref.projectId !== this.projectId) throw new AgentIssue("다른 프로젝트의 참고 자료");
      const { kind, id } = ref;
      if (kind === "asset" && id !== undefined) throw new AgentIssue("개별 에셋 첨부 불가");
      // 선택문은 문서 전체와 다르므로 본문 조회를 대체하지 않는다.
      if (kind !== "selection") {
        const key = kind === "asset" ? lookupKey("list_asset_classifications", {})
          : lookupKey("get_" + kind, kind === "work" ? {} : { id });
        if (sources.has(key)) continue;
        sources.set(key, "참고 자료[" + materials.length + "]");
      }
      if (kind === "selection") {
        if (typeof ref.text !== "string" || !ref.text.length) throw new AgentIssue("선택한 텍스트 없음");
        const source = ref.source;
        const row = source && source !== "work" && kinds.includes(source) && typeof id === "string" ? this.savedEntry(source, id) : null;
        if (source !== "work" && !row) throw new AgentIssue("참고 문서 없음");
        labels.push({ kind, source, id: row?.id, title: row ? row.title : "작품 정보" });
        materials.push({ kind, text: ref.text });
      } else if (kind === "work") {
        const work = this.work();
        labels.push({ kind, title: work.projectName });
        materials.push(work);
      } else if (kind === "asset") {
        labels.push({ kind, title: "에셋 분류 기준" });
        materials.push({ kind: "asset_classifications", items: [...this.assetClassifications()] });
      } else {
        if (!kinds.includes(kind) || typeof id !== "string") throw new AgentIssue("참고 자료 오류");
        const entry = this.entry(kind, id);
        if (!entry) throw new AgentIssue("참고 문서 없음");
        labels.push({ kind, id, title: entry.title });
        materials.push(entry);
      }
    }
    return { labels, materials, sources };
  }

  private read(name: ToolName, args: Args): JsonValue | undefined {
    switch (name) {
      case "get_work": return this.work();
      case "list_prompts": return this.list("prompt", args);
      case "list_lorebooks": return this.list("lorebook", args);
      case "list_situations": return this.list("situation", args);
      case "get_prompt": return this.entry("prompt", args.id);
      case "get_lorebook": return this.entry("lorebook", args.id);
      case "get_situation": return this.entry("situation", args.id);
      case "list_asset_classifications": return { items: [...this.assetClassifications(args.query)] };
      case "search_entries": return { items: [...this.search(args.query, args.kind)] };
      case "get_current_editor":
      case "get_selection": {
        const editor = this.editor;
        if (!editor || (editor.kind !== "work" && !kinds.includes(editor.kind))) return null;
        if (name === "get_current_editor") {
          return editor.kind === "work" ? this.work() : this.entry(editor.kind, editor.id);
        }
        if (editor.kind !== "work" && !this.savedEntry(editor.kind, editor.id)) return null;
        if (!editor.selection) return null;
        const { start, end } = editor.selection;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > editor.content.length) return null;
        return { start, end, text: editor.content.slice(start, end) };
      }
    }
  }

  private work() {
    const draft = this.editor?.kind === "work" ? this.editor : null;
    const work = draft ? { ...draft, introduction: draft.content } : this.store.getWork(this.projectId);
    return { kind: "work", projectName: work.projectName, tags: stringList(work.tags),
      characterPreference: work.characterPreference, ageRating: work.ageRating, introduction: work.introduction };
  }

  private draft(kind: EntryKind, id: string) {
    const editor = this.editor;
    return editor?.kind === kind && editor.id === id ? editor : null;
  }

  private metadata(kind: EntryKind, row: Entry) {
    const draft = this.draft(kind, row.id);
    return { kind, id: row.id, title: draft?.title ?? row.title, folderId: row.folderId, folderName: row.folderName,
      ...(kind === "lorebook" ? { keywords: stringList(draft?.keywords ?? row.keywords) } : {}) };
  }

  private list(kind: EntryKind, args: Args) {
    const rows: Entry[] = kind === "prompt" ? this.store.listPrompts(this.projectId) :
      kind === "situation" ? this.store.listSituations(this.projectId) : this.store.listLorebooks(this.projectId);
    return { items: rows.filter((row) => row.projectId === this.projectId &&
      (args.folderId === undefined || row.folderId === args.folderId)).map((row) => this.metadata(kind, row)) };
  }

  private savedEntry(kind: EntryKind, id: string): Entry | null {
    const row = kind === "prompt" ? this.store.getPrompt(id) :
      kind === "situation" ? this.store.getSituation(id) : this.store.getLorebook(id);
    return row?.projectId === this.projectId ? row : null;
  }

  private entry(kind: EntryKind, id: string) {
    const row = this.savedEntry(kind, id);
    if (!row) return undefined;
    return { ...this.metadata(kind, row), content: this.draft(kind, id)?.content ?? row.content };
  }

  private *search(query: string, filter?: EntryKind) {
    const term = query.trim().toLowerCase();
    for (const kind of filter ? [filter] : kinds) {
      for (const row of this.store.iterateProjectEntries(this.projectId, kind)) {
        const draft = this.draft(kind, row.id);
        const title = draft?.title ?? row.title;
        const keywords = kind === "lorebook" ? stringList(draft?.keywords ?? row.keywords) : [];
        const content = draft?.content ?? row.content;
        const match = content.toLowerCase().indexOf(term);
        if (match < 0 && !title.toLowerCase().includes(term) && !keywords.some((key) => key.toLowerCase().includes(term))) continue;
        const offset = match < 0 ? 0 : content.lastIndexOf("\n", match - 1) + 1;
        const end = content.indexOf("\n", match < 0 ? 0 : match + term.length);
        yield { kind, id: row.id, title, keywords, offset, snippet: content.slice(offset, end < 0 ? undefined : end) };
      }
    }
  }

  private *assetClassifications(query = "") {
    const term = query.trim().toLowerCase();
    for (const { name, values } of this.store.listAssetTags(this.projectId)) {
      const matchAll = name.toLowerCase().includes(term);
      const items = values.filter(({ label, value }) => matchAll ||
        label.toLowerCase().includes(term) || value.toLowerCase().includes(term));
      if (matchAll || items.length) yield { name, values: items.map(({ label, value }) => ({ label, value })) };
    }
  }
}

export type ReadTools = ProjectReadTools;
module.exports = { ProjectReadTools, defaultToolSpecs, validateToolSpecs, restoreToolSpecs };
