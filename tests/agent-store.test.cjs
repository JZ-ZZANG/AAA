const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { AgentStore } = require("../electron/agent/store.cts");

function fixture(t, persistent = false) {
  const folder = persistent ? fs.mkdtempSync(path.join(__dirname, "agent-test-")) : null;
  const filename = (name) => folder ? path.join(folder, name) : ":memory:";
  const db = new DatabaseSync(filename("aaa.sqlite"));
  t.after(() => {
    if (db.isOpen) db.close();
    if (folder) {
      fs.unlinkSync(filename("agent.sqlite"));
      fs.unlinkSync(filename("aaa.sqlite"));
      fs.rmdirSync(folder);
    }
  });
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    INSERT INTO projects VALUES ('a'), ('b');`);
  const history = new AgentStore(db, filename("agent.sqlite"));
  return { db, history, filename };
}

function scope(session, requestId = "r1") {
  return { projectId: session.projectId, sessionId: session.id, requestId };
}

test("설정과 요약을 다시 열고 프로젝트와 세션별로 분리해 삭제한다", (t) => {
  const { db, history, filename } = fixture(t, true);
  const first = history.create("a");
  const second = history.create("a");
  const other = history.create("b");
  const settings = history.savePreferences({ ...history.preferences().current, recentTurns: 2,
    autoSummary: true, systemPrompt: "문체 유지", summaryPrompt: "설정만 요약" });
  for (const session of [first, second, other]) {
    history.saveSummary(session.projectId, session.id, { position: 7, content: session.id }, settings);
  }
  db.close();
  const reopened = new DatabaseSync(filename("aaa.sqlite"));
  try {
    const saved = new AgentStore(reopened, filename("agent.sqlite"));
    assert.deepEqual(saved.preferences().current, settings);
    assert.equal(saved.summary("a", first.id).content, first.id);
    assert.throws(() => saved.summary("b", first.id), /대화 없음/);
    assert.throws(() => saved.saveSummary("a", other.id, { position: 0, content: "다른 작품" }, settings), /대화 없음/);
    saved.delete("a", first.id);
    assert.equal(saved.summary("a", second.id).content, second.id);
    assert.equal(reopened.prepare("SELECT count(*) AS n FROM agent.agent_summaries").get().n, 2);
    reopened.exec("DELETE FROM projects WHERE id = 'a'");
    assert.equal(reopened.prepare("SELECT count(*) AS n FROM agent.agent_summaries").get().n, 1);
    assert.equal(saved.summary("b", other.id).content, other.id);
    saved.savePreferences({ ...settings, summaryPrompt: "사건 위주" });
    saved.saveSummary("b", other.id, { position: 8, content: "이전 설정의 늦은 결과" }, settings);
    assert.equal(saved.summary("b", other.id), undefined);
  } finally { reopened.close(); }
});

test("기존 지침은 유지하면서 새 전송 형식과 도구 설정만 초기화한다", (t) => {
  const { history, db } = fixture(t);
  const { defaults } = history.preferences();
  const { toolSpecs, commonPrompt, answerPrompt, allowFollowupTools, ...legacy } = defaults;
  legacy.systemPrompt = "기존 지침";
  legacy.lookupPrompt = "조회 지침";
  db.prepare("INSERT INTO agent.agent_preferences (id, body) VALUES (1, ?)").run(JSON.stringify(legacy));
  const { current } = history.preferences();
  assert.equal(current.commonPrompt, "기존 지침");
  assert.equal(current.systemPrompt, "조회 지침");
  assert.equal(current.answerPrompt, current.systemPrompt);
  assert.equal(Object.hasOwn(current, "fallbackPrompt"), false);
  assert.equal(current.allowFollowupTools, true);
  assert.deepEqual(current.toolSpecs, toolSpecs);
  assert.equal(current.templates, undefined);
});

test("기존 사용자 조합식을 요청별 원문으로 바꾸고 단계별 편집을 독립적으로 보존한다", (t) => {
  const { history, db } = fixture(t);
  db.prepare("INSERT INTO agent.agent_preferences (id, body) VALUES (1, ?)").run(JSON.stringify({
    systemPrompt: "기본", lookupPrompt: "조회", fallbackPrompt: "미사용",
    templates: { system: "{{lookupPrompt}}{{fallbackPrompt}} | {{systemPrompt}}" }
  }));
  const { current } = history.preferences();
  assert.equal(current.systemPrompt, "조회 | 기본");
  assert.equal(current.answerPrompt, "조회 | 기본");
  assert.equal(Object.hasOwn(current, "fallbackPrompt"), false);
  assert.equal(current.templates, undefined);
  history.savePreferences({ ...current, answerPrompt: "결과 기반 답변", allowFollowupTools: false });
  assert.deepEqual(history.preferences().current, { ...current, answerPrompt: "결과 기반 답변", allowFollowupTools: false });
});

test("저장된 반복 지침은 공통으로 분리하고 기존 도구의 분량 제한만 제거한다", (t) => {
  const { history, db } = fixture(t);
  const { commonPrompt, ...saved } = history.preferences().defaults;
  saved.fallbackPrompt = "이전 도구 미사용 지침";
  for (const key of ["systemPrompt", "answerPrompt", "fallbackPrompt"]) {
    saved[key] = commonPrompt + "\n" + saved[key];
  }
  const spec = saved.toolSpecs.find((item) => item.id === "get_prompt");
  spec.name = "read_main";
  spec.description = "메인 설정 확인";
  spec.parameters.properties.length = { type: "integer", maximum: 8000, description: "기본 4000자" };
  spec.parameters.properties.offset = { type: "integer", minimum: 0 };
  spec.parameters.properties.id.maxLength = 256;
  spec.parameters.required.push("length");
  saved.templates = { question: "{{message}}" };
  db.prepare("INSERT INTO agent.agent_preferences (id, body) VALUES (1, ?)").run(JSON.stringify(saved));
  const { current, defaults } = history.preferences();
  assert.equal(current.commonPrompt, commonPrompt);
  assert.equal(current.systemPrompt, defaults.systemPrompt);
  assert.equal(current.answerPrompt, defaults.answerPrompt);
  const migrated = current.toolSpecs.find((item) => item.id === "get_prompt");
  assert.equal(migrated.name, "read_main");
  assert.equal(migrated.description, "메인 설정 확인");
  assert.deepEqual(migrated.parameters, defaults.toolSpecs.find((item) => item.id === "get_prompt").parameters);
  assert.equal(current.templates, undefined);
  assert.deepEqual(history.savePreferences(current), current);
  assert.deepEqual(history.preferences().current, current);
});

test("잘못된 설정과 실행 범위를 벗어나는 도구 명세는 저장 전에 거부한다", (t) => {
  const { history } = fixture(t);
  const { defaults } = history.preferences();
  for (const mutate of [
    (draft) => { draft.allowFollowupTools = "아니요"; },
    (draft) => { draft.toolSpecs[0].name = draft.toolSpecs[1].name; },
    (draft) => { draft.toolSpecs[0].parameters.additionalProperties = true; },
    (draft) => { draft.toolSpecs[0].parameters.properties.length = { type: "integer" }; },
    (draft) => { draft.toolSpecs[0].parameters.properties.projectId = { type: "string" }; },
    (draft) => { draft.toolSpecs[2].parameters.required = []; },
    (draft) => { draft.toolSpecs[0].id = "save_work"; }
  ]) {
    const draft = structuredClone(defaults);
    mutate(draft);
    assert.throws(() => history.savePreferences(draft), /오류|누락/);
  }
  assert.deepEqual(history.preferences().current, defaults);
});

test("설정 범위와 필수 지침을 검증하고 잘못된 변경은 저장하지 않는다", (t) => {
  const { history } = fixture(t);
  const { defaults, current, ranges } = history.preferences();
  assert.deepEqual(current, defaults);
  assert.equal(defaults.autoSummary, false);
  for (const [key, range] of Object.entries(ranges)) {
    for (const invalid of [range.min - 1, range.max + 1, 2.5, NaN, "10"]) {
      assert.throws(() => history.savePreferences({ ...current, [key]: invalid }), /설정 범위 초과/);
    }
  }
  for (const key of ["systemPrompt", "answerPrompt", "summaryPrompt"]) {
    assert.throws(() => history.savePreferences({ ...current, commonPrompt: "", [key]: " " }), /누락/);
  }
  assert.deepEqual(history.preferences().current, defaults);
});

test("파일을 다시 열어도 선택한 세션과 모델별 대화, 도구 호출, 사용량이 복원된다", (t) => {
  const { db, history, filename } = fixture(t, true);
  const first = history.create("a", "초안");
  const session = history.rename("a", first.id, "  주인공 설정  ");
  assert.equal(session.title, "주인공 설정");
  const model = { providerId: "openai", modelId: "gpt" };
  const secondModel = { providerId: "anthropic", modelId: "claude" };
  const call = { callId: "c1", name: "get_lorebook", arguments: { id: "l1" } };
  const messages = [
    history.appendMessage(scope(session), { role: "user", content: "인물 설정을 확인해 줘." }),
    history.appendMessage(scope(session), { role: "assistant", content: "", model, toolCalls: [call], usage: { inputTokens: 10, outputTokens: 2 } }),
    history.appendMessage(scope(session), { role: "tool", result: { callId: call.callId, ok: true, data: { title: "주인공" } } }),
    history.appendMessage(scope(session), { role: "assistant", content: "첫 답변", model, usage: { inputTokens: 12, outputTokens: 10, reasoningTokens: 3 } }),
    history.appendMessage(scope(session, "r2"), { role: "user", content: "두 번째 질문" }),
    history.appendMessage(scope(session, "r2"), { role: "assistant", content: "다른 모델 답변", model: secondModel })
  ];
  assert.deepEqual(messages.map((item) => item.position), [0, 1, 2, 3, 4, 5]);
  const other = history.create("a");
  assert.deepEqual([...history.completedTurns("a", session.id)], [
    { position: 5, question: "두 번째 질문", answer: "다른 모델 답변" },
    { position: 3, question: "인물 설정을 확인해 줘.", answer: "첫 답변" }
  ]);
  assert.equal(history.restore("a").session.id, other.id);
  history.open("a", session.id);
  assert.equal(db.prepare("SELECT count(*) AS n FROM main.sqlite_master WHERE name LIKE 'agent_%'").get().n, 0);
  db.close();
  const reopened = new DatabaseSync(filename("aaa.sqlite"));
  try {
    const saved = new AgentStore(reopened, filename("agent.sqlite"));
    const restored = saved.restore("a");
    assert.equal(restored.session.id, session.id);
    assert.deepEqual(restored.messages, messages);
    assert.deepEqual(saved.usage("a", session.id), [
      { ...model, calls: 2, inputTokens: 22, outputTokens: 12, reasoningTokens: 3 },
      { ...secondModel, calls: 1, inputTokens: undefined, outputTokens: undefined, reasoningTokens: undefined }
    ]);
  } finally {
    reopened.close();
  }
});

test("프로젝트가 다르면 세션 조회, 기록, 이름 변경, 삭제를 거부한다", (t) => {
  const { history } = fixture(t);
  const session = history.create("a");
  assert.throws(() => history.create("missing"), /프로젝트/);
  assert.throws(() => history.create("a", " "), /제목/);
  assert.throws(() => history.rename("a", session.id, ""), /제목/);
  assert.deepEqual(history.list("b"), []);
  assert.equal(history.restore("b"), null);
  assert.throws(() => history.open("b", session.id), /대화/);
  assert.throws(() => history.usage("b", session.id), /대화/);
  assert.throws(() => history.rename("b", session.id, "변경"), /대화/);
  assert.throws(() => history.delete("b", session.id), /대화/);
  assert.throws(() => history.appendMessage({ ...scope(session), projectId: "b" }, { role: "user", content: "x" }), /대화/);
  assert.deepEqual(history.restore("a"), { session, messages: [] });
});

test("세션 삭제는 해당 메시지만 지우고 프로젝트 삭제와 롤백은 대화에도 적용된다", (t) => {
  const { db, history } = fixture(t);
  const first = history.create("a");
  const second = history.create("a");
  const other = history.create("b");
  const count = () => db.prepare("SELECT count(*) AS n FROM agent.agent_messages").get().n;
  for (const session of [first, second, other]) {
    history.appendMessage(scope(session), { role: "user", content: session.id });
  }
  history.delete("a", second.id);
  assert.equal(count(), 2);
  assert.equal(history.restore("a").session.id, first.id);
  db.exec("BEGIN; DELETE FROM projects WHERE id = 'a';");
  assert.equal(count(), 1);
  db.exec("ROLLBACK");
  assert.equal(count(), 2);
  assert.equal(history.restore("a").session.id, first.id);
  db.exec("DELETE FROM projects WHERE id = 'a'");
  assert.equal(count(), 1);
  assert.deepEqual(history.list("a"), []);
  assert.equal(history.restore("b").messages[0].content, other.id);
  assert.throws(() => history.appendMessage(scope(first), { role: "user", content: "뒤늦은 메시지" }), /대화/);
});
