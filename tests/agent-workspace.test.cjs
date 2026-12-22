const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentWorkspace, reduceAgentWorkspace } = require("../src/renderer/features/agent/workspace.ts");
const { ordinaryInput, sessionUsage } = require("../src/renderer/features/agent/usage.ts");

test("대화 누적은 옛 기록까지 합산하고 재사용률은 캐시 정보가 있는 호출만 계산한다", () => {
  const usage = { inputTokens: 100, outputTokens: 12 };
  assert.equal(ordinaryInput(usage), undefined);
  assert.equal(ordinaryInput({ ...usage, cachedInputTokens: 60, cacheWriteTokens: 15 }), 25);
  assert.equal(ordinaryInput({ ...usage, cachedInputTokens: 120 }), undefined);
  const total = sessionUsage([
    { role: "assistant", usage },
    { role: "assistant", usage, callUsage: [
      { inputTokens: 20, outputTokens: 4, cachedInputTokens: 0 },
      { inputTokens: 80, outputTokens: 8, cachedInputTokens: 60, reasoningTokens: 3 }
    ] }
  ]);
  assert.deepEqual(total, { inputTokens: 200, outputTokens: 24, reasoningTokens: 3, cachedInputTokens: 60, measured: 100 });
});
const { categorySelection, editorReference, hasDocument, lookupDetail, progressLabel, referenceList, sameReference } = require("../src/renderer/features/agent/references.ts");

const timestamp = "2026-12-20T00:00:00Z";
const session = { id: "s1", projectId: "p1", title: "세계관", createdAt: timestamp, updatedAt: timestamp };
const scope = { projectId: session.projectId, sessionId: session.id, requestId: "r1" };
const start = { type: "start-request", sessionId: session.id, requestId: scope.requestId };
const toggle = { type: "toggle-panel" };

function workspace(messages = []) {
  return reduceAgentWorkspace(createAgentWorkspace(session.projectId), { type: "load-session", session, messages });
}

function receive(state, event) {
  return reduceAgentWorkspace(state, { type: "event", event: { ...scope, ...event } });
}

test("참고 목록과 문서 이동은 현재 작품에 있는 대상만 허용한다", async (t) => {
  const rows = [
    { id: "a", projectId: "p1", folderName: "설정", title: "항구", content: "본문" },
    { id: "b", projectId: "p2", title: "다른 작품" }
  ];
  const api = { list: async () => rows, get: async (id) => rows.find((row) => row.id === id) };
  global.window = { aaa: { prompts: api, situations: api, lorebooks: api } };
  t.after(() => { delete global.window; });
  for (const kind of ["prompt", "situation", "lorebook"]) {
    assert.deepEqual(await referenceList("p1", kind), [{ projectId: "p1", kind, id: "a", title: "설정 / 항구" }]);
    assert.equal(await hasDocument("p1", kind, "a"), true);
    assert.equal(await hasDocument("p1", kind, "b"), false);
    assert.equal(await hasDocument("p1", kind, "removed"), false);
  }
});

test("문서 종류별 전체 선택과 해제는 중복 없이 다른 종류와 선택문을 유지한다", () => {
  assert.equal(categorySelection([], []), null);
  for (const kind of ["prompt", "situation", "lorebook"]) {
    const rows = ["a", "b", "c"].map((id) => ({ projectId: "p1", kind, id, title: "같은 제목" }));
    const others = [
      { projectId: "p1", kind: kind === "prompt" ? "situation" : "prompt", id: "a" },
      { projectId: "p1", kind: "selection", source: kind, id: "a", text: "선택문" }
    ];
    const empty = categorySelection(others, rows);
    assert.equal(empty.partial, false);
    const selected = empty.toggleAll();
    assert.deepEqual(selected, [...others, ...rows]);
    const partial = categorySelection(selected.filter((item) => item !== rows[1]), rows);
    assert.equal(partial.partial, true);
    assert.equal(partial.selected.has("b"), false);
    const restored = partial.toggleAll();
    assert.deepEqual(restored, [...others, rows[0], rows[2], rows[1]]);
    const full = categorySelection(restored, rows);
    assert.equal(full.all, true);
    assert.deepEqual(full.toggleAll(), others);
  }
});

