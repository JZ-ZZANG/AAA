const test = require("node:test");
const assert = require("node:assert/strict");
const { registerHooks } = require("node:module");
const { ProjectReadTools } = require("../electron/agent/tools.cts");
const { AgentChat, previewRequest } = require("../electron/agent/chat.cts");
const { AgentStore } = require("../electron/agent/store.cts");
const { AgentProfiles } = require("../electron/agent/profiles.cts");

// 기존 Store의 로컬 모듈도 테스트에서는 원본을 읽는다.
const hook = registerHooks({
  resolve(name, context, next) {
    if (name === "./asset-path-rules.cjs" || name === "./project-paths.cjs") name = name.replace(".cjs", ".cts");
    return next(name, context);
  }
});
const { Store } = require("../electron/store.cts");
hook.deregister();

function fixture(t, readOnly = true) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const projectId = store.createProject({ name: "항구", savePath: "D:/private/project" }).id;
  const other = store.createProject({ name: "별도 작품" }).id;
  store.saveProject({ ...store.getProject(projectId), pathTemplate: "private/{tag:place}.{extension}", tags: [
    { id: "place", name: "장소", values: [
      { id: "a", label: "등대", value: "L01" }, { id: "b", label: "선착장", value: "L02" }
    ] },
    { id: "weather", name: "날씨", values: [{ id: "c", label: "맑음", value: "sunny" }] }
  ] });
  store.saveWork(projectId, "바닷가 도시", ["모험"], "ALL", "SAFE");
  const folder = store.createProjectEntryFolder(projectId, "prompt", "등장인물");
  const prompt = store.savePrompt({ ...store.createPrompt(projectId), title: "주인공", content: "항해사 Luna" });
  store.moveProjectEntryToFolder(prompt.id, projectId, "prompt", folder.id);
  const situation = store.saveSituation({ ...store.createSituation(projectId), title: "출항", content: "항해사 등장" });
  const lorebook = store.saveLorebook({ ...store.createLorebook(projectId), title: "달빛", keywords: ["항해사", "보름달"], content: "밤의 등대" });
  const foreign = store.savePrompt({ ...store.createPrompt(other), title: "비공개", content: "항해사 비공개" });
  store.addAsset({ projectId, relativePath: "항구/등대.png", sourceName: "D:\\private\\등대.png", savedPath: "D:/private/1" });
  store.addAsset({ projectId: other, relativePath: "비공개.png", sourceName: "비공개.png", savedPath: "D:/private/2" });
  if (readOnly) store.db.exec("PRAGMA query_only = ON");
  const tools = new ProjectReadTools(store, projectId);
  return { store, projectId, other, prompt, situation, lorebook, foreign, folder, tools };
}

function read(tools, name, args = {}) {
  const result = tools.execute({ name, arguments: args, callId: "c" });
  assert.equal(result.callId, "c");
  assert.equal(result.ok, true, result.error?.message);
  return result.data;
}

test("전역 복구 오류 시 템플릿과 에이전트 설정을 함께 되돌리고 구버전 백업은 설정을 유지한다", (t) => {
  const { store } = fixture(t, false);
  const history = new AgentStore(store.db, ":memory:");
  const profiles = new AgentProfiles(store.db, {});
  store.createTemplate("prompt");
  const templates = store.getGlobalBackupData();
  const backup = history.backupSettings(profiles);
  const original = backup.preferences.commonPrompt;
  backup.preferences.commonPrompt = "새 공통 지침";
  backup.defaultModel = { profileId: "unknown", modelId: "unknown" };
  const restore = () => store.appendGlobalBackupData(templates, () => history.restoreSettings(profiles, backup));
  assert.throws(restore, /모델 지정 오류/);
  assert.equal(store.listTemplates("prompt").length, 1);
  assert.equal(history.preferences().current.commonPrompt, original);
  backup.defaultModel = null;
  restore();
  assert.equal(store.listTemplates("prompt").length, 2);
  assert.equal(history.preferences().current.commonPrompt, "새 공통 지침");
  store.appendGlobalBackupData(templates);
  assert.equal(store.listTemplates("prompt").length, 3);
  assert.equal(history.preferences().current.commonPrompt, "새 공통 지침");
});

test("작품과 폴더별 문서, 에셋은 현재 프로젝트의 공개 필드만 읽는다", (t) => {
  const { tools, prompt, situation, lorebook, folder } = fixture(t);
  assert.equal(new Set(tools.definitions.map((item) => item.name)).size, 11);
  const work = read(tools, "get_work");
  assert.equal(work.projectName, "항구");
  assert.equal(work.introduction, "바닷가 도시");
  assert.deepEqual(work.tags, ["모험"]);
  assert.equal(JSON.stringify(work).includes("private"), false);
  for (const [kind, item] of [["prompt", prompt], ["situation", situation], ["lorebook", lorebook]]) {
    const list = read(tools, "list_" + kind + "s").items;
    assert.equal(list.length, 1);
    assert.equal(list[0].id, item.id);
    assert.equal("content" in list[0], false);
    const data = read(tools, "get_" + kind, { id: item.id });
    assert.equal(data.content, item.content);
    assert.equal(data.title, item.title);
    if (kind === "lorebook") assert.deepEqual(data.keywords, item.keywords);
  }
  assert.equal(read(tools, "list_prompts", { folderId: folder.id }).items[0].folderName, "등장인물");
  assert.deepEqual(read(tools, "list_prompts", { folderId: "" }).items, []);
  assert.equal(read(tools, "get_current_editor"), null);
  assert.equal(read(tools, "get_selection"), null);
});

test("에셋은 분류 기준만 조회하고 파일 목록과 개별 에셋 요청은 차단한다", (t) => {
  const { tools, store, projectId, other } = fixture(t);
  const id = store.listAssets(projectId)[0].id;
  store.listAssets = () => assert.fail("에셋 파일 목록 조회");
  const list = (args = {}) => read(tools, "list_asset_classifications", args);
  assert.deepEqual(list().items, [
    { name: "장소", values: [{ label: "등대", value: "L01" }, { label: "선착장", value: "L02" }] },
    { name: "날씨", values: [{ label: "맑음", value: "sunny" }] }
  ]);
  assert.deepEqual(list({ query: "장소" }).items, list().items.slice(0, 1));
  assert.deepEqual(list({ query: "l02" }).items[0].values, [{ label: "선착장", value: "L02" }]);
  assert.equal(list({ query: "등대.png" }).items.length, 0);
  assert.equal(list().items.length, 2);
  assert.deepEqual(read(new ProjectReadTools(store, other), "list_asset_classifications").items, []);
  assert.equal(tools.execute({ name: "list_assets", arguments: {}, callId: "legacy" }).ok, false);
  assert.throws(() => tools.resolveReferences([{ projectId, kind: "asset", id }]), /개별 에셋 첨부 불가/);
  const result = tools.resolveReferences([{ projectId, kind: "asset", title: "등대.png" }]);
  assert.deepEqual(result.labels, [{ kind: "asset", title: "에셋 분류 기준" }]);
  assert.deepEqual(result.materials, [{ kind: "asset_classifications", items: list().items }]);
});

test("통합 검색은 제목, 본문, 키워드를 검색하고 문서 종류를 구분한다", (t) => {
  const { tools } = fixture(t);
  const search = (query, params = {}) => read(tools, "search_entries", { query, ...params });
  assert.deepEqual(search("항해사").items.map((item) => item.kind), ["prompt", "lorebook", "situation"]);
  assert.equal(search("출항").items[0].snippet, "항해사 등장");
  assert.equal(search("보름달").items[0].title, "달빛");
  assert.equal(search("LUNA").items[0].kind, "prompt");
  assert.equal(search("등장", { kind: "prompt" }).items.length, 0);
  assert.deepEqual(search("%").items, []);
});

test("전송 시점의 초안과 선택 범위를 목록, 검색, 본문에 일관되게 적용한다", (t) => {
  const { store, projectId, lorebook } = fixture(t);
  const draft = { kind: "lorebook", projectId, id: lorebook.id, title: "새 제목", keywords: ["별빛"],
    content: "앞🌙뒤", selection: { start: 1, end: 3 } };
  const tools = new ProjectReadTools(store, projectId, draft);
  draft.content = "나중 입력";
  draft.keywords[0] = "변경";
  assert.equal(read(tools, "get_selection").text, "🌙");
  assert.equal(read(tools, "list_lorebooks").items[0].title, "새 제목");
  assert.equal(read(tools, "search_entries", { query: "별빛" }).items[0].snippet, "앞🌙뒤");
  assert.equal(read(tools, "search_entries", { query: "보름달" }).items.length, 0);
  assert.equal(read(tools, "search_entries", { query: "등대" }).items.length, 0);
  assert.equal(read(tools, "get_current_editor").content, "앞🌙뒤");
  assert.equal(read(tools, "get_lorebook", { id: lorebook.id }).content, "앞🌙뒤");
  assert.equal(store.getLorebook(lorebook.id).content, "밤의 등대");
});

test("선택문 전용 범위에서 본문과 다른 자료에 접근할 수 없다", (t) => {
  const { store, projectId, prompt } = fixture(t);
  const draft = { projectId, kind: "prompt", id: prompt.id, title: "문서", content: "앞선택뒤", selection: { start: 1, end: 3 } };
  const tools = new ProjectReadTools(store, projectId, draft, "selection");
  assert.deepEqual(tools.definitions.map((tool) => tool.name), ["get_selection"]);
  assert.deepEqual(read(tools, "get_selection"), { start: 1, end: 3, text: "선택" });
  for (const name of ["get_current_editor", "get_prompt", "list_asset_classifications", "search_entries", "get_work"]) {
    assert.equal(tools.execute({ name, callId: "c", arguments: { id: prompt.id } }).ok, false);
  }
  draft.selection.end = 999;
  assert.equal(read(new ProjectReadTools(store, projectId, draft), "get_selection"), null);
});

