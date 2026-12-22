import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Bot, Check, ChevronDown, Copy, RefreshCw, Square, Trash2 } from "lucide-react";
import type { AgentMessage, AgentRequestScope, AgentSession, EntryKind, ProjectReference } from "../../../../electron/agent/contracts.cjs";
import { DeleteConfirmModal } from "../../components/Shell";
import { AgentAnswer } from "./AgentAnswer";
import { AgentHistoryFind } from "./AgentHistoryFind";
import { sessionUsage } from "./usage";
import { LookupHistory, ReferenceChips, ReferencePicker } from "./AgentReferences";
import { hasDocument, progressLabel } from "./references";
import { agent, historyApi, useProfiles } from "./profiles";
import { useProjectAgent } from "./ProjectAgent";

type Question = Extract<AgentMessage, { role: "user" }>;

function SessionPicker({ projectId, session, disabled, onSelect, onDelete }: {
  projectId: string;
  session?: AgentSession;
  disabled: boolean;
  onSelect: (id?: string) => void;
  onDelete: (item: AgentSession) => void;
}) {
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    historyApi.list(projectId).then((items) => { if (active) setSessions(items); })
      .catch((reason) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [open, projectId]);

  function dismiss() {
    setOpen(false);
    trigger.current?.focus();
  }

  function select(id?: string) {
    dismiss();
    if (id !== session?.id) onSelect(id);
  }

  return <header className="agent-session-picker"
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={(event) => { if (event.key === "Escape") dismiss(); }}>
    <button className="agent-session-trigger" ref={trigger} aria-expanded={open} disabled={disabled}
      onClick={() => { setSessions([]); setError(""); setOpen(!open); }}>
      <span>{session?.title ?? "새 대화"}</span><ChevronDown size={16} />
    </button>
    {open && <div className="agent-session-list" role="group" aria-label="대화 선택">
      <button className="agent-session-select" aria-current={!session} onClick={() => select()}>새 대화</button>
      {error && <p className="error">{error}</p>}
      {sessions.map((item) => <div className="agent-session-row" key={item.id}>
        <button className="agent-session-select" aria-current={session?.id === item.id}
          title={item.title} onClick={() => select(item.id)}><span>{item.title}</span></button>
        <button className="agent-icon" aria-label={item.title + " 대화 삭제"} title="대화 삭제"
          onClick={() => { dismiss(); onDelete(item); }}><Trash2 size={15} /></button>
      </div>)}
    </div>}
  </header>;
}