test("문서는 ID로 참조하고 선택문은 추가한 시점의 문자열을 유지한다", () => {
  const editor = { projectId: "p1", kind: "prompt", id: "a", title: "원본", content: "앞🌙뒤", selection: { start: 1, end: 3 } };
  const selected = editorReference(editor, true);
  const document = editorReference(editor, false);
  editor.content = "새 원문";
  assert.equal(selected.text, "🌙");
  assert.equal(document.text, undefined);
  assert.equal(sameReference(selected, document), false);
  assert.equal(sameReference(document, { ...document, title: "수정" }), true);
  assert.equal(editorReference({ ...editor, selection: null }, true), null);
  assert.equal(editorReference(null, false), null);
});

test("새 대화와 기존 대화의 참고 자료를 분리하고 전송 실패 시 원래 대화에 복구한다", () => {
  const work = { projectId: "p1", kind: "work", title: "작품" };
  const prompt = { projectId: "p1", kind: "prompt", id: "a", title: "주인공" };
  let state = reduceAgentWorkspace(workspace(), { type: "set-references", items: [work] });
  state = reduceAgentWorkspace(state, { type: "new-session" });
  state = reduceAgentWorkspace(state, { type: "set-references", items: [prompt] });
  assert.equal(reduceAgentWorkspace(state, { type: "set-references", items: [{ ...work, projectId: "p2" }] }), state);
  assert.deepEqual(state.referenceDrafts.get("s1"), [work]);
  assert.deepEqual(state.referenceDrafts.get(""), [prompt]);
  state = reduceAgentWorkspace(state, { type: "session-deleted", sessionId: "s1" });
  assert.equal(state.referenceDrafts.has("s1"), false);
  state = reduceAgentWorkspace(state, { type: "load-session", session, messages: [] });
  const sent = reduceAgentWorkspace(state, { ...start, prompt: "확인", draftKey: "" });
  assert.equal(sent.referenceDrafts.size, 0);
  const failed = { type: "failed", error: { message: "실패" } };
  const restored = receive(sent, failed);
  assert.deepEqual(restored.referenceDrafts.get("s1"), [prompt]);
  assert.equal(restored.conversation.draft, "확인");
  const next = receive(reduceAgentWorkspace(sent, { type: "set-references", items: [work] }), failed);
  assert.deepEqual(next.referenceDrafts.get("s1"), [work]);
  assert.equal(next.conversation.draft, "");
  assert.equal(receive(sent, { type: "finished", reason: "complete" }).referenceDrafts.size, 0);
});

test("실패한 질문을 입력창에 복원하되 다음 질문이 있으면 보존한다", () => {
  const sent = reduceAgentWorkspace(workspace(), { ...start, prompt: "원래 질문" });
  const failed = { type: "failed", error: { code: "network", message: "연결 실패", retryable: true } };
  assert.equal(receive(sent, failed).conversation.draft, "원래 질문");
  const typing = reduceAgentWorkspace(sent, { type: "edit-draft", text: "새 질문" });
  assert.equal(receive(typing, failed).conversation.draft, "새 질문");
});

test("복원이 늦어져도 먼저 선택한 대화와 작성 중인 질문을 덮어쓰지 않는다", () => {
  const restore = { type: "restore-session", session, messages: [] };
  let state = reduceAgentWorkspace(createAgentWorkspace(session.projectId), restore);
  assert.equal(state.conversation.session.id, session.id);
  state = reduceAgentWorkspace(state, { type: "load-session", session: { ...session, id: "s2" }, messages: [] });
  state = reduceAgentWorkspace(state, { type: "edit-draft", text: "작성 중" });
  assert.equal(reduceAgentWorkspace(state, restore), state);
});

test("새 대화는 빈 상태를 유지하며 패널을 다시 열어도 이전 대화가 복원되지 않는다", () => {
  const empty = reduceAgentWorkspace(workspace(), { type: "new-session" });
  assert.equal(empty.conversation, null);
  assert.equal(empty.historyReady, true);
  const reopened = reduceAgentWorkspace(reduceAgentWorkspace(empty, toggle), toggle);
  const saved = { session, messages: [] };
  assert.equal(reduceAgentWorkspace(reopened, { type: "restore-session", ...saved }), reopened);
  assert.equal(reduceAgentWorkspace(reopened, { type: "load-session", ...saved }).conversation.session.id, session.id);
});