test("다른 프로젝트 ID, 범위 밖 인자, 쓰기 요청은 거부한다", (t) => {
  const { store, projectId, other, foreign, tools } = fixture(t);
  for (const [name, args] of [
    ["get_prompt", { id: foreign.id }], ["get_prompt", {}], ["get_prompt", { id: " " }],
    ["get_work", { projectId: other }], ["list_asset_classifications", { limit: 51 }], ["list_prompts", { offset: -1 }],
    ["get_work", { length: 1.5 }], ["search_entries", { query: " " }], ["search_entries", { query: "a", kind: "assets" }],
    ["list_asset_classifications", { constructor: "x" }], ["get_selection", null], ["save_work", {}], ["toString", {}]
  ]) {
    const result = tools.execute({ callId: "bad", name, arguments: args });
    assert.equal(result.ok, false, name);
    assert.equal(result.error.code, "tool_error");
    assert.equal(result.callId, "bad");
  }
  const draft = { ...foreign, kind: "prompt", selection: { start: 0, end: 3 } };
  assert.equal(read(new ProjectReadTools(store, projectId, draft), "get_current_editor"), null);
  assert.equal(read(new ProjectReadTools(store, projectId, { ...draft, projectId }), "get_selection"), null);
});

test("작품 소개, 프롬프트, 시작 상황의 빈 초안도 저장본보다 우선한다", (t) => {
  const { store, projectId, prompt, situation } = fixture(t);
  const work = new ProjectReadTools(store, projectId, { ...store.getWork(projectId), kind: "work", content: "", selection: null });
  assert.equal(read(work, "get_work").introduction, "");
  assert.equal(read(work, "get_current_editor").introduction, "");
  for (const [kind, entry] of [["prompt", prompt], ["situation", situation]]) {
    const tools = new ProjectReadTools(store, projectId, { ...entry, kind, title: "", content: "", selection: null });
    assert.equal(read(tools, "get_current_editor").title, "");
    assert.equal(read(tools, "get_" + kind, { id: entry.id }).content, "");
    assert.deepEqual(read(tools, "search_entries", { query: "항해사", kind }).items, []);
  }
});

function stream(...parts) {
  const bytes = Buffer.from(parts.map((part) => "data: " + JSON.stringify(part) + "\r\n\r\n").join(""));
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 13) controller.enqueue(bytes.subarray(i, i + 13));
      controller.close();
    }
  }));
}

function conversation(t, protocol) {
  const data = fixture(t, false);
  const { store, projectId } = data;
  const history = new AgentStore(store.db, ":memory:");
  const sessionId = history.create(projectId).id;
  const chat = new AgentChat((input) => new ProjectReadTools(store, input.projectId, input.editor));
  const events = [], requests = [];
  const input = { projectId, sessionId, requestId: "r1", prompt: "항해사 설정 확인", modelId: "test" };
  const connection = {
    profile: { providerId: { responses: "openai", messages: "anthropic", chat: "google" }[protocol], name: "테스트", id: "p" },
    model: { id: input.modelId, options: {} }, baseUrl: "https://example.invalid", protocol, headers: {}
  };
  const profiles = {
    roleModels: () => ({ decision: null, summary: null }),
    connection: async (_id, _revision, modelId) => ({ ...connection, model: { ...connection.model, id: modelId } })
  };
  const run = (reply, onEvent) => chat.run(1, input, history, profiles, (event) => {
    events.push(event);
    onEvent?.(event);
  }, async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return reply(requests.length);
  });
  return { ...data, input, events, requests, run, history, chat, connection, profiles };
}

function responsesCall(id, name, args) {
  return { type: "function_call", name, call_id: id, arguments: JSON.stringify(args) };
}

function completed(output = [], usage = { input_tokens: 10, output_tokens: 2 }) {
  return { type: "response.completed", response: { output, usage } };
}

function previousTurn(history, input, number) {
  const scope = { ...input, requestId: "previous-" + number };
  history.appendMessage(scope, { role: "user", content: "질문" + number });
  history.appendMessage(scope, { role: "assistant", content: "답변" + number, model: { providerId: "old", modelId: "other" } });
}

function answerStream(delta) {
  return stream({ type: "response.output_text.delta", delta }, completed());
}

function tooLong() {
  return Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 });
}

test("입력 초과 시 오래된 질문과 답변을 한 턴씩 빼고 성공한 턴 수를 세션·모델별로 기억한다", async (t) => {
  const { history, projectId, input, run, requests, events } = conversation(t, "responses");
  for (let i = 1; i <= 7; i++) previousTurn(history, input, i);
  await run((n) => n < 3 ? tooLong() : answerStream("성공"));
  assert.equal(events.at(-1).reason, "complete");
  assert.deepEqual(requests.map((r) => r.input.length), [15, 13, 11]);
  assert.deepEqual(requests[2].input, requests[0].input.slice(4));
  const saved = history.restore(projectId).messages;
  assert.equal(saved.length, 16);
  assert.deepEqual(saved.at(-1).callUsage.map((call) => [call.stage, call.historyTurns]),
    [["context_limit", 7], ["context_limit", 6], ["answer", 5]]);
  assert.equal(saved.at(-1).usage.inputTokens, 10);
  assert.equal(history.preferences().current.recentTurns, 7);
  const model = input.modelId;
  for (const modelId of [model, "other-model", model]) {
    input.modelId = modelId;
    input.requestId = "next-" + requests.length;
    await run(() => answerStream("다음"));
  }
  assert.deepEqual(requests.slice(3).map((r) => r.input.length), [11, 15, 11]);
  input.sessionId = history.create(projectId).id;
  for (let i = 1; i <= 7; i++) previousTurn(history, input, i);
  input.requestId = "new-session";
  await run(() => answerStream("새 대화"));
  assert.equal(requests.at(-1).input.length, 15);
});

test("요약과 첨부, 도구 결과는 유지하고 초과한 호출만 재시도한다", async (t) => {
  const { history, projectId, input, prompt, run, requests, events } = conversation(t, "responses");
  history.savePreferences({ ...history.preferences().current, autoSummary: true, recentTurns: 2, summaryInterval: 1 });
  for (let i = 1; i <= 3; i++) previousTurn(history, input, i);
  input.references = [{ projectId, kind: "prompt", id: prompt.id }];
  await run((n) => {
    if (n === 1) return answerStream("요약 보존");
    if (n === 2) return stream(completed([responsesCall("a", "get_work", {})]));
    if (n === 3 || n === 4) return tooLong();
    return answerStream("완료");
  });
  assert.equal(events.at(-1).reason, "complete");
  assert.equal(events.filter((e) => e.type === "tool-start").length, 1);
  assert.deepEqual(requests.slice(2).map((r) => r.input.length), [7, 5, 3]);
  for (const r of requests.slice(2)) {
    assert.deepEqual(r.input.slice(-2), requests[2].input.slice(-2));
    assert.equal(r.input.filter((item) => item.type === "function_call_output").length, 1);
    assert.match(r.input[0].content, /요약 보존/);
    assert.match(r.input.at(-3).content, /항해사 설정 확인[\s\S]*항해사 Luna/);
  }
  assert.deepEqual(history.restore(projectId).messages.at(-1).callUsage.map((call) => call.historyTurns), [1, 2, 2, 1, 0]);
  input.requestId = "r2";
  input.references = [];
  await run(() => answerStream("다음"));
  assert.equal(requests.at(-1).input.length, 5);
});

test("판단과 답변의 원문은 독립적으로 줄이고 세 번의 재시도만 허용한다", async (t) => {
  const { history, input, profiles, run, requests, events } = conversation(t, "responses");
  for (let i = 1; i <= 7; i++) previousTurn(history, input, i);
  profiles.roleModels = () => ({ decision: { modelId: "judge" }, summary: null });
  await run((n) => n === 2 ? stream(completed([responsesCall("d", "get_work", {})])) : tooLong());
  assert.deepEqual(requests.map((r) => r.input.length), [5, 3, 15, 13, 11]);
  assert.equal(events.at(-1).error.code, "context_limit");
  assert.equal(events.filter((e) => e.type === "tool-start").length, 1);
  for (const r of requests.slice(2)) assert.match(r.input.at(-1).content, /바닷가 도시/);
  input.requestId = "r2";
  await run(() => answerStream("다음"));
  assert.deepEqual(requests.slice(-2).map((r) => r.input.length), [3, 15]);
});

test("요약 갱신 시 임시 턴 제한을 풀고 요약 대기 중 실제 전송한 턴 수를 표시한다", async (t) => {
  const { history, input, run, requests, projectId } = conversation(t, "responses");
  history.savePreferences({ ...history.preferences().current, recentTurns: 2, summaryInterval: 2, autoSummary: true });
  for (let i = 1; i <= 3; i++) previousTurn(history, input, i);
  await run((n) => n <= 2 ? tooLong() : answerStream("완료"));
  assert.deepEqual(history.restore(projectId).messages.at(-1).callUsage.map((call) => call.historyTurns), [3, 2, 1]);
  input.requestId = "r2";
  await run((n) => answerStream(n === 4 ? "압축한 요약" : "완료"));
  assert.deepEqual(JSON.parse(requests[3].input[0].content).turns.map((item) => item.question), ["질문1", "질문2"]);
  assert.match(requests[4].input[0].content, /압축한 요약[\s\S]*질문3/);
  assert.equal(requests[4].input.length, 5);
});

test("제공사별 명확한 입력 한도 오류만 처리하고 0턴에서도 실패하면 멈춘다", async (t) => {
  for (const [protocol, error] of [
    ["chat", { status: "INVALID_ARGUMENT", message: "The input token count (2300) exceeds the maximum number of tokens allowed (2000)." }],
    ["messages", { type: "invalid_request_error", message: "prompt is too long: 2300 tokens > 2000 maximum" }]
  ]) {
    const { history, input, requests, run, events } = conversation(t, protocol);
    previousTurn(history, input, 1);
    await run(() => Response.json({ error }, { status: 400 }));
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].messages.filter((item) => item.role !== "system"), [{ role: "user", content: input.prompt }]);
    assert.equal(events.at(-1).error.code, "context_limit");
    assert.doesNotMatch(events.at(-1).error.message, /2300/);
  }
});

test("자동 축소 해제, 원문 없음, 다른 오류, 스트리밍 도중 실패 시 재시도하지 않는다", async (t) => {
  const { history, input, requests, run, events } = conversation(t, "responses");
  await run(tooLong);
  assert.equal(requests.length, 1);
  previousTurn(history, input, 1);
  history.savePreferences({ ...history.preferences().current, autoReduceContext: false });
  input.requestId = "r2";
  await run(tooLong);
  assert.equal(requests.length, 2);
  history.savePreferences({ ...history.preferences().current, autoReduceContext: true });
  input.requestId = "r3";
  await run(() => Response.json({ error: { code: "bad_request", message: "unknown" } }, { status: 400 }));
  assert.equal(requests.length, 3);
  input.requestId = "r4";
  await run(() => stream({ type: "response.output_text.delta", delta: "일부" },
    { type: "response.failed", response: { error: { code: "context_length_exceeded" } } }));
  assert.equal(requests.length, 4);
  assert.equal(events.at(-1).error.code, "context_limit");
});

