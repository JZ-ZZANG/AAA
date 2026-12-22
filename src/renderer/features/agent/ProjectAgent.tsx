import { createContext, useContext, useEffect, useLayoutEffect, useReducer, useRef, useState, type Dispatch, type ReactNode, type RefObject } from "react";
import type { AgentHistoryApi, EditorSnapshot, EntryKind } from "../../../../electron/agent/contracts.cjs";
import { createAgentWorkspace, reduceAgentWorkspace, type AgentAction, type AgentWorkspace } from "./workspace";

type ReadEditor = () => EditorSnapshot | null;
const EditorContext = createContext<RefObject<ReadEditor | null> | null>(null);
type Destination = { kind: EntryKind; id: string; consume: () => void };
const DestinationContext = createContext<Destination | null>(null);

export function useAgentDestination(kind: EntryKind, ready: boolean, select: (id: string) => void) {
  const target = useContext(DestinationContext);
  useEffect(() => {
    if (ready && target?.kind === kind) {
      target.consume();
      select(target.id);
    }
  }, [target, ready, kind, select]);
}

export function useAgentEditor(read: ReadEditor) {
  const editor = useContext(EditorContext);
  useLayoutEffect(() => {
    if (!editor) return;
    editor.current = read;
    return () => { if (editor.current === read) editor.current = null; };
  }, [editor, read]);
}

const ProjectAgentContext = createContext<{
  state: AgentWorkspace;
  dispatch: Dispatch<AgentAction>;
  restoreError: string;
  restoring: boolean;
  readEditor: ReadEditor;
  openDocument: (kind: EntryKind | "work", id?: string) => void;
} | null>(null);

export function ProjectAgentProvider({ projectId, setTab, children }: {
  projectId: string; setTab: (tab: string) => void; children: ReactNode;
}) {
  const [state, dispatch] = useReducer(reduceAgentWorkspace, projectId, createAgentWorkspace);
  const [restoreError, setRestoreError] = useState("");
  const [restoring, setRestoring] = useState(true);
  const editor = useRef<ReadEditor | null>(null);
  const [destination, setDestination] = useState<Destination | null>(null);
  function openDocument(kind: EntryKind | "work", id?: string) {
    setDestination(kind !== "work" && id ? { kind, id, consume: () => setDestination(null) } : null);
    setTab(kind === "prompt" ? "prompts" : kind);
  }
  const needsHistory = state.panelOpen && !state.historyReady;

  useEffect(() => {
    if (!needsHistory) return;
    let active = true;
    const history: AgentHistoryApi = window.aaa.agentHistory;
    setRestoring(true);
    setRestoreError("");
    history.restore(projectId).then((saved) => {
      if (active) dispatch(saved ? { type: "restore-session", ...saved } : { type: "new-session" });
    }).catch((error) => {
      if (active) setRestoreError(error.message);
    }).finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, [projectId, needsHistory]);

  return <ProjectAgentContext.Provider value={{ state, dispatch, openDocument, readEditor: () => editor.current?.() ?? null,
    restoreError: state.historyReady ? "" : restoreError, restoring: needsHistory && restoring }}>
    <EditorContext.Provider value={editor}>
      <DestinationContext.Provider value={destination}>{children}</DestinationContext.Provider>
    </EditorContext.Provider>
  </ProjectAgentContext.Provider>;
}

export function useProjectAgent() {
  const agent = useContext(ProjectAgentContext);
  if (!agent) throw new Error("작성 보조 프로젝트 미선택");
  return agent;
}
