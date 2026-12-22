import type { AgentError, AgentEvent, AgentMessage, AgentSession, FinishReason, ProjectReference } from "../../../../electron/agent/contracts.cjs";

type Conversation = {
  session: AgentSession;
  messages: readonly AgentMessage[];
  draft: string;
  submittedText: string;
  submittedReferences: ProjectReference[];
  progress: Extract<AgentEvent, { type: "tool-start" | "tool-end" | "summarizing" | "generating" | "deciding" }> | null;
  requestId: string | null;
  regenerating?: string;
  partialText: string;
  error: AgentError | null;
  finishReason: FinishReason | null;
};

export type AgentWorkspace = {
  projectId: string;
  panelOpen: boolean;
  historyReady: boolean;
  conversation: Conversation | null;
  inactiveDrafts: ReadonlyMap<string, string>;
  referenceDrafts: ReadonlyMap<string, ProjectReference[]>;
};

export type AgentAction =
  | { type: "toggle-panel" }
  | { type: "new-session" }
  | { type: "session-deleted"; sessionId: string }
  | { type: "message-deleted"; sessionId: string; messageId: string }
  | { type: "load-session" | "restore-session"; session: AgentSession; messages: readonly AgentMessage[] }
  | { type: "edit-draft"; text: string }
  | { type: "set-references"; items: ProjectReference[] }
  | { type: "start-request"; sessionId: string; requestId: string; prompt?: string; draftKey?: string; regenerating?: string }
  | { type: "event"; event: AgentEvent };

export function createAgentWorkspace(projectId: string): AgentWorkspace {
  return { projectId, panelOpen: false, historyReady: false, conversation: null, inactiveDrafts: new Map(), referenceDrafts: new Map() };
}

function switchConversation(state: AgentWorkspace, next: Pick<Conversation, "session" | "messages"> | null): AgentWorkspace {
  const inactiveDrafts = new Map(state.inactiveDrafts);
  const current = state.conversation;
  if (current?.draft) inactiveDrafts.set(current.session.id, current.draft);
  const conversation = next && {
    ...next, draft: inactiveDrafts.get(next.session.id) ?? "", submittedText: "",
    submittedReferences: [], progress: null, requestId: null, partialText: "", error: null, finishReason: null
  };
  if (next) inactiveDrafts.delete(next.session.id);
  return { ...state, historyReady: true, conversation, inactiveDrafts };
}

export function reduceAgentWorkspace(state: AgentWorkspace, action: AgentAction): AgentWorkspace {
  const current = state.conversation;
  if (action.type === "toggle-panel") return { ...state, panelOpen: !state.panelOpen };
  if (action.type === "new-session") {
    if (current?.requestId) return state;
    return switchConversation(state, null);
  }
  if (action.type === "session-deleted") {
    const referenceDrafts = new Map(state.referenceDrafts);
    referenceDrafts.delete(action.sessionId);
    if (current?.session.id === action.sessionId) return { ...state, conversation: null, referenceDrafts };
    const inactiveDrafts = new Map(state.inactiveDrafts);
    inactiveDrafts.delete(action.sessionId);
    return { ...state, inactiveDrafts, referenceDrafts };
  }
  if (action.type === "set-references") {
    if (action.items.some((item) => item.projectId !== state.projectId)) return state;
    const referenceDrafts = new Map(state.referenceDrafts);
    const key = current?.session.id ?? "";
    if (action.items.length) referenceDrafts.set(key, action.items);
    else referenceDrafts.delete(key);
    return { ...state, referenceDrafts };
  }
  if (action.type === "load-session" || action.type === "restore-session") {
    if (action.type === "restore-session" && state.historyReady) return state;
    const { session, messages } = action;
    if (session.projectId !== state.projectId || messages.some((message) => message.sessionId !== session.id)) return state;
    if (current?.requestId) return state;
    return switchConversation(state, { session, messages });
  }
  if (!current) return state;
  if (action.type === "message-deleted") {
    if (current.session.id !== action.sessionId || current.requestId) return state;
    return { ...state, conversation: { ...current, messages: current.messages.filter((message) => message.id !== action.messageId),
      finishReason: null, error: null } };
  }
  if (action.type === "edit-draft") return { ...state, conversation: { ...current, draft: action.text } };
  if (action.type === "start-request") {
    if (action.sessionId !== current.session.id || current.requestId || !action.requestId) return state;
    if (action.regenerating) {
      if (!current.messages.some((m) => m.role === "user" && m.requestId === action.regenerating)) return state;
      return { ...state, conversation: { ...current, regenerating: action.regenerating, requestId: action.requestId,
        progress: null, submittedText: "", submittedReferences: [], partialText: "", error: null, finishReason: null } };
    }
    const referenceDrafts = new Map(state.referenceDrafts);
    const key = action.draftKey ?? action.sessionId;
    const submittedReferences = referenceDrafts.get(key) ?? [];
    referenceDrafts.delete(key);
    return {
      ...state, referenceDrafts,
      conversation: { ...current, draft: "", submittedText: action.prompt ?? current.draft, submittedReferences,
        progress: null, requestId: action.requestId, partialText: "", error: null, finishReason: null }
    };
  }

  if (action.type !== "event") return state;
  const { event } = action;
  if (event.projectId !== state.projectId || event.sessionId !== current.session.id ||
      !current.requestId || event.requestId !== current.requestId) return state;
  switch (event.type) {
    case "deciding":
    case "summarizing":
    case "generating":
    case "tool-start":
    case "tool-end":
      return { ...state, conversation: { ...current, partialText: "", progress: event } };
    case "text-delta":
      return { ...state, conversation: { ...current, progress: null, partialText: current.partialText + event.text } };
    case "message": {
      const { message } = event;
      if (message.sessionId !== event.sessionId || message.requestId !== (current.regenerating ?? event.requestId)) return state;
      if (current.messages.some((item) => item.id === message.id)) return state;
      const messages = [...current.messages];
      if (current.regenerating) {
        const index = messages.findLastIndex((item) => item.requestId === current.regenerating);
        if (index < 0 || message.role !== "assistant") return state;
        for (let i = index + 1; i < messages.length; i++) messages[i] = { ...messages[i], position: messages[i].position + 1 };
        messages.splice(index + 1, 0, message);
      } else messages.push(message);
      return {
        ...state,
        conversation: {
          ...current,
          messages,
          partialText: message.role === "assistant" ? "" : current.partialText
        }
      };
    }
    case "finished":
      return { ...state, conversation: { ...current, progress: null, submittedText: "", submittedReferences: [], requestId: null,
        regenerating: undefined, finishReason: event.reason } };
    case "failed": {
      const referenceDrafts = new Map(state.referenceDrafts);
      const restore = !current.regenerating && !current.draft && !referenceDrafts.has(event.sessionId);
      if (restore && current.submittedReferences.length) {
        referenceDrafts.set(event.sessionId, current.submittedReferences);
      }
      return { ...state, referenceDrafts, conversation: { ...current, draft: restore ? current.submittedText : current.draft, progress: null,
        submittedText: "", submittedReferences: [], requestId: null, regenerating: undefined, error: event.error } };
    }
  }
}