test("공통 지침을 한 번만 붙이고 이전 대화와 현재 질문은 원문으로 전달한다", async (t) => {
  const { history, input, run, requests, projectId } = conversation(t, "responses");
  const settings = history.preferences().current;
  settings.commonPrompt = "기본 지침";
  settings.systemPrompt = "조회 규칙";
  history.savePreferences(settings);
  previousTurn(history, input, 1);
  input.prompt = "원문 {{lookupPrompt}} $&";
  input.references = [{ projectId, kind: "work" }];
  await run(() => answerStream("확인"));
  assert.equal(requests[0].instructions, "기본 지침\n조회 규칙");
  assert.deepEqual(requests[0].input.slice(0, 2).map((m) => m.content), ["질문1", "답변1"]);
  const text = requests[0].input.at(-1).content;
  assert.ok(text.startsWith(input.prompt + "\n\n참고 자료 (JSON)\n["));
  assert.equal(history.restore(projectId).messages.at(-2).content, input.prompt);
});

test("도구별 별칭, 설명, 순서와 비활성화가 적용되고 결과는 원문으로 전달된다", async (t) => {
  const { history, input, run, requests, projectId, prompt } = conversation(t, "responses");
  const settings = history.preferences().current;
  const spec = settings.toolSpecs.find((item) => item.id === "get_prompt");
  spec.name = "read_character";
  spec.description = "인물 원고";
  spec.parameters.properties.id.description = "인물 원고 ID";
  settings.toolSpecs.find((item) => item.id === "get_work").enabled = false;
  settings.toolSpecs.reverse();
  history.savePreferences(settings);
  await run((n) => n === 1 ? stream(completed([
    responsesCall("c1", spec.name, { id: prompt.id }),
    responsesCall("c2", spec.name, { id: prompt.id, length: 3 }),
    responsesCall("c3", "get_prompt", { id: prompt.id }),
    responsesCall("c4", "get_work", {})
  ])) : answerStream("완료"));
  assert.equal(requests[0].tools[0].name, "get_selection");
  assert.equal(requests[0].tools.length, 10);
  const wire = requests[0].tools.find((item) => item.name === "read_character");
  assert.equal(wire.description, "인물 원고");
  assert.equal(wire.parameters.properties.id.description, "인물 원고 ID");
  assert.deepEqual(Object.keys(wire.parameters.properties), ["id"]);
  assert.equal(requests[0].tools.some((item) => item.name === "get_work" || item.name === "get_prompt"), false);
  const outputs = requests[1].input.filter((item) => item.type === "function_call_output");
  assert.equal(JSON.parse(outputs[0].output).content, prompt.content);
  assert.match(outputs[1].output, /도구 인자 오류/);
  assert.match(outputs[2].output, /허용되지 않은 도구/);
  assert.match(outputs[3].output, /허용되지 않은 도구/);
  assert.equal(history.restore(projectId).messages.at(-1).lookups[0].name, "get_prompt");
  assert.equal(history.preferences().defaults.toolSpecs[0].enabled, true);
  settings.toolSpecs.forEach((tool) => { tool.enabled = false; });
  settings.fallbackPrompt = "과거 설정에 남은 미사용 지침";
  history.savePreferences(settings);
  input.requestId = "r2";
  await run(() => answerStream("일반 답변"));
  assert.equal(requests[2].tools, undefined);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].instructions, settings.commonPrompt);
});

test("도구를 끄고 공통 지침을 비우면 모든 요청 형식에서 질문만 한 번 전송한다", async (t) => {
  for (const protocol of ["responses", "messages", "chat"]) {
    const { history, run, requests, input, events } = conversation(t, protocol);
    const settings = history.preferences().current;
    settings.commonPrompt = "";
    settings.toolSpecs.forEach((spec) => { spec.enabled = false; });
    history.savePreferences(settings);
    await run(() => protocol === "responses" ? answerStream("직접 답변") : protocol === "chat" ?
      stream({ choices: [{ delta: { content: "직접 답변" }, finish_reason: "stop" }] }) :
      stream({ type: "content_block_delta", delta: { text: "직접 답변" } }, { type: "message_stop" }));
    assert.equal(requests.length, 1);
    assert.equal(events.at(-1).reason, "complete");
    const body = requests[0];
    assert.equal(body.tools, undefined);
    assert.equal(body.instructions, undefined);
    assert.equal(body.system, undefined);
    assert.deepEqual(body.input ?? body.messages, [{ role: "user", content: input.prompt }]);
  }
});

test("세 요청 형식의 미리보기는 모의 전송과 같은 지침과 도구 명세를 사용한다", async (t) => {
  for (const protocol of ["responses", "messages", "chat"]) {
    const { history, run, requests, input } = conversation(t, protocol);
    const settings = history.preferences().current;
    settings.systemPrompt = "1차 요청 지침";
    history.savePreferences(settings);
    input.prompt = "첫 장면을 작성해 줘.";
    const preview = JSON.parse(previewRequest(settings, protocol, "chat")).body;
    await run(() => protocol === "responses" ? answerStream("완료") : protocol === "chat" ?
      stream({ choices: [{ delta: { content: "완료" }, finish_reason: "stop" }] }) :
      stream({ type: "content_block_delta", delta: { text: "완료" } }, { type: "message_stop" }));
    assert.deepEqual(preview.tools, requests[0].tools);
    assert.equal(preview.instructions, requests[0].instructions);
    assert.equal(preview.system, requests[0].system);
    const rows = preview.messages ?? preview.input;
    const sent = requests[0].messages ?? requests[0].input;
    if (protocol === "chat") assert.deepEqual(rows[0], sent[0]);
    assert.deepEqual(rows.at(-1), sent.at(-1));
    const noTools = JSON.parse(previewRequest(settings, protocol, "noTools")).body;
    assert.equal(noTools.tools, undefined);
    assert.equal(noTools.instructions ?? noTools.system ?? noTools.messages[0].content, settings.commonPrompt);
    assert.match(previewRequest(settings, protocol, "toolResult"), /조회 결과 예시/);
    assert.match(previewRequest(settings, protocol, "references"), /주인공/);
  }
});

test("기본 설정은 7턴을 유지하고 자동 요약 시 13, 18, 23번째 질문 직전에만 5턴씩 요약한다", async (t) => {
  const { history, input, requests, run } = conversation(t, "responses");
  const settings = history.preferences().current;
  assert.deepEqual([settings.recentTurns, settings.summaryInterval, settings.decisionTurns, settings.autoSummary], [7, 5, 2, false]);
  history.savePreferences({ ...settings, autoSummary: true });
  for (let i = 1; i <= 23; i++) {
    const start = requests.length;
    input.requestId = "r" + i;
    input.prompt = "질문" + i;
    const due = [13, 18, 23].includes(i);
    await run((n) => answerStream(due && n === start + 1 ? "요약" + i : "답변" + i));
    assert.equal(requests.length - start, due ? 2 : 1);
    if (due) {
      const summary = JSON.parse(requests[start].input[0].content);
      assert.equal(summary.previousSummary, i === 13 ? "" : "요약" + (i - 5));
      assert.deepEqual(summary.turns, Array.from({ length: 5 }, (_, j) => ({
        question: "질문" + (i - 12 + j), answer: "답변" + (i - 12 + j)
      })));
    }
    const recent = requests.at(-1).input;
    const summarized = Math.max(0, Math.floor((i - 8) / 5) * 5);
    assert.equal(recent.length, (i - 1 - summarized) * 2 + 1);
    assert.ok(recent[0].content.endsWith("질문" + (summarized + 1)));
    if (summarized) assert.ok(recent[0].content.includes("요약" + (summarized + 8)));
  }
});

