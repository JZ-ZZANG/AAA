import type { AgentEvent, EditorSnapshot, EntryKind, ProjectReference, ReferenceLabel, ToolName, ToolTrace } from "../../../../electron/agent/contracts.cjs";

export const labels = {
  work: "작품 정보", prompt: "프롬프트", lorebook: "로어북", situation: "시작 상황", asset: "에셋 분류 기준", selection: "선택한 텍스트"
};

const toolLabels: Record<ToolName, string> = {
  get_work: labels.work, get_prompt: labels.prompt, get_lorebook: labels.lorebook, get_situation: labels.situation,
  list_prompts: "프롬프트 목록", list_lorebooks: "로어북 목록", list_situations: "시작 상황 목록",
  list_asset_classifications: labels.asset, search_entries: "작품 검색", get_current_editor: "현재 편집 문서", get_selection: "선택한 텍스트"
};

export function toolLabel(name: string) {
  if (name === "list_assets") return "에셋";
  return Object.hasOwn(toolLabels, name) ? toolLabels[name as ToolName] : "자료";
}

export function progressLabel(event?: AgentEvent | null) {
  if (event?.type === "deciding") return "작품 조회 판단 중…";
  if (event?.type === "summarizing") return "이전 대화 요약 중…";
  if (event?.type !== "tool-start" && event?.type !== "tool-end") return "답변 생성 중…";
  const name = event.type === "tool-start" ? event.name : event.lookup.name;
  const action = name === "search_entries" ? "작품 검색" : toolLabel(name) + " 조회";
  if (event.type === "tool-start") return action + " 중…";
  return action + (event.lookup.ok ? " 완료" : " 실패") + " · 답변 생성 중…";
}

export function lookupDetail(item: ToolTrace) {
  if (!item.ok) return item.error || "조회 실패";
  const count = item.count == null ? "" : item.count + "건";
  return [item.query || item.title, count].filter(Boolean).join(" · ");
}

export function editorReference(editor: EditorSnapshot | null, selection: boolean): ProjectReference | null {
  if (!editor) return null;
  const { kind, projectId, content } = editor;
  const title = (kind === "work" ? editor.projectName : editor.title) || labels[kind];
  const id = kind === "work" ? undefined : editor.id;
  if (!selection) return { projectId, kind, id, title };
  const range = editor.selection;
  if (!range || range.start < 0 || range.start >= range.end || range.end > content.length) return null;
  return { projectId, kind: "selection", source: kind, id, title, text: content.slice(range.start, range.end) };
}

export function sameReference(left: ProjectReference, right: ProjectReference) {
  return left.projectId === right.projectId && left.kind === right.kind && left.id === right.id &&
    left.source === right.source && left.text === right.text;
}

export function categorySelection(items: ProjectReference[], rows: ProjectReference[]) {
  if (!rows.length) return null;
  const { projectId, kind } = rows[0];
  const inCategory = (item: ProjectReference) => item.projectId === projectId && item.kind === kind;
  const selected = new Set(items.filter(inCategory).map((item) => item.id));
  const missing = rows.filter((row) => !selected.has(row.id));
  const all = missing.length === 0;
  return {
    selected, all, partial: !all && missing.length < rows.length,
    toggleAll: () => all ? items.filter((item) => !inCategory(item)) : [...items, ...missing]
  };
}

export function referenceTitle(ref: ReferenceLabel) {
  if (ref.kind === "selection") return labels.selection + " · " + ref.title;
  return ref.kind === "work" ? labels.work : ref.title || labels[ref.kind];
}

function entryApi(kind: EntryKind) {
  return { prompt: window.aaa.prompts, situation: window.aaa.situations, lorebook: window.aaa.lorebooks }[kind];
}

export async function hasDocument(projectId: string, kind: EntryKind, id?: string) {
  if (!id) return false;
  const row = await entryApi(kind).get(id);
  return row?.projectId === projectId && row.id === id;
}

export async function referenceList(projectId: string, kind: EntryKind): Promise<ProjectReference[]> {
  const rows = await entryApi(kind).list(projectId);
  return rows.filter((row) => row.projectId === projectId).map((row) => ({
    projectId, kind, id: row.id,
    title: [row.folderName, row.title || labels[kind]].filter(Boolean).join(" / ")
  }));
}