export function AgentPanel({ onSettings }: { onSettings: () => void }) {
  const { state, dispatch, restoreError, restoring, readEditor, openDocument } = useProjectAgent();
  const { projectId, panelOpen, conversation } = state;
  const { profiles, presets, defaultModel, error: profileError } = useProfiles();
  const choiceKey = "aaa-agent-choice:" + projectId;
  const defaultKey = defaultModel ? defaultModel.profileId + ":" + defaultModel.modelId : "";
  const [selected, setSelected] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<AgentSession | null>(null);
  const [messageTarget, setMessageTarget] = useState<AgentMessage | null>(null);
  const [changingSession, setChangingSession] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [firstDraft, setFirstDraft] = useState("");
  const [picker, setPicker] = useState(false);
  const [width, setWidth] = useState(() => Number(localStorage.getItem("aaa-agent-width")) || 380);
  const pickerRef = useRef<HTMLDivElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const active = useRef<AgentRequestScope | null>(null);
  const selections = useRef(new Map<string, { sessionId: string; items: ProjectReference[] }>());
  const mounted = useRef(false);
  const groups = profiles.map((profile) => ({
    profile, models: profile.models.filter((item) => item.enabled)
  })).filter((group) => group.models.length);
  const choices = groups.flatMap(({ profile, models }) => models.map((model) => ({
    profile, model, key: profile.id + ":" + model.id
  })));
  const choice = choices.find((entry) => entry.key === selected)
    ?? choices.find((entry) => entry.key === defaultKey) ?? choices[0];
  const draft = conversation?.draft ?? firstDraft;
  const busy = pending || !!conversation?.requestId;
  const sessionId = conversation?.session.id;
  const messages = conversation?.messages;
  const questions = useMemo(() => {
    const items = new Map<string, Question>();
    for (const message of messages ?? []) if (message.role === "user") items.set(message.requestId, message);
    return items;
  }, [messages]);
  const cumulative = useMemo(() => sessionUsage(messages ?? []), [messages]);
  const lastAnswer = messages?.findLast((message) => message.role === "assistant" && !!message.callUsage?.length);
  const draftKey = sessionId ?? "";
  const references = state.referenceDrafts.get(draftKey) ?? [];
  const setReferences = (items: ProjectReference[]) => dispatch({ type: "set-references", items });
  const draftDisabled = restoring || changingSession || (pending && !conversation);

  useLayoutEffect(() => {
    setSelected(defaultKey || localStorage.getItem(choiceKey) || "");
  }, [choiceKey, defaultKey]);

  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--agent-width", width + "px");
    return () => { document.documentElement.style.removeProperty("--agent-width"); };
  }, [width]);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = agent.onEvent((event) => dispatch({ type: "event", event }));
    return () => {
      mounted.current = false;
      unsubscribe();
      if (active.current) void agent.cancel(active.current);
    };
  }, [dispatch]);

  useEffect(() => {
    if (!panelOpen) setPicker(false);
  }, [panelOpen]);

  useEffect(() => {
    if (!picker) return;
    const outside = (event: PointerEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) setPicker(false);
    };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [picker]);

  useEffect(() => {
    if (panelOpen && follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [panelOpen, conversation?.messages, conversation?.partialText]);

  async function changeSession(id?: string) {
    if (busy || restoring || changingSession) return;
    setChangingSession(true); setError("");
    try {
      const saved = id ? await historyApi.open(projectId, id) : null;
      follow.current = true;
      if (!saved && defaultKey) setSelected(defaultKey);
      dispatch(saved ? { type: "load-session", ...saved } : { type: "new-session" });
    } catch (reason) { setError(reason.message); }
    finally { setChangingSession(false); }
  }

  async function deleteSession() {
    if (!deleteTarget || changingSession || busy) return;
    setChangingSession(true); setError("");
    try {
      await historyApi.delete(projectId, deleteTarget.id);
      for (const [key, value] of selections.current) {
        if (value.sessionId === deleteTarget.id) selections.current.delete(key);
      }
      dispatch({ type: "session-deleted", sessionId: deleteTarget.id });
      if (deleteTarget.id === sessionId) {
        follow.current = true;
        const saved = await historyApi.restore(projectId);
        if (saved) dispatch({ type: "load-session", ...saved });
        else if (defaultKey) setSelected(defaultKey);
      }
    } catch (reason) { setError(reason.message); }
    finally { setChangingSession(false); setDeleteTarget(null); }
  }

  async function deleteMessage() {
    if (!messageTarget || changingSession || busy || messageTarget.sessionId !== sessionId) return;
    setChangingSession(true); setError("");
    try {
      await historyApi.deleteMessage(projectId, sessionId, messageTarget.id);
      if (messageTarget.role === "user") selections.current.delete(messageTarget.requestId);
      dispatch({ type: "message-deleted", sessionId, messageId: messageTarget.id });
    } catch (reason) { setError(reason.message); }
    finally { setChangingSession(false); setMessageTarget(null); }
  }

  async function visit(kind: EntryKind | "work", id?: string) {
    setError("");
    try {
      if (kind !== "work" && !(await hasDocument(projectId, kind, id))) {
        setError("문서 없음");
        return;
      }
      if (mounted.current) openDocument(kind, id);
    } catch { setError("문서 조회 실패"); }
  }

  async function submit(question?: Question) {
    const prompt = question?.content ?? draft;
    if (!choice || busy || restoring || changingSession || deleteTarget || messageTarget || !prompt.trim() || active.current) return;
    if (question && question.sessionId !== sessionId) return;
    const { profile, model } = choice;
    setError(""); setPending(true); setPicker(false);
    try {
      const editor = readEditor();
      const session = conversation?.session ?? await historyApi.create(projectId, Array.from(draft.trim()).slice(0, 32).join("").replace(/\s+/g, " "));
      if (!mounted.current) return;
      if (!conversation) {
        dispatch({ type: "load-session", session, messages: [] });
        setFirstDraft("");
      }
      const scope = { projectId, sessionId: session.id, requestId: crypto.randomUUID() };
      active.current = scope;
      follow.current = !question || messages.at(-1)?.requestId === question.requestId;
      // 선택문은 DB에 원문을 보관하지 않는다. 재생성 시 처음 첨부한 선택문만 다시 사용한다.
      const selectedText = references.filter((item) => item.kind === "selection");
      const attached = question ? selections.current.get(question.requestId)?.items ?? selectedText : references;
      if (!question && selectedText.length) selections.current.set(scope.requestId, { sessionId: session.id, items: selectedText });
      dispatch({ type: "start-request", sessionId: session.id, requestId: scope.requestId, prompt, draftKey, regenerating: question?.requestId });
      await agent.send({ ...scope, prompt, regenerateId: question?.id, profileId: profile.id, revision: profile.revision,
        modelId: model.id, editor, references: attached });
    } catch (reason) {
      if (active.current) dispatch({ type: "event", event: { ...active.current, type: "failed", error: { code: "unknown", message: reason.message, retryable: true } } });
      else setError(reason.message);
    } finally {
      active.current = null;
      setPending(false);
    }
  }

  const toggle = () => dispatch({ type: "toggle-panel" });
  const notice = error || restoreError || profileError || conversation?.error?.message;
  const progress = conversation?.partialText
    ? <article className="agent-assistant"><AgentAnswer content={conversation.partialText} /></article>
    : busy && <small role="status">{progressLabel(conversation?.progress)}</small>;
  return <>
    <button className="agent-toggle" aria-expanded={panelOpen} aria-label="AI 작성 보조 패널 Beta"
      title={panelOpen ? "AI 작성 보조 닫기" : "AI 작성 보조 열기"} onClick={toggle}>
      <Bot size={18} aria-hidden="true" />
      <span className="agent-beta">Beta</span>
    </button>
    {panelOpen && <aside className="agent-panel" aria-label="작품 작성 보조" onKeyDown={(event) => {
      if (event.key === "Escape") setPicker(false);
      if (!/^F\d+$/.test(event.key)) event.stopPropagation();
    }}>
      <div className="agent-resize" role="separator" aria-label="패널 너비" aria-orientation="vertical"
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          setWidth(innerWidth - event.clientX);
        }}
        onLostPointerCapture={(event) => {
          const actualWidth = event.currentTarget.parentElement.offsetWidth;
          setWidth(actualWidth);
          localStorage.setItem("aaa-agent-width", String(actualWidth));
        }} />
      <div className="agent-sessions">
        <SessionPicker projectId={projectId} session={conversation?.session} disabled={busy || restoring || changingSession || !!deleteTarget}
          onSelect={changeSession} onDelete={setDeleteTarget} />
        <AgentHistoryFind key={draftKey} feed={feed} messages={messages} />
      </div>
      <div className="agent-feed" ref={feed} onScroll={(event) => {
        const el = event.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
      }}>
        {restoring && <div className="agent-empty" role="status">대화 불러오는 중…</div>}
        {messages?.map((message, index) => {
          if (message.role === "tool") return null;
          const question = questions.get(message.requestId);
          const lastInGroup = messages[index + 1]?.requestId !== message.requestId;
          return <Fragment key={message.id}>
            <article className={"agent-" + message.role} data-message-id={message.id}>
              <header>{message.role === "assistant" && <small>{(message.model.profileName || message.model.providerId) + " · " + message.model.modelId}</small>}
                <span className="agent-message-actions">
                  {question && lastInGroup && <button className="agent-icon" disabled={busy || changingSession || !choice}
                    title="답변 재생성" aria-label="답변 재생성" onClick={() => submit(question)}><RefreshCw size={13} /></button>}
                  {message.content && <button className="agent-icon" title="복사" aria-label="메시지 복사" onClick={() => navigator.clipboard.writeText(message.content).catch((reason) => setError(reason instanceof DOMException ? "메시지 복사 실패 (" + reason.name + ")" : "메시지 복사 실패"))}><Copy size={13} /></button>}
                  <button className="agent-icon" disabled={busy || changingSession}
                    title={message.role === "user" ? "질문 삭제" : "답변 삭제"} aria-label={message.role === "user" ? "질문 삭제" : "답변 삭제"}
                    onClick={() => setMessageTarget(message)}><Trash2 size={13} /></button>
                </span>
              </header>
              {message.role === "assistant" ? <LookupHistory items={message.lookups} open={visit} /> :
                <ReferenceChips items={message.references} open={visit} />}
              {message.role === "assistant" ? <AgentAnswer content={message.content} message={message}
                cumulative={message === lastAnswer ? cumulative : undefined} /> : <div className="agent-question-text">{message.content}</div>}
            </article>
            {lastInGroup && conversation.regenerating === message.requestId && progress}
          </Fragment>;
        })}
        {!conversation?.regenerating && progress}
        {conversation?.finishReason === "output_limit" && <small>최대 출력 토큰 도달</small>}
        {!restoring && !profileError && presets.length > 0 && !profiles.length &&
          <div className={conversation?.messages.length ? "agent-setup" : "agent-empty agent-setup"}>
            <strong>연결 프로필이 필요합니다</strong>
            <button className="outline-button" onClick={onSettings}>연결 프로필 설정</button>
          </div>}
      </div>
      {notice && <div className="agent-notice" role="alert">{notice}</div>}
      <div className="agent-compose">
        <ReferenceChips items={references} remove={(index) => setReferences(references.filter((_, i) => i !== index))} />
        <textarea aria-label="작성 요청" value={draft} disabled={draftDisabled}
          onChange={(event) => conversation ? dispatch({ type: "edit-draft", text: event.target.value }) : setFirstDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault(); void submit();
            }
          }} />
        <footer>
          <ReferencePicker key={draftKey} projectId={projectId} items={references}
            readEditor={readEditor} onChange={setReferences} disabled={draftDisabled} />
          <div className="agent-picker" ref={pickerRef}>
            <button aria-expanded={picker} disabled={busy || !choice} title={choice ? choice.profile.baseUrl + " · " + choice.model.id : undefined} onClick={() => setPicker(!picker)}>
              <span>{choice ? choice.profile.name + " · " + choice.model.id : "모델 선택"}</span><ChevronDown size={15} />
            </button>
            {picker && choice && <div className="agent-choices">
              {groups.map(({ profile, models }) => (
                <section key={profile.id}><small>{profile.name} · {profile.providerId}</small>
                  {models.map((item) => <button key={item.id} onClick={() => {
                    const value = profile.id + ":" + item.id;
                    setSelected(value); localStorage.setItem(choiceKey, value); setPicker(false);
                  }}>{item.id}{choice?.profile.id === profile.id && choice.model.id === item.id && <Check size={14} />}</button>)}
                </section>
              ))}
            </div>}
          </div>
          {busy ? <button type="button" className="agent-send" aria-label="생성 중단" title="생성 중단"
            onClick={() => active.current && agent.cancel(active.current)}><Square size={12} fill="currentColor" /></button> :
            <button className="agent-send" disabled={!choice || !draft.trim() || restoring || changingSession} aria-label="전송" onClick={() => submit()}><ArrowUp size={18} /></button>}
        </footer>
      </div>
    </aside>}
    {deleteTarget && <DeleteConfirmModal title="대화 삭제" target={deleteTarget.title} busy={changingSession}
      onClose={() => setDeleteTarget(null)} onConfirm={deleteSession} />}
    {messageTarget && <DeleteConfirmModal title={messageTarget.role === "user" ? "질문 삭제" : "답변 삭제"}
      target={messageTarget.role === "tool" ? "" : messageTarget.content.trim().slice(0, 60) || "생성 중단"}
      busy={changingSession} onClose={() => setMessageTarget(null)} onConfirm={deleteMessage} />}
  </>;
}