test("다른 제공사의 판단·요약은 전용 지침과 설정으로 호출하며 조회 자료와 최종 답변만 전달한다", async (t) => {
  const { history, input, profiles, connection, run, events, requests, projectId, prompt } = conversation(t, "responses");
  const settings = { ...history.preferences().current, autoSummary: true, decisionPrompt: "조회만 판단", allowFollowupTools: false };
  history.savePreferences(settings);
  for (let i = 1; i <= 12; i++) previousTurn(history, input, i);
  input.references = [{ projectId, kind: "prompt", id: prompt.id, title: "주인공" }];
  profiles.roleModels = () => ({
    decision: { profileId: "choice", modelId: "planner", revision: "v1" },
    summary: { profileId: "note", modelId: "summarizer", revision: "v2" }
  });
  profiles.connection = async (id, revision, modelId) => {
    if (!id) return connection;
    const note = id === "note";
    return { ...connection, protocol: note ? "messages" : "chat",
      profile: { id, name: id, revision, providerId: note ? "anthropic" : "google" },
      model: { id: modelId, options: { maxOutputTokens: note ? 1234 : 500 } } };
  };
  await run((n) => {
    if (n === 1) return stream({ type: "content_block_delta", delta: { type: "text_delta", text: "누적 메모" } },
      { type: "message_delta", usage: { input_tokens: 40, output_tokens: 7 } }, { type: "message_stop" });
    if (n === 2) return stream({ choices: [{ delta: { content: "판단 전용", tool_calls: [
      { index: 0, id: "foreign-id", type: "function", function: { name: "get_work", arguments: "{}" } }
    ] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 22, completion_tokens: 3 } });
    return answerStream("최종 답변");
  });
  assert.deepEqual(requests.map((r) => r.model), ["summarizer", "planner", "test"]);
  assert.equal(requests[0].max_tokens, 1234);
  assert.equal(requests[0].system, settings.summaryPrompt);
  assert.equal(requests[0].tools, undefined);
  assert.equal(requests[1].max_tokens, 500);
  assert.deepEqual(requests[1].messages.map((item) => item.content), ["조회만 판단", "질문11", "답변11", "질문12", "답변12", input.prompt]);
  assert.equal(requests[1].tools.length, 11);
  const final = requests[2];
  assert.equal(final.tools, undefined);
  assert.equal(final.input.length, 15);
  assert.match(final.input[0].content, /누적 메모[\s\S]*질문6/);
  assert.match(final.input.at(-1).content, /항해사 Luna[\s\S]*바닷가 도시/);
  assert.doesNotMatch(JSON.stringify(final), /foreign-id|판단 전용|function_call/);
  assert.deepEqual(events.filter((e) => e.type === "text-delta").map((e) => e.text), ["최종 답변"]);
  const saved = history.restore(projectId).messages.at(-1);
  assert.equal(saved.content, "최종 답변");
  assert.deepEqual(saved.callUsage.map((call) => call.stage), ["summary", "decision", "answer"]);
  assert.deepEqual(saved.usage, { inputTokens: 72, outputTokens: 12 });
  assert.doesNotMatch(JSON.stringify(saved), /누적 메모|판단 전용|바닷가 도시|항해사 Luna/);
  assert.deepEqual(history.usage(projectId, input.sessionId).filter((u) => u.providerId !== "old")
    .map((u) => [u.modelId, u.calls, u.inputTokens, u.outputTokens]), [
      ["summarizer", 1, 40, 7], ["planner", 1, 22, 3], ["test", 1, 10, 2]
    ]);
});

test("요약 대기 중에는 원문 상한을 지키고 0턴 설정에서도 지정된 주기에만 요약한다", async (t) => {
  const { history, input, requests, run } = conversation(t, "responses");
  const settings = { ...history.preferences().current, autoSummary: true, recentTurns: 0, summaryInterval: 3 };
  history.savePreferences(settings);
  previousTurn(history, input, 1);
  previousTurn(history, input, 2);
  await run(() => answerStream("답변3"));
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].input, [{ role: "user", content: input.prompt }]);
  input.requestId = "r2";
  await run((n) => answerStream(n === 2 ? "세 턴 요약" : "답변4"));
  assert.equal(requests.length, 3);
  assert.equal(JSON.parse(requests[1].input[0].content).turns.length, 3);
  assert.match(requests[2].input[0].content, /세 턴 요약/);
  history.savePreferences({ ...settings, recentTurns: 1, recentChars: 1 });
  input.requestId = "r3";
  await run(() => answerStream("답변5"));
  assert.equal(requests.length, 4);
  assert.equal(requests[3].input.length, 1);
  assert.match(requests[3].input[0].content, /세 턴 요약/);
});

test("별도 판단 요청 예시와 실제 전송은 판단 턴 수를 따르고 답변 모델의 추가 조회는 독립적으로 이어진다", async (t) => {
  const { history, input, requests, run, profiles, projectId } = conversation(t, "responses");
  const settings = { ...history.preferences().current, decisionTurns: 1, decisionPrompt: "판단 전용 지침" };
  history.savePreferences(settings);
  previousTurn(history, input, 1);
  previousTurn(history, input, 2);
  profiles.roleModels = () => ({ decision: { modelId: "judge" }, summary: null });
  const preview = JSON.parse(previewRequest(settings, "responses", "decision", true)).body;
  assert.equal(preview.input.length, 3);
  assert.equal(preview.instructions, settings.decisionPrompt);
  assert.doesNotMatch(JSON.stringify(preview.input), /참고 자료|이전 대화 요약/);
  const answer = JSON.parse(previewRequest(settings, "responses", "decisionResult")).body;
  assert.match(answer.input.at(-1).content, /작품 조회 결과/);
  await run((n) => {
    if (n === 1) return stream(completed([responsesCall("judgement", "get_work", {})]));
    if (n === 2) return stream(completed([responsesCall("more", "list_prompts", {})]));
    return answerStream("완료");
  });
  assert.equal(requests[0].input.length, 3);
  assert.deepEqual(requests.map((r) => r.model), ["judge", "test", "test"]);
  assert.match(JSON.stringify(requests[2].input), /바닷가 도시/);
  assert.doesNotMatch(JSON.stringify(requests[2].input), /judgement/);
  assert.equal(requests[2].input.at(-1).call_id, "more");
  assert.equal(history.restore(projectId).messages.at(-1).lookups.length, 2);
});

test("판단 모델은 직접 답변하지 않고 도구가 없으면 판단 호출을 생략한다", async (t) => {
  const { history, input, profiles, run, events, requests, projectId } = conversation(t, "responses");
  profiles.roleModels = () => ({ decision: { modelId: "judge" }, summary: null });
  const settings = history.preferences().current;
  history.savePreferences({ ...settings, decisionTurns: 0 });
  previousTurn(history, input, 1);
  await run((n) => answerStream(n === 1 ? "조회 없음" : "최종"));
  assert.equal(requests[0].input.length, 1);
  assert.equal(requests[1].tools, undefined);
  assert.equal(requests[1].input.length, 3);
  assert.doesNotMatch(JSON.stringify(events), /조회 없음/);
  assert.equal(history.restore(projectId).messages.at(-1).content, "최종");
  history.savePreferences({ ...settings, toolSpecs: settings.toolSpecs.map((spec) => ({ ...spec, enabled: false })) });
  input.requestId = "r2";
  await run(() => answerStream("바로 답변"));
  assert.deepEqual(requests.map((r) => r.model), ["judge", "test", "test"]);
});

test("판단 모델의 출력 한도에 걸리면 조회 불필요로 간주하지 않고 대화 모델이 직접 판단한다", async (t) => {
  const { profiles, requests, run, events } = conversation(t, "responses");
  profiles.roleModels = () => ({ decision: { modelId: "judge" }, summary: null });
  await run((n) => n === 1 ? stream({ type: "response.incomplete",
    response: { incomplete_details: { reason: "max_output_tokens" } } }) : answerStream("직접 답변"));
  assert.deepEqual(requests.map((r) => r.model), ["judge", "test"]);
  assert.equal(requests[1].tools.length, 11);
  assert.equal(events.at(-1).reason, "complete");
});

test("요약은 집필용 공통 지침 없이 원문과 요약 지침만 사용한다", async (t) => {
  const { history, run, requests, input } = conversation(t, "responses");
  const settings = history.preferences().current;
  Object.assign(settings, { recentTurns: 0, autoSummary: true, summaryInterval: 1, summaryChars: 20, summaryPrompt: "간략히" });
  history.savePreferences(settings);
  previousTurn(history, input, 1);
  await run((n) => answerStream(n === 1 ? "메모" : "답변"));
  assert.equal(requests[0].instructions, "간략히\n최대 20자로 작성합니다.");
  assert.deepEqual(JSON.parse(requests[0].input[0].content).turns, [{question: "질문1", answer: "답변1"}]);
  assert.ok(requests[1].input[0].content.endsWith(input.prompt));
  assert.match(requests[1].input[0].content, /메모/);
  assert.equal(JSON.parse(previewRequest(settings, "responses", "summary")).body.instructions, requests[0].instructions);
});

test("기본 글자 수 설정은 최근 원문, 요약 대상과 요약 결과를 자르지 않는다", async (t) => {
  const { history, input, run, requests, projectId } = conversation(t, "responses");
  const { defaults } = history.preferences();
  assert.deepEqual([defaults.recentChars, defaults.summaryInputChars, defaults.summaryChars], [0, 0, 0]);
  history.savePreferences({ ...defaults, recentTurns: 1, autoSummary: true, summaryInterval: 1 });
  const longText = "가".repeat(24001);
  for (const requestId of ["이전", "최근"]) {
    const scope = { ...input, requestId };
    history.appendMessage(scope, { role: "user", content: requestId });
    history.appendMessage(scope, { role: "assistant", content: longText + requestId, model: { providerId: "test", modelId: "test" } });
  }
  const summary = "나".repeat(1201);
  await run((n) => answerStream(n === 1 ? summary : "완료"));
  assert.equal(requests[0].instructions, defaults.summaryPrompt);
  assert.equal(JSON.parse(requests[0].input[0].content).turns[0].answer, longText + "이전");
  assert.equal(history.summary(projectId, input.sessionId).content, summary);
  assert.ok(requests[1].input[0].content.includes(summary));
  assert.equal(requests[1].input[1].content, longText + "최근");
});

test("최근 대화는 최신 질문과 답변 쌍으로 제한하며 미응답 질문과 조회 원문은 제외한다", async (t) => {
  const { history, input, run, requests, projectId } = conversation(t, "responses");
  const { defaults } = history.preferences();
  history.savePreferences({ ...defaults, recentTurns: 2, recentChars: 0 });
  for (let i = 1; i <= 4; i++) previousTurn(history, input, i);
  history.appendMessage({ ...input, requestId: "failed" }, { role: "user", content: "실패한 질문" });
  await run(() => answerStream("완료"));
  assert.deepEqual(requests[0].input.map((m) => m.content), ["질문3", "답변3", "질문4", "답변4", input.prompt]);
  history.savePreferences({ ...defaults, recentTurns: 4, recentChars: Array.from(input.prompt + "완료").length });
  input.requestId = "r2";
  await run(() => answerStream("완료"));
  assert.deepEqual(requests[1].input.map((m) => m.content), [input.prompt, "완료", input.prompt]);
  history.savePreferences({ ...defaults, recentTurns: 0 });
  input.requestId = "r3";
  await run(() => answerStream("완료"));
  assert.deepEqual(requests[2].input, [{ role: "user", content: input.prompt }]);
  assert.equal(history.restore(projectId).messages.length, 15);
});