test("대화방을 오가면 각 초안이 복원되고 보낸 초안은 다시 나타나지 않는다", () => {
  const first = { type: "load-session", session, messages: [] };
  const second = { ...first, session: { ...session, id: "s2" } };
  let state = reduceAgentWorkspace(workspace(), { type: "edit-draft", text: " 첫 질문\n" });
  state = reduceAgentWorkspace(state, second);
  assert.equal(state.conversation.draft, "");
  state = reduceAgentWorkspace(state, { type: "edit-draft", text: "두 번째" });
  state = reduceAgentWorkspace(state, { type: "new-session" });
  state = reduceAgentWorkspace(state, first);
  assert.equal(state.conversation.draft, " 첫 질문\n");
  state = receive(reduceAgentWorkspace(state, start), { type: "finished", reason: "complete" });
  state = reduceAgentWorkspace(state, second);
  assert.equal(state.conversation.draft, "두 번째");
  assert.equal(reduceAgentWorkspace(state, first).conversation.draft, "");
});

test("열려 있거나 닫힌 대화방을 삭제하면 해당 초안도 지운다", () => {
  let state = reduceAgentWorkspace(workspace(), { type: "edit-draft", text: "첫 질문" });
  state = reduceAgentWorkspace(state, { type: "load-session", session: { ...session, id: "s2" }, messages: [] });
  state = reduceAgentWorkspace(state, { type: "edit-draft", text: "두 번째" });
  state = reduceAgentWorkspace(state, { type: "session-deleted", sessionId: "s1" });
  assert.equal(state.inactiveDrafts.size, 0);
  assert.equal(state.conversation.draft, "두 번째");
  state = reduceAgentWorkspace(state, { type: "session-deleted", sessionId: "s2" });
  assert.equal(state.conversation, null);
  assert.equal(state.inactiveDrafts.size, 0);
});

test("응답 생성 중에는 새 대화로 전환하지 않는다", () => {
  const current = reduceAgentWorkspace(workspace(), start);
  assert.equal(reduceAgentWorkspace(current, { type: "new-session" }), current);
});

test("패널을 접어도 초안과 진행 중인 응답을 유지한다", () => {
  let state = reduceAgentWorkspace(workspace(), toggle);
  state = reduceAgentWorkspace(state, start);
  state = receive(state, { type: "text-delta", text: "첫 " });
  state = reduceAgentWorkspace(state, { type: "edit-draft", text: "다음 질문" });
  const before = state.conversation;
  state = reduceAgentWorkspace(state, toggle);
  assert.equal(state.panelOpen, false);
  assert.equal(state.conversation, before);
  state = receive(state, { type: "text-delta", text: "답변" });
  state = reduceAgentWorkspace(state, toggle);
  assert.equal(state.conversation.partialText, "첫 답변");
  assert.equal(state.conversation.draft, "다음 질문");
});

test("조회 직전의 임시 문구를 최종 답변과 합치지 않는다", () => {
  let state = reduceAgentWorkspace(workspace(), start);
  state = receive(state, { type: "summarizing" });
  assert.equal(progressLabel(state.conversation.progress), "이전 대화 요약 중…");
  state = receive(state, { type: "generating" });
  assert.equal(progressLabel(state.conversation.progress), "답변 생성 중…");
  state = receive(state, { type: "text-delta", text: "설정 확인 중" });
  state = receive(state, { type: "tool-start", callId: "c", name: "get_work" });
  assert.equal(progressLabel(state.conversation.progress), "작품 정보 조회 중…");
  assert.equal(lookupDetail({ ok: true, query: "항구", count: 0 }), "항구 · 0건");
  assert.equal(lookupDetail({ ok: false, error: "문서 없음" }), "문서 없음");
  state = receive(state, { type: "tool-end", lookup: { callId: "c", name: "get_work", ok: true } });
  assert.equal(progressLabel(state.conversation.progress), "작품 정보 조회 완료 · 답변 생성 중…");
  state = receive(state, { type: "text-delta", text: "최종 답변" });
  assert.equal(state.conversation.partialText, "최종 답변");
  assert.equal(state.conversation.progress, null);
  assert.equal(state.conversation.requestId, scope.requestId);
});