test("세션 요약은 도구 없이 누적하고 현재 요청과 참고 자료를 요약 입력에서 제외한다", async (t) => {
  const { history, input, run, requests, events, projectId } = conversation(t, "responses");
  const settings = { ...history.preferences().defaults, recentTurns: 1, autoSummary: true, summaryInterval: 1, summaryChars: 3,
    systemPrompt: "주 지침", summaryPrompt: "이전 결정 정리" };
  history.savePreferences(settings);
  for (let i = 1; i <= 3; i++) previousTurn(history, input, i);
  input.references = [{ projectId, kind: "work" }];
  await run((n) => answerStream(n === 1 ? "메모🌙초과" : "완료"));
  assert.equal(requests.length, 2);
  assert.equal(requests[0].tools, undefined);
  assert.match(requests[0].instructions, /^이전 결정 정리/);
  assert.deepEqual(JSON.parse(requests[0].input[0].content), {
    previousSummary: "", turns: [{ question: "질문1", answer: "답변1" }, { question: "질문2", answer: "답변2" }]
  });
  assert.equal(requests[1].instructions, settings.commonPrompt + "\n주 지침");
  assert.match(requests[1].input[0].content, /메모🌙[\s\S]*질문3/);
  assert.doesNotMatch(JSON.stringify(requests[1]), /질문1|답변2|초과/);
  assert.match(requests[1].input.at(-1).content, /바닷가 도시/);
  assert.equal(events.filter((event) => event.type === "text-delta").map((event) => event.text).join(""), "완료");
  assert.equal(events.some((event) => event.type === "summarizing"), true);
  const saved = history.restore(projectId).messages;
  assert.doesNotMatch(JSON.stringify(saved), /메모🌙|바닷가 도시/);
  assert.equal(saved.at(-1).modelCalls, 2);
  assert.deepEqual(saved.at(-1).callUsage, [
    { stage: "summary", historyTurns: 2, inputTokens: 10, outputTokens: 2 },
    { stage: "answer", historyTurns: 1, inputTokens: 10, outputTokens: 2 }
  ]);
  assert.equal(saved.at(-1).usage.inputTokens, 20);
  input.requestId = "r2";
  input.references = [];
  await run((n) => answerStream(n === 3 ? "새요약" : "답변"));
  assert.deepEqual(JSON.parse(requests[2].input[0].content), {
    previousSummary: "메모🌙", turns: [{ question: "질문3", answer: "답변3" }]
  });
  assert.equal(history.summary(projectId, input.sessionId).content, "새요약");
  history.savePreferences({ ...settings, autoSummary: false });
  input.requestId = "r3";
  await run(() => answerStream("답변"));
  assert.equal(requests.length, 5);
  assert.doesNotMatch(JSON.stringify(requests[4]), /새요약/);
});

test("요약 상한과 재사용, 요약 실패 시 원래 질문의 답변 및 오류 표시", async (t) => {
  const { history, input, run, requests, projectId } = conversation(t, "responses");
  history.savePreferences({ ...history.preferences().defaults, recentTurns: 0, autoSummary: true, summaryInterval: 1, summaryInputChars: 6 });
  previousTurn(history, input, 1);
  previousTurn(history, input, 2);
  await run((n) => n === 1 ? answerStream("이전 요약") : Response.json({ error: { code: "rate_limit" } }, { status: 429 }));
  assert.deepEqual(JSON.parse(requests[0].input[0].content).turns, [{ question: "질문2", answer: "답변2" }]);
  input.requestId = "r2";
  await run(() => answerStream("성공"));
  assert.equal(requests.length, 3);
  assert.match(requests[2].input[0].content, /이전 요약/);
  assert.equal(history.restore(projectId).messages.at(-2).content, input.prompt);
  input.requestId = "r3";
  await run((n) => n === 4 ? Response.json({ error: { code: "limit" } }, { status: 429 }) : answerStream("계속"));
  const last = history.restore(projectId).messages.at(-1);
  assert.equal(last.content, "계속");
  assert.deepEqual(last.callUsage, [{ stage: "summary_failed", historyTurns: 1 }, { stage: "answer", historyTurns: 0, inputTokens: 10, outputTokens: 2 }]);
  assert.match(last.summaryWarning, /대화 요약 실패.*429/);
  assert.equal(history.summary(projectId, input.sessionId).content, "이전 요약");
});

test("요약 도중 취소하면 본 요청과 요약 저장을 중지한다", async (t) => {
  const { history, input, run, requests, events, projectId, chat } = conversation(t, "responses");
  history.savePreferences({ ...history.preferences().defaults, recentTurns: 0, autoSummary: true, summaryInterval: 1 });
  previousTurn(history, input, 1);
  await run(() => { chat.cancel(1, input); return answerStream("취소"); });
  assert.equal(requests.length, 1);
  assert.equal(events.at(-1).reason, "cancelled");
  assert.equal(history.summary(projectId, input.sessionId), undefined);
});

test("직접 고른 작품 자료는 현재 질문에만 포함하고 대화에는 표시 정보만 남긴다", async (t) => {
  const { projectId, prompt, situation, lorebook, input, run, history, requests } = conversation(t, "responses");
  input.editor = { projectId, kind: "prompt", id: prompt.id, title: "수정본", content: "전송 시점 원문", selection: null };
  input.references = [
    { projectId, kind: "work" }, { projectId, kind: "prompt", id: prompt.id, title: "예전 제목" },
    { projectId, kind: "lorebook", id: lorebook.id }, { projectId, kind: "situation", id: situation.id },
    { projectId, kind: "asset" }
  ];
  const answer = () => stream({ type: "response.output_text.delta", delta: "완료" }, completed());
  await run(answer);
  const first = requests[0].input.at(-1).content;
  for (const text of ["바닷가 도시", "전송 시점 원문", "밤의 등대", "항해사 등장", "선착장", "L02", "sunny"]) assert.ok(first.includes(text));
  assert.doesNotMatch(first, /예전 제목|Luna|private|savedPath|relativePath|sourceName|등대.png|data:image/);
  assert.ok(requests[0].tools.length);
  const saved = history.restore(projectId).messages[0];
  assert.equal(saved.content, input.prompt);
  assert.equal(saved.references.length, 5);
  assert.deepEqual(saved.references[1], { kind: "prompt", id: prompt.id, title: "수정본" });
  assert.doesNotMatch(JSON.stringify(saved), /전송 시점 원문|밤의 등대|private/);
  input.requestId = "r2";
  input.references = [];
  await run(answer);
  assert.doesNotMatch(JSON.stringify(requests[1].input), /전송 시점 원문|밤의 등대|등대.png|선착장|L02/);
});

test("선택한 텍스트만 보낼 때는 다른 편집 내용과 자동 조회 도구를 보내지 않는다", async (t) => {
  const { projectId, input, run, requests, history, prompt } = conversation(t, "responses");
  input.editor = { projectId, kind: "prompt", id: prompt.id, content: "추가 후 수정", selection: null };
  input.references = [{ projectId, kind: "selection", source: "prompt", id: prompt.id, text: "원래 선택문" }];
  await run(() => stream({ type: "response.output_text.delta", delta: "완료" }, completed()));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].instructions, history.preferences().current.commonPrompt);
  assert.equal(requests[0].tools, undefined);
  assert.match(requests[0].input[0].content, /원래 선택문/);
  assert.doesNotMatch(JSON.stringify(requests[0]), /추가 후 수정|Luna/);
  const saved = history.restore(projectId).messages[0];
  assert.equal(saved.references[0].source, "prompt");
  assert.doesNotMatch(JSON.stringify(saved), /원래 선택문/);
});

test("다른 프로젝트나 이미 삭제된 자료는 메시지 저장과 API 요청 전에 거부한다", async (t) => {
  const { projectId, other, foreign, input, run, requests, history, events } = conversation(t, "responses");
  for (const ref of [
    { projectId: other, kind: "work" }, { projectId, kind: "prompt", id: foreign.id },
    { projectId, kind: "selection", source: "prompt", id: foreign.id, text: "비공개" },
    { projectId, kind: "asset", id: "removed" }
  ]) {
    input.references = [ref];
    await run(() => assert.fail("외부 요청 발생"));
    assert.equal(events.at(-1).type, "failed");
  }
  assert.equal(requests.length, 0);
  assert.equal(history.conversation(projectId, input.sessionId).messages.length, 0);
});

test("추가 조회를 끄면 2차 요청에 원래 질문, 참고 자료, 호출과 결과만 유지하고 도구 명세를 빼고 답변한다", async (t) => {
  const { history, input, run, requests, events, projectId, prompt } = conversation(t, "responses");
  const settings = history.savePreferences({ ...history.preferences().defaults, commonPrompt: "공통", systemPrompt: "어떤 자료가 필요한가",
    answerPrompt: "결과로 답변", allowFollowupTools: false });
  previousTurn(history, input, 1);
  input.references = [{ projectId, kind: "prompt", id: prompt.id }];
  await run((n) => n === 1 ? stream(completed([responsesCall("c1", "get_work", {})])) : answerStream("완료"));
  assert.equal(events.at(-1).reason, "complete");
  assert.equal(requests.length, 2);
  const [first, second] = requests;
  assert.equal(first.instructions, settings.commonPrompt + "\n" + settings.systemPrompt);
  assert.equal(second.instructions, settings.commonPrompt + "\n" + settings.answerPrompt);
  assert.ok(first.tools.length);
  assert.equal(second.tools, undefined);
  assert.equal(first.input.length, 3);
  assert.match(first.input.at(-1).content, /항해사 Luna/);
  assert.deepEqual(second.input.slice(0, first.input.length), first.input);
  assert.equal(second.input.at(-2).name, "get_work");
  assert.equal(second.input.at(-1).call_id, "c1");
  assert.equal(JSON.parse(second.input.at(-1).output).introduction, "바닷가 도시");
  const preview = JSON.parse(previewRequest(settings, "responses", "toolResult", true)).body;
  assert.equal(preview.instructions, second.instructions);
  assert.equal(preview.tools, undefined);
  assert.match(preview.input.at(-3).content, /주인공/);
  assert.equal(preview.input.at(-1).type, "function_call_output");
});

test("작품 정보, 문서, 편집본과 선택문은 전체 길이를 그대로 읽고 목록과 검색에는 건수 제한이 없다", (t) => {
  const { store, projectId, prompt, lorebook, situation, tools } = fixture(t, false);
  const content = "첫 문장\n" + "원문🌙".repeat(6000) + "\n마지막 문장";
  store.saveWork(projectId, content, [], "ALL", "SAFE");
  store.savePrompt({ ...prompt, content });
  store.saveLorebook({ ...lorebook, content });
  store.saveSituation({ ...situation, content });
  assert.equal(read(tools, "get_work").introduction, content);
  for (const [kind, entry] of [["prompt", prompt], ["situation", situation], ["lorebook", lorebook]]) {
    assert.equal(read(tools, "get_" + kind, { id: entry.id }).content, content);
  }
  const draft = { projectId, kind: "prompt", id: prompt.id, title: "초안", content: "앞" + content + "뒤",
    selection: { start: 1, end: content.length + 1 } };
  const editor = new ProjectReadTools(store, projectId, draft);
  assert.equal(read(editor, "get_selection").text, content);
  assert.equal(read(editor, "get_current_editor").content, draft.content);
  for (let i = 0; i < 60; i++) store.savePrompt({ ...store.createPrompt(projectId), title: "목록 검사 " + i });
  assert.equal(read(tools, "list_prompts").items.length, 61);
  assert.equal(read(tools, "search_entries", { query: "목록 검사" }).items.length, 60);
  for (const def of tools.definitions) {
    for (const key of ["length", "offset", "limit"]) assert.equal(Object.hasOwn(def.parameters.properties, key), false);
  }
});

test("모의 도구 요청에서도 긴 메인 프롬프트의 마지막 문장까지 답변 요청에 전달한다", async (t) => {
  const { input, run, requests, projectId, prompt } = conversation(t, "responses");
  const content = "메인 프롬프트".repeat(5000) + "마지막 설정";
  input.editor = { projectId, kind: "prompt", id: prompt.id, title: "메인", content, selection: null };
  await run((n) => n === 1 ? stream(completed([responsesCall("c1", "get_prompt", { id: prompt.id })])) : answerStream("완료"));
  assert.equal(JSON.parse(requests[1].input.at(-1).output).content, content);
});

test("추가 조회를 끈 상태에서 모델이 요청한 두 번째 도구는 실행하지 않는다", async (t) => {
  const { history, run, requests, events } = conversation(t, "responses");
  history.savePreferences({ ...history.preferences().defaults, allowFollowupTools: false });
  await run((n) => stream(completed([responsesCall("c" + n, "get_work", {})])));
  assert.equal(requests.length, 2);
  assert.equal(events.filter((event) => event.type === "tool-start").length, 1);
  assert.equal(events.at(-1).type, "failed");
});

test("Astra는 조회와 답변의 도구·입력 앞부분을 그대로 유지하고 단계 지침만 교체한다", async (t) => {
  const { run, history, projectId, input, requests } = conversation(t, "responses");
  input.modelId = "gpt-6.3-astra";
  previousTurn(history, input, 1);
  const settings = history.preferences().current;
  await run((n) => {
    const end = completed(n === 1 ? [responsesCall("c1", "get_work", {})] : [], {
      input_tokens: n === 1 ? 2000 : 2300, output_tokens: 30,
      input_tokens_details: { cached_tokens: n === 1 ? 0 : 2000, cache_write_tokens: n === 1 ? 1900 : 250 }
    });
    return n === 1 ? stream(end) : stream({ type: "response.output_text.delta", delta: "항구" }, end);
  });
  const [first, second] = requests;
  assert.deepEqual(first.input[0], { role: "developer", content: settings.commonPrompt });
  assert.equal(first.input.at(-1).content, input.prompt);
  assert.equal(first.instructions, settings.systemPrompt);
  assert.equal(second.instructions, settings.answerPrompt);
  assert.deepEqual(second.input.slice(0, first.input.length), first.input);
  assert.deepEqual(second.tools, first.tools);
  assert.equal(second.input.at(-1).type, "function_call_output");
  const saved = history.restore(projectId).messages.at(-1);
  assert.deepEqual(saved.usage, { inputTokens: 4300, cachedInputTokens: 2000, cacheWriteTokens: 2150, outputTokens: 60 });
  assert.equal(saved.callUsage[0].cachedInputTokens, 0);
  assert.equal(saved.callUsage[1].cacheWriteTokens, 250);
  const usage = history.usage(projectId, input.sessionId).find((row) => row.modelId === input.modelId);
  assert.equal(usage.cachedInputTokens, 2000);
  assert.equal(usage.cacheWriteTokens, 2150);
  const sample = (mode) => JSON.parse(previewRequest(settings, "responses-gpt62", mode)).body;
  assert.deepEqual(sample("toolResult").input[0], first.input[0]);
  assert.equal(sample("noTools").instructions, undefined);
  assert.equal(sample("summary").input[0].content, settings.summaryPrompt);
  assert.equal(sample("decision").input[0].content, settings.decisionPrompt);
  input.requestId = "r2";
  await run(() => answerStream("다음"));
  assert.deepEqual(requests[2].input.slice(0, first.input.length), first.input);
  assert.doesNotMatch(JSON.stringify(requests[2]), /cachedInputTokens|cacheWriteTokens/);
});

test("사용자 지정 Responses는 같은 모델 이름이라도 지침 형식을 유지한다", async (t) => {
  const { run, requests, input, connection, history } = conversation(t, "responses");
  connection.profile.providerId = "custom-responses";
  input.modelId = "gpt-6.3-astra";
  await run(() => answerStream("다음"));
  const settings = history.preferences().current;
  assert.equal(requests[0].instructions, settings.commonPrompt + "\n" + settings.systemPrompt);
  assert.equal(requests[0].input[0].role, "user");
});

test("Claude 캐시는 선택 시 고정 지침까지만 지정하고 분할 수신한 토큰을 한 번만 더한다", async (t) => {
  const { run, history, projectId, requests } = conversation(t, "messages");
  const defaults = history.preferences().current;
  assert.equal(defaults.claudePromptCache, false);
  assert.doesNotMatch(previewRequest(defaults, "messages", "chat"), /cache_control/);
  const settings = history.savePreferences({ ...defaults, claudePromptCache: true });
  const usage = { input_tokens: 12, cache_read_input_tokens: 2560, cache_creation_input_tokens: 100 };
  await run(() => stream(
    { type: "message_start", message: { usage } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "항구" } },
    { type: "message_delta", usage: { ...usage, output_tokens: 3 } },
    { type: "message_delta", usage: { output_tokens: 6 } }, { type: "message_stop" }
  ));
  assert.deepEqual(requests[0].system, [
    { type: "text", text: settings.commonPrompt, cache_control: { type: "ephemeral" } },
    { type: "text", text: settings.systemPrompt }
  ]);
  const preview = (mode, options = settings) => JSON.parse(previewRequest(options, "messages", mode)).body;
  assert.deepEqual(preview("toolResult").system[0], requests[0].system[0]);
  assert.equal(preview("chat", { ...settings, commonPrompt: "" }).tools.at(-1).cache_control.type, "ephemeral");
  assert.doesNotMatch(previewRequest(settings, "chat", "chat"), /cache_control/);
  assert.deepEqual(history.restore(projectId).messages.at(-1).usage,
    { inputTokens: 2672, cachedInputTokens: 2560, cacheWriteTokens: 100, outputTokens: 6 });
});