test("같은 세션의 다른 모델 답변과 도구 호출 결과를 순서대로 유지한다", () => {
  const base = { sessionId: session.id, createdAt: timestamp, role: "assistant" };
  const previous = { ...base, id: "m0", position: 0, requestId: "r0", model: { providerId: "openai", modelId: "gpt" }, content: "이전 대화" };
  const model = { providerId: "anthropic", modelId: "claude" };
  const call = { callId: "c1", name: "list_asset_classifications", arguments: {} };
  const messages = [
    { role: "user", content: "에셋 분류 기준 확인" },
    { role: "assistant", model, content: "", toolCalls: [call] },
    { role: "tool", result: { callId: call.callId, ok: true, data: [] } },
    { role: "assistant", model, content: "설정된 에셋 분류 기준이 없습니다." }
  ].map((item, i) => ({ ...base, ...item, position: i + 1, id: "m" + (i + 1), requestId: scope.requestId }));
  let state = reduceAgentWorkspace(workspace([previous]), start);
  for (const message of messages) {
    if (message.role === "assistant" && message.content) state = receive(state, { type: "text-delta", text: message.content });
    state = receive(state, { type: "message", message });
    assert.equal(receive(state, { type: "message", message }), state);
  }
  state = receive(state, { type: "finished", reason: "complete" });
  assert.deepEqual(state.conversation.messages, [previous, ...messages]);
  assert.equal(state.conversation.partialText, "");
  assert.equal(state.conversation.requestId, null);
});

test("재생성 시 새 답변은 원래 질문 아래에 넣고 입력 초안과 첨부를 유지한다", () => {
  const messages = ["이전 질문", "기존 답변", "다음 질문"].map((content, position) => ({
    id: "m" + position, sessionId: session.id, requestId: position === 2 ? "later" : "original",
    role: position === 1 ? "assistant" : "user", content, position
  }));
  const items = [{ projectId: session.projectId, kind: "work" }];
  let state = reduceAgentWorkspace(workspace(messages), { type: "edit-draft", text: "초안" });
  state = reduceAgentWorkspace(state, { type: "set-references", items });
  state = reduceAgentWorkspace(state, { ...start, regenerating: "original" });
  state = receive(state, { type: "text-delta", text: "새 답변" });
  state = receive(state, { type: "message", message: { ...messages[1], id: "regen", position: 2, content: "새 답변" } });
  state = receive(state, { type: "finished", reason: "complete" });
  assert.deepEqual(state.conversation.messages.map((m) => m.content), ["이전 질문", "기존 답변", "새 답변", "다음 질문"]);
  assert.equal(state.conversation.partialText, "");
  state = reduceAgentWorkspace(state, { type: "message-deleted", sessionId: session.id, messageId: "m1" });
  assert.deepEqual(state.conversation.messages.map((m) => m.content), ["이전 질문", "새 답변", "다음 질문"]);
  assert.equal(state.conversation.draft, "초안");
  assert.deepEqual(state.referenceDrafts.get(session.id), items);
});

test("다른 프로젝트나 세션의 기록, 취소한 요청의 늦은 응답은 무시한다", () => {
  const empty = createAgentWorkspace("p2");
  assert.equal(reduceAgentWorkspace(empty, { type: "load-session", session, messages: [] }), empty);
  let state = reduceAgentWorkspace(workspace(), start);
  const delta = { type: "text-delta", text: "다른 대화" };
  for (const key of ["projectId", "sessionId", "requestId"]) {
    assert.equal(receive(state, { ...delta, [key]: "other" }), state);
  }
  state = receive(state, { type: "finished", reason: "cancelled" });
  assert.equal(receive(state, delta), state);
  state = reduceAgentWorkspace(state, { ...start, requestId: "r2" });
  assert.equal(receive(state, delta), state);
  const error = { code: "network", message: "연결 실패", retryable: true };
  state = receive(state, { type: "failed", requestId: "r2", error });
  assert.equal(state.conversation.error, error);
  assert.equal(state.conversation.requestId, null);
});