test("Chat Completions와 DeepSeek의 캐시 읽기는 전체 입력에 이미 포함된다", async (t) => {
  for (const fields of [{ prompt_tokens_details: { cached_tokens: 40 } }, { prompt_cache_hit_tokens: 40 }]) {
    const { run, history, projectId } = conversation(t, "chat");
    await run(() => stream({ choices: [{ delta: { content: "항구" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 90, completion_tokens: 5, ...fields } }));
    assert.deepEqual(history.restore(projectId).messages.at(-1).usage,
      { inputTokens: 90, cachedInputTokens: 40, outputTokens: 5 });
  }
});

test("도구와 답변의 토큰을 건별로 보관하고 출력에 추론 토큰을 중복 합산하지 않는다", async (t) => {
  const { run, events, history, projectId, input, requests } = conversation(t, "responses");
  const content = "## 항구\n\n**등대**와 `바다`";
  await run((n) => {
    const end = completed(n === 1 ? [responsesCall("c1", "get_work", {})] : []);
    end.response.usage = {
      input_tokens: n * 12, output_tokens: n * 5, output_tokens_details: { reasoning_tokens: n - 1 }
    };
    return n === 1 ? stream(end) : stream({ type: "response.output_text.delta", delta: content }, end);
  });
  const saved = history.restore(projectId).messages.at(-1);
  assert.equal(saved.content, content);
  assert.equal(saved.modelCalls, 2);
  assert.deepEqual(saved.callUsage, [
    { stage: "tools", historyTurns: 0, inputTokens: 12, outputTokens: 5, reasoningTokens: 0 },
    { stage: "answer", historyTurns: 0, inputTokens: 24, outputTokens: 10, reasoningTokens: 1 }
  ]);
  assert.deepEqual(events.find((e) => e.message?.role === "assistant").message.callUsage, saved.callUsage);
  assert.deepEqual(saved.usage, { inputTokens: 36, outputTokens: 15, reasoningTokens: 1 });
  input.requestId = "r2";
  await run(() => answerStream("다음"));
  assert.doesNotMatch(JSON.stringify(requests[2]), /callUsage|reasoningTokens/);
});

test("Responses는 검색 후 초안을 읽고 호출 ID, 추론 항목과 사용량을 유지한다", async (t) => {
  const { input, run, requests, events, history, projectId, prompt } = conversation(t, "responses");
  history.savePreferences({ ...history.preferences().defaults, commonPrompt: "", systemPrompt: "첫 요청", answerPrompt: "조회 후 요청" });
  input.editor = { projectId, kind: "prompt", id: prompt.id, title: "주인공", content: "항해사 미공개 초안", selection: null };
  const reasoning = { type: "reasoning", id: "rs", encrypted_content: "encrypted-state", summary: [] };
  await run((n) => {
    if (n === 1) return stream(
      { type: "response.output_item.done", output_index: 0, item: reasoning },
      { type: "response.output_item.added", output_index: 1, item: { ...responsesCall("c1", "search_entries", {}), arguments: "" } },
      { type: "response.function_call_arguments.delta", output_index: 1, delta: '{"query":' },
      { type: "response.function_call_arguments.delta", output_index: 1, delta: '"항해사"}' }, completed()
    );
    if (n === 2) {
      const search = JSON.parse(requests[1].input.at(-1).output);
      return stream(completed([responsesCall("c2", "get_prompt", { id: search.items[0].id })],
        { input_tokens: 18, output_tokens: 3 }));
    }
    return stream({ type: "response.output_text.delta", delta: "확인 완료" },
      completed([], { input_tokens: 27, output_tokens: 9 }));
  });
  assert.equal(events.at(-1).reason, "complete");
  assert.equal(requests.length, 3);
  assert.deepEqual(requests.map((request) => request.instructions), ["첫 요청", "조회 후 요청", "조회 후 요청"]);
  assert.deepEqual(requests[2].tools, requests[0].tools);
  assert.equal(requests[0].tools.length, 11);
  assert.equal(requests[0].tools[0].strict, false);
  assert.doesNotMatch(JSON.stringify(requests[0]), /미공개/);
  assert.deepEqual(requests[1].input[1], reasoning);
  const results = requests[2].input.filter((item) => item.type === "function_call_output");
  assert.deepEqual(results.map((item) => item.call_id), ["c1", "c2"]);
  assert.equal(JSON.parse(results[1].output).content, "항해사 미공개 초안");
  assert.deepEqual(events.filter((e) => e.type.startsWith("tool-")).map((e) => e.type),
    ["tool-start", "tool-end", "tool-start", "tool-end"]);
  const saved = history.restore(projectId).messages;
  assert.deepEqual(saved.map((m) => m.content), [input.prompt, "확인 완료"]);
  assert.equal(saved[1].lookups[0].query, "항해사");
  assert.equal(saved[1].lookups[0].count, 3);
  assert.equal(saved[1].lookups[1].id, prompt.id);
  assert.deepEqual(saved[1].usage, { inputTokens: 55, outputTokens: 14 });
  assert.deepEqual(saved[1].callUsage, [
    { stage: "tools", historyTurns: 0, inputTokens: 10, outputTokens: 2 },
    { stage: "tools", historyTurns: 0, inputTokens: 18, outputTokens: 3 },
    { stage: "answer", historyTurns: 0, inputTokens: 27, outputTokens: 9 }
  ]);
  assert.equal(history.usage(projectId, input.sessionId)[0].calls, 3);
  assert.doesNotMatch(JSON.stringify([saved, events]), /미공개|encrypted-state/);
  input.requestId = "r2";
  await run(() => stream({ type: "response.output_text.delta", delta: "다음 답변" }, completed()));
  assert.doesNotMatch(JSON.stringify(requests[3].input), /미공개|encrypted-state|function_call/);
});

test("Claude는 여러 요청에 대한 결과를 한 user 메시지에 담고 허용되지 않은 요청을 거부한다", async (t) => {
  const { run, requests, events, foreign, projectId, history } = conversation(t, "messages");
  history.savePreferences({ ...history.preferences().defaults, commonPrompt: "", systemPrompt: "조회 판단", answerPrompt: "결과 분석" });
  const block = (index, name, args) => [
    { type: "content_block_start", index, content_block: { type: "tool_use", id: "id" + index, name, input: {} } },
    { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: args.slice(0, 1) } },
    { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: args.slice(1) } },
    { type: "content_block_stop", index }
  ];
  await run((n) => n === 1 ? stream(
    ...block(0, "get_work", "{}"), ...block(1, "get_prompt", JSON.stringify({ id: foreign.id })),
    ...block(2, "save_work", "{}"), ...block(3, "list_asset_classifications", JSON.stringify({ projectId })),
    { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" }
  ) : stream({ type: "content_block_delta", delta: { type: "text_delta", text: "항구" } }, { type: "message_stop" }));
  assert.equal(events.at(-1).reason, "complete");
  assert.equal(requests[0].tools[0].input_schema.type, "object");
  assert.deepEqual(requests.map((request) => request.system), ["조회 판단", "결과 분석"]);
  const [assistant, user] = requests[1].messages.slice(-2);
  assert.equal(assistant.content[1].input.id, foreign.id);
  assert.equal(user.role, "user");
  assert.deepEqual(user.content.map((item) => item.tool_use_id), ["id0", "id1", "id2", "id3"]);
  assert.deepEqual(user.content.map((item) => item.is_error), [false, true, true, true]);
  assert.equal(JSON.parse(user.content[0].content).projectName, "항구");
  assert.doesNotMatch(JSON.stringify(user), /비공개/);
  assert.deepEqual(history.restore(projectId).messages.at(-1).callUsage, [{ stage: "tools", historyTurns: 0 }, { stage: "answer", historyTurns: 0 }]);
});

test("Chat Completions는 섞여 도착한 호출과 서명을 원래 순서대로 돌려준다", async (t) => {
  const { run, events, requests, history, projectId } = conversation(t, "chat");
  const extra = { google: { thought_signature: "signature-data" } };
  const chunk = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] });
  await run((n) => n === 1 ? stream(
    chunk({ reasoning_content: "transient-state", tool_calls: [
      { index: 0, id: "x", extra_content: extra, function: { name: "get_work", arguments: "{" } },
      { index: 1, id: "y", function: { name: "list_asset_classifications", arguments: '{"query":' } }
    ] }),
    chunk({ tool_calls: [{ index: 1, function: { arguments: '"등대"}' } }, { index: 0, function: { arguments: "}" } }] }),
    chunk({}, "tool_calls")
  ) : stream(chunk({ content: "완료" }, "stop")));
  assert.equal(events.at(-1).reason, "complete");
  assert.equal(requests[0].tools[0].function.name, "get_work");
  const [assistant, x, y] = requests[1].messages.slice(-3);
  assert.deepEqual(assistant.tool_calls[0].extra_content, extra);
  assert.equal(assistant.reasoning_content, "transient-state");
  assert.deepEqual([x.tool_call_id, y.tool_call_id], ["x", "y"]);
  assert.deepEqual(JSON.parse(y.content).items, [{ name: "장소", values: [{ label: "등대", value: "L01" }] }]);
  assert.doesNotMatch(JSON.stringify(history.restore(projectId)), /signature-data|transient-state/);
});

test("중단 시 이미 받은 본문, 도구 이력, 호출별 사용량을 저장하고 다음 문맥에서 제외한다", async (t) => {
  const { input, chat, run, requests, history, projectId } = conversation(t, "responses");
  await run((n) => n === 1 ? stream(completed([responsesCall("work", "get_work", {})])) :
    stream({ usage: { input_tokens: 123 } }, { type: "response.output_text.delta", delta: "부분 답변" },
      { type: "response.output_text.delta", delta: "미수신" }, completed()), (event) => {
      if (event.type === "text-delta") chat.cancel(1, input);
    });
  const partial = history.open(projectId, input.sessionId).messages.at(-1);
  assert.equal(partial.content, "부분 답변");
  assert.equal(partial.cancelled, true);
  assert.equal(partial.lookups[0].name, "get_work");
  assert.deepEqual(partial.callUsage, [
    { stage: "tools", historyTurns: 0, inputTokens: 10, outputTokens: 2 },
    { stage: "cancelled", historyTurns: 0, inputTokens: 123 }
  ]);
  assert.deepEqual(partial.usage, { inputTokens: 133, outputTokens: 2 });
  assert.equal(history.usage(projectId, input.sessionId)[0].inputTokens, 133);
  input.requestId = "r2";
  await run(() => answerStream("정상"));
  assert.equal(requests.at(-1).input.length, 1);
});

test("과거 질문 재생성은 원본 이전 대화와 첨부만 보내고 최신 완성본을 사용하며 삭제해도 다른 메시지는 유지한다", async (t) => {
  const { input, history, projectId, prompt, run, requests } = conversation(t, "responses");
  previousTurn(history, input, 1);
  input.references = [{ projectId, kind: "prompt", id: prompt.id }];
  await run(() => answerStream("원래 답변"));
  previousTurn(history, input, 2);
  const before = history.restore(projectId).messages;
  const question = before[2];
  const settings = history.savePreferences({ ...history.preferences().current, autoSummary: true });
  history.saveSummary(projectId, input.sessionId, { position: 5, content: "나중 대화 요약" }, settings);
  Object.assign(input, { requestId: "retry", regenerateId: question.id, modelId: "another", prompt: "입력 중 초안",
    references: [{ projectId, kind: "work" }] });
  await run(() => answerStream("새 답변"));
  assert.equal(requests[1].model, "another");
  assert.deepEqual(requests[1].input, requests[0].input);
  assert.match(requests[1].input.at(-1).content, /항해사 Luna/);
  const messages = history.restore(projectId).messages;
  assert.deepEqual(messages.map((item) => item.content), ["질문1", "답변1", question.content, "원래 답변", "새 답변", "질문2", "답변2"]);
  assert.deepEqual(messages.map((item) => item.position), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(messages[4].requestId, question.requestId);
  assert.equal(history.summary(projectId, input.sessionId), undefined);
  const answers = () => [...history.completedTurns(projectId, input.sessionId)].map((item) => item.answer);
  assert.deepEqual(answers(), ["답변2", "새 답변", "답변1"]);
  input.requestId = "retry-fail";
  await run(() => Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 }));
  assert.deepEqual(history.restore(projectId).messages, messages);
  const other = history.create(projectId);
  assert.throws(() => history.deleteMessage(projectId, other.id, messages[4].id), /메시지 없음/);
  history.saveSummary(projectId, input.sessionId, { position: 6, content: "기존 요약" }, settings);
  history.deleteMessage(projectId, input.sessionId, messages[4].id);
  assert.equal(history.summary(projectId, input.sessionId), undefined);
  assert.deepEqual(answers(), ["답변2", "원래 답변", "답변1"]);
  history.deleteMessage(projectId, input.sessionId, question.id);
  assert.deepEqual(answers(), ["답변2", "답변1"]);
  assert.equal(history.conversation(projectId, input.sessionId).messages[2].content, "원래 답변");
  await assert.rejects(run(() => assert.fail("삭제된 질문 요청")), /원본 질문 없음/);
});

test("재생성을 중단하면 기존 완성본을 유지하고 새 부분 답변을 함께 남긴다", async (t) => {
  const { input, history, projectId, run, chat } = conversation(t, "responses");
  await run(() => answerStream("완성본"));
  input.regenerateId = history.restore(projectId).messages[0].id;
  input.requestId = "retry";
  await run(() => answerStream("새 초안"), (event) => { if (event.type === "text-delta") chat.cancel(1, input); });
  const messages = history.restore(projectId).messages;
  assert.deepEqual(messages.map((item) => item.content), [input.prompt, "완성본", "새 초안"]);
  assert.equal(messages.at(-1).cancelled, true);
  assert.equal([...history.completedTurns(projectId, input.sessionId)][0].answer, "완성본");
});

test("선택문이 없는 재생성은 전송하지 않고 동일 출처의 선택문을 첨부하면 선택문만 사용한다", async (t) => {
  const { input, history, projectId, run, requests, prompt } = conversation(t, "responses");
  const ref = { projectId, kind: "selection", source: "prompt", id: prompt.id, text: "선택한 범위" };
  input.references = [ref];
  await run(() => answerStream("완료"));
  const original = history.restore(projectId).messages[0];
  assert.doesNotMatch(JSON.stringify(original), /선택한 범위/);
  Object.assign(input, { requestId: "retry", regenerateId: original.id, references: [] });
  await assert.rejects(run(() => assert.fail("참고 자료 누락")), /재첨부/);
  input.references = [{ ...ref, id: "other" }];
  await assert.rejects(run(() => assert.fail("다른 자료")), /재첨부/);
  input.references = [ref, { projectId, kind: "work" }];
  await run(() => answerStream("다른 답변"));
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].input, requests[0].input);
  assert.equal(requests[1].tools, undefined);
});

test("중단, 잘린 인자, 중복 ID, 미완료 스트림에서 조회를 실행하지 않는다", async (t) => {
  const { input, chat, run, events, requests, history, projectId } = conversation(t, "responses");
  const call = responsesCall("one", "get_work", {});
  await run(() => stream(completed([call])), (event) => { if (event.type === "tool-start") chat.cancel(1, input); });
  assert.equal(events.at(-1).reason, "cancelled");
  for (const part of [completed([{ ...call, arguments: "{" }]), completed([call, call]),
    { type: "response.output_item.done", output_index: 0, item: call }]) {
    input.requestId += "x";
    await run(() => stream(part));
    assert.equal(events.at(-1).error.code, "invalid_response");
  }
  assert.equal(requests.length, 4);
  assert.equal(events.some((event) => event.type === "tool-end"), false);
  const answers = history.restore(projectId).messages.filter((item) => item.role === "assistant");
  assert.equal(answers.length, 1);
  assert.equal(answers[0].cancelled, true);
  assert.equal(answers[0].lookups, undefined);
});

test("같은 문서의 별칭, 편집본, 반복 요청은 한 번만 읽고 질문이 바뀌면 다시 읽는다", async (t) => {
  const { store, history, input, prompt, projectId, run, requests, events } = conversation(t, "responses");
  const settings = history.preferences().current;
  settings.toolSpecs.find((spec) => spec.id === "get_prompt").name = "read_character";
  history.savePreferences(settings);
  input.editor = { projectId, kind: "prompt", id: prompt.id, title: "초안", content: "이번 질문 원문", selection: null };
  const original = store.getPrompt.bind(store);
  let reads = 0;
  store.getPrompt = (id) => { reads++; return original(id); };
  const call = (id) => responsesCall(id, "read_character", { id: prompt.id });
  await run((n) => {
    if (n === 1) return stream(completed([call("first"), responsesCall("editor", "get_current_editor", {})]));
    if (n === 2) return stream(completed([call("again")]));
    return answerStream("완료");
  });
  assert.equal(reads, 1);
  assert.equal(events.at(-1).reason, "complete");
  assert.equal(requests.length, 3);
  assert.equal(requests[2].tools, undefined);
  const outputs = requests[2].input.filter((item) => item.type === "function_call_output");
  assert.deepEqual(outputs.map((item) => item.call_id), ["first", "editor", "again"]);
  assert.equal(JSON.parse(outputs[0].output).content, input.editor.content);
  for (const result of outputs.slice(1)) assert.deepEqual(JSON.parse(result.output), { alreadyProvided: "도구 결과 first" });
  assert.equal(events.filter((event) => event.type === "tool-start").length, 1);
  assert.equal(history.restore(projectId).messages.at(-1).lookups.length, 1);
  input.requestId = "r2";
  input.editor.content = "수정한 원문";
  await run((n) => n === 4 ? stream(completed([call("next")])) : answerStream("다음"));
  assert.equal(reads, 2);
  assert.equal(JSON.parse(requests[4].input.at(-1).output).content, "수정한 원문");
});

test("첨부 자료와 판단 모델이 제공한 원문은 답변 모델의 추가 조회에 중복 전송하지 않는다", async (t) => {
  const { history, input, profiles, projectId, prompt, run, requests } = conversation(t, "responses");
  profiles.roleModels = () => ({ decision: { modelId: "judge" }, summary: null });
  const ref = { projectId, kind: "prompt", id: prompt.id };
  input.references = [ref, ref];
  await run((n) => {
    if (n === 1) return stream(completed([responsesCall("private-id", "get_work", {})]));
    if (n === 2) return stream(completed([
      responsesCall("doc", "get_prompt", { id: prompt.id }), responsesCall("work", "get_work", {}),
      responsesCall("new", "list_situations", {})
    ]));
    return answerStream("완료");
  });
  const data = requests[2].input;
  const text = JSON.stringify(data);
  assert.equal(text.split("항해사 Luna").length, 2);
  assert.equal(text.split("바닷가 도시").length, 2);
  assert.doesNotMatch(text, /private-id/);
  assert.equal(JSON.parse(data.at(-3).output).alreadyProvided, "참고 자료[0]");
  assert.equal(JSON.parse(data.at(-2).output).alreadyProvided, "작품 조회 결과[0]");
  assert.equal(JSON.parse(data.at(-1).output).items.length, 1);
  assert.ok(requests[2].tools.length);
  const messages = history.restore(projectId).messages;
  assert.equal(messages[0].references.length, 1);
  assert.deepEqual(messages[1].lookups.map((item) => item.name), ["get_work", "list_situations"]);
});

test("동일한 검색은 합치되 다른 검색 범위, 전체와 미분류, 실패 후 재시도는 구분한다", async (t) => {
  const { run, requests, events } = conversation(t, "responses");
  await run((n) => n === 1 ? stream(completed([
    responsesCall("a", "search_entries", { query: " Luna ", kind: "prompt" }),
    responsesCall("b", "search_entries", { kind: "prompt", query: "luna" }),
    responsesCall("c", "search_entries", { query: "luna" }),
    responsesCall("d", "list_prompts", {}),
    responsesCall("e", "list_prompts", { folderId: "" }),
    responsesCall("f", "get_prompt", { id: "missing" }),
    responsesCall("g", "get_prompt", { id: "missing" })
  ])) : answerStream("완료"));
  const results = requests[1].input.filter((item) => item.type === "function_call_output").map((item) => JSON.parse(item.output));
  assert.equal(results[1].alreadyProvided, "도구 결과 a");
  for (const index of [0, 2, 3, 4]) assert.ok(Array.isArray(results[index].items));
  assert.equal(results[5].error, "문서 없음");
  assert.equal(results[6].error, "문서 없음");
  assert.equal(events.filter((event) => event.type === "tool-end").length, 6);
});

test("서로 다른 연속 조회와 한 번에 너무 많은 조회 요청을 제한한다", async (t) => {
  const { run, requests, events, input } = conversation(t, "responses");
  const batch = (n) => Array.from({ length: n }, (_, i) => responsesCall("id" + i, "get_work", {}));
  await run(() => stream(completed(batch(17))));
  assert.equal(events.at(-1).error.code, "request_limit");
  assert.equal(events.some((event) => event.type === "tool-start"), false);
  input.requestId = "r2";
  await run((n) => stream(completed([responsesCall("q" + n, "search_entries", { query: "검색" + n })])));
  assert.equal(requests.length, 10);
  assert.equal(events.filter((event) => event.type === "tool-end").length, 8);
  assert.equal(events.at(-1).error.code, "request_limit");
});

test("도구 미지원이 확인되면 같은 프로필 버전과 모델은 다음 질문부터 한 번에 답변한다", async (t) => {
  const { run, requests, events, input, projectId, prompt, history, connection } = conversation(t, "chat");
  history.savePreferences({ ...history.preferences().defaults, commonPrompt: "공통 지침", systemPrompt: "조회 판단" });
  input.editor = { projectId, kind: "prompt", id: prompt.id, title: "원고", content: "미전송 초안", selection: null };
  await run((n) => n === 1 ? Response.json({ error: "model does not support tools" }, { status: 400 }) :
    stream({ choices: [{ delta: { content: "일반 대화" }, finish_reason: "stop" }] }));
  assert.equal(requests.length, 2);
  assert.equal(requests[0].tools.length, 11);
  assert.equal(requests[1].tools, undefined);
  assert.deepEqual(requests[0].messages[0], { role: "system", content: "공통 지침\n조회 판단" });
  assert.equal(requests[1].messages[0].content, "공통 지침");
  assert.doesNotMatch(JSON.stringify(requests), /미전송 초안/);
  assert.equal(events.at(-1).reason, "complete");
  assert.deepEqual(history.restore(projectId).messages.at(-1).callUsage, [{ stage: "tools_unsupported", historyTurns: 0 }, { stage: "answer", historyTurns: 0 }]);
  input.requestId = "r2";
  const answer = () => stream({ choices: [{ delta: { content: "다음 답변" }, finish_reason: "stop" }] });
  await run(answer);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].tools, undefined);
  assert.equal(requests[2].messages[0].content, "공통 지침");
  assert.equal(history.restore(projectId).messages.at(-1).modelCalls, 1);
  input.requestId = "r3";
  input.modelId = "another";
  await run(answer);
  assert.equal(requests[3].tools.length, 11);
  input.requestId = "r4";
  input.modelId = "test";
  connection.profile.revision = "new";
  await run(answer);
  assert.equal(requests[4].tools.length, 11);
});

test("도구 명세 오류에는 재시도하거나 도구를 비활성화하지 않는다", async (t) => {
  const { run, requests, events, input } = conversation(t, "chat");
  await run(() => Response.json({ error: { param: "tools", code: "invalid_schema" } }, { status: 400 }));
  assert.equal(requests.length, 1);
  assert.equal(events.at(-1).type, "failed");
  assert.match(events.at(-1).error.message, /invalid_schema/);
  input.requestId = "r2";
  await run(() => stream({ choices: [{ delta: { content: "완료" }, finish_reason: "stop" }] }));
  assert.equal(requests[1].tools.length, 11);
});

test("도구 인자 생성 중 출력 한도에 도달하면 조회하지 않는다", async (t) => {
  const { run, requests, events } = conversation(t, "chat");
  await run(() => stream({ choices: [{ delta: { tool_calls: [
    { index: 0, id: "id", function: { name: "get_work", arguments: "{" } }
  ] }, finish_reason: "length" }] }));
  assert.equal(requests.length, 1);
  assert.equal(events.at(-1).reason, "output_limit");
  assert.equal(events.some((event) => event.type === "tool-start"), false);
});
