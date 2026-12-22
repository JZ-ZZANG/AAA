const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { AgentStore } = require("../electron/agent/store.cts");
const { AgentProfiles } = require("../electron/agent/profiles.cts");
const { AgentChat, generate } = require("../electron/agent/chat.cts");
const { addressError, modelError } = require("../src/renderer/features/agent/profileValidation.ts");

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES ('p')");
  const history = new AgentStore(db, ":memory:");
  const vault = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (key) => Buffer.from(key).reverse(),
    decryptStringAsync: async (data) => ({ result: Buffer.from(data).reverse().toString() })
  };
  const requests = [];
  const models = ["gpt-4.1", "gpt-5", "text-embedding-3-small", "gpt-image-1"];
  const profiles = new AgentProfiles(db, vault, async (url, init) => {
    requests.push({ url: url.href, ...init });
    if (init.headers.Authorization === "Bearer expired") return new Response(null, { status: 401 });
    return Response.json({ data: models.map((id) => ({ id })) });
  });
  return { db, profiles, requests, models, history, vault };
}

function profile(name, apiKey = "private-key") {
  return {
    name, apiKey, providerId: "openai", baseUrl: "https://ignored.invalid",
    models: ["gpt-4.1", "gpt-5"].map((id) => ({ id, enabled: true, options: { maxOutputTokens: 1000 } }))
  };
}

function stream(...events) {
  const bytes = Buffer.from(events.map((event) => "data: " + JSON.stringify(event) + "\r\n\r\n").join(""));
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3));
      controller.close();
    }
  }));
}

test("설정 백업은 프롬프트, 도구, 모델 설정만 옮기고 키와 대화는 제외한다", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  const input = profile("집필", "private-key");
  input.models[1].options.reasoningLevel = "high";
  const saved = await source.profiles.save(input, false);
  source.profiles.setDefaultModel(saved.id, "gpt-5");
  source.profiles.setRoleModel("decision", { profileId: saved.id, modelId: "gpt-4.1" });
  source.profiles.setRoleModel("summary", { profileId: saved.id, modelId: "gpt-5" });
  const prefs = source.history.preferences().current;
  prefs.commonPrompt = "문체 유지";
  prefs.systemPrompt = "작품 확인";
  prefs.toolSpecs[0].description = "작품 정보 불러오기";
  prefs.autoSummary = true;
  prefs.summaryInterval = 4;
  prefs.claudePromptCache = true;
  source.history.savePreferences(prefs);
  const session = source.history.create("p", "비공개 대화");
  source.history.appendMessage({ projectId: "p", sessionId: session.id, requestId: "r" }, { role: "user", content: "비공개 질문" });
  source.vault.decryptStringAsync = async () => assert.fail("백업 중 복호화");
  const json = JSON.stringify(source.history.backupSettings(source.profiles));
  assert.doesNotMatch(json, /private-key|yek-etavirp|apiKey|secret|hasKey|revision|비공개/);
  const backup = JSON.parse(json);
  Object.assign(backup.profiles[0], { apiKey: "injected", hasKey: true, secret: "injected" });
  target.history.restoreSettings(target.profiles, backup);
  const { profiles, defaultModel, roleModels } = target.profiles.list();
  assert.equal(target.requests.length, 0);
  assert.deepEqual(target.history.preferences().current, prefs);
  assert.deepEqual(profiles[0].models, saved.models);
  assert.equal(profiles[0].hasKey, false);
  assert.notEqual(profiles[0].revision, saved.revision);
  assert.deepEqual(defaultModel, { profileId: saved.id, modelId: "gpt-5" });
  assert.equal(roleModels.decision.modelId, "gpt-4.1");
  assert.equal(roleModels.summary.profileId, saved.id);
  assert.equal(target.db.prepare("SELECT secret FROM agent.connection_profiles").get().secret, null);
  await assert.rejects(target.profiles.connection(saved.id, profiles[0].revision, "gpt-5"), /API 키 누락/);
  const keyed = await target.profiles.save({ ...profiles[0], apiKey: "new-key" }, false);
  assert.deepEqual(keyed.models, saved.models);
  assert.equal(target.profiles.list().roleModels.summary.modelId, "gpt-5");
});

test("같은 프로필 복구 시 현재 키와 다른 프로필은 유지하고 주소 바꿔치기는 거부한다", async (t) => {
  const { history, profiles, requests } = fixture(t);
  const original = await profiles.save({ ...profile("원본"), providerId: "custom", baseUrl: "https://example.invalid/v1" }, false);
  const backup = JSON.parse(JSON.stringify(history.backupSettings(profiles)));
  await profiles.save({ ...original, name: "수정", apiKey: "changed-key" }, false);
  await profiles.save(profile("추가"), false);
  history.restoreSettings(profiles, backup);
  history.restoreSettings(profiles, backup);
  const restored = profiles.list().profiles;
  assert.deepEqual(restored.map((item) => item.name), ["원본", "추가"]);
  assert.equal(restored[0].hasKey, true);
  const current = await profiles.connection(original.id, restored[0].revision, "gpt-5");
  assert.equal(current.headers.Authorization, "Bearer changed-key");
  backup.profiles[0].baseUrl = "https://other.invalid/v1";
  assert.throws(() => history.restoreSettings(profiles, backup), /주소 불일치/);
  assert.deepEqual(profiles.list().profiles, restored);
  assert.equal(requests.length, 3);
});

test("새 사용자 지정 원격 주소는 프로필에서 확인한 후에 사용한다", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  await source.profiles.save({ ...profile("호환", ""), providerId: "custom", baseUrl: "https://example.invalid/v1" }, false);
  target.history.restoreSettings(target.profiles, source.history.backupSettings(source.profiles));
  const [restored] = target.profiles.list().profiles;
  assert.equal(restored.needsAddressReview, true);
  await assert.rejects(target.profiles.connection(restored.id, restored.revision, "gpt-5"), /주소 확인/);
  await assert.rejects(target.profiles.save(restored, true), /주소 확인/);
  const checked = await target.profiles.save({ ...restored, addressReviewed: true }, false);
  assert.equal((await target.profiles.connection(checked.id, checked.revision, "gpt-5")).baseUrl, checked.baseUrl);
  assert.equal(target.requests.length, 0);
});

test("같은 모델을 쓰는 여러 프로필 중 하나만 기본 모델로 저장한다", async (t) => {
  const { db, vault, profiles, requests } = fixture(t);
  const first = await profiles.save(profile("A"), false);
  const second = await profiles.save(profile("B"), false);
  assert.equal(profiles.list().defaultModel, null);
  profiles.setDefaultModel(first.id, "gpt-5");
  profiles.setDefaultModel(second.id, "gpt-5");
  assert.throws(() => profiles.setDefaultModel(first.id, "unknown"), /미등록/);
  await profiles.save({ ...second, name: "B2" }, false);
  const reopened = new AgentProfiles(db, vault);
  assert.deepEqual(reopened.list().defaultModel, { profileId: second.id, modelId: "gpt-5" });
  assert.equal(requests.length, 2);
  reopened.remove(first.id);
  assert.equal(reopened.list().defaultModel.profileId, second.id);
  reopened.remove(second.id);
  assert.equal(reopened.list().defaultModel, null);
});

test("기본 모델 미설정은 프로필과 활성 모델을 유지하고 다시 열어도 적용된다", async (t) => {
  const { db, vault, profiles, requests } = fixture(t);
  const saved = await profiles.save(profile("A"), false);
  profiles.setDefaultModel(saved.id, "gpt-5");
  profiles.clearDefaultModel();
  const reopened = new AgentProfiles(db, vault);
  assert.equal(reopened.list().defaultModel, null);
  assert.deepEqual(reopened.list().profiles, [saved]);
  reopened.setDefaultModel(saved.id, "gpt-4.1");
  assert.deepEqual(reopened.list().defaultModel, { profileId: saved.id, modelId: "gpt-4.1" });
  assert.equal(requests.length, 1);
});

test("판단과 요약에 같은 모델을 지정해도 각 역할을 독립적으로 저장하고 해제한다", async (t) => {
  const { profiles, db, vault } = fixture(t);
  const a = await profiles.save(profile("기본"), false);
  const b = await profiles.save(profile("보조"), false);
  const choice = { profileId: b.id, modelId: "gpt-5" };
  profiles.setDefaultModel(a.id, "gpt-5");
  profiles.setRoleModel("summary", choice);
  profiles.setRoleModel("decision", choice);
  const reopened = new AgentProfiles(db, vault);
  const { roleModels, defaultModel } = reopened.list();
  assert.deepEqual(roleModels.decision, { ...choice, revision: b.revision });
  assert.deepEqual(roleModels.summary, roleModels.decision);
  assert.equal(defaultModel.profileId, a.id);
  reopened.setRoleModel("summary", null);
  assert.equal(reopened.list().roleModels.summary, null);
  assert.equal(reopened.list().roleModels.decision.modelId, "gpt-5");
  const updated = await reopened.save({ ...b, models: b.models.map((m) => ({ ...m, enabled: m.id !== "gpt-5" })) }, false);
  assert.equal(reopened.list().roleModels.decision, null);
  assert.throws(() => reopened.setRoleModel("summary", choice), /비활성화/);
  assert.throws(() => reopened.setRoleModel("invalid", null), /역할/);
  reopened.setRoleModel("decision", { profileId: updated.id, modelId: "gpt-4.1" });
  reopened.remove(b.id);
  assert.deepEqual(reopened.list().roleModels, { decision: null, summary: null });
  assert.equal(reopened.list().defaultModel.profileId, a.id);
});

test("사용을 해제하거나 갱신한 목록에서 사라진 기본 모델은 선택을 해제한다", async (t) => {
  const { profiles, models } = fixture(t);
  const saved = await profiles.save(profile("A"), false);
  profiles.setDefaultModel(saved.id, "gpt-5");
  const updated = await profiles.save({
    ...saved, models: saved.models.map((item) => ({ ...item, enabled: item.id !== "gpt-5" }))
  }, false);
  assert.equal(profiles.list().defaultModel, null);
  assert.throws(() => profiles.setDefaultModel(saved.id, "gpt-5"), /비활성화/);
  profiles.setDefaultModel(saved.id, "gpt-4.1");
  models.splice(models.indexOf("gpt-4.1"), 1);
  await profiles.save(updated, true);
  assert.equal(profiles.list().defaultModel, null);
});

test("설정 입력과 저장 시 허용 범위를 벗어난 값은 조회 전에 차단한다", async (t) => {
  const { profiles, requests } = fixture(t);
  const preset = { editableUrl: true, local: true };
  assert.equal(addressError(preset, "http://localhost:11434/v1"), "");
  assert.match(addressError(preset, "https://example.org/v1"), /로컬/);
  assert.match(addressError({ editableUrl: true }, "http://example.org"), /HTTPS/);
  assert.match(addressError({ editableUrl: true }, "https://user:pass@example.org"), /인증 정보/);
  for (const options of [{}, { temperature: 0, maxOutputTokens: 16 }, { temperature: 0.75 }, { temperature: 2 }]) {
    assert.equal(modelError({ temperature: true, options }, 16), "");
  }
  for (const [options, reason] of [
    [{ temperature: 2.1 }, /Temperature 설정 범위 초과/],
    [{ temperature: -1 }, /Temperature 설정 범위 초과/],
    [{ maxOutputTokens: 15 }, /최대 출력 토큰/],
    [{ maxOutputTokens: 20.5 }, /최대 출력 토큰/]
  ]) {
    assert.match(modelError({ temperature: true, options }, 16), reason);
    const data = profile("입력 검사");
    data.models[0].options = options;
    await assert.rejects(profiles.save(data, false), reason);
  }
  await assert.rejects(profiles.save(profile(" "), false), /프로필 이름 누락/);
  await assert.rejects(profiles.save(profile("키", ""), false), /API 키 누락/);
  assert.equal(requests.length, 0);
});

test("목록 조회 실패 시 HTTP와 제공사 코드를 표시하고 수동 저장 여부를 구분한다", async (t) => {
  const { db, vault } = fixture(t);
  const profiles = new AgentProfiles(db, vault, async () =>
    Response.json({ error: { code: "models_unavailable", message: "private-key" } }, { status: 503 }));
  const expected = { message: "목록 조회 실패 (HTTP 503 · models_unavailable)" };
  await assert.rejects(profiles.save(profile("목록"), false), expected);
  const input = { ...profile("수동"), providerId: "custom", baseUrl: "http://localhost:1234/v1" };
  input.models[0].manual = true;
  const saved = await profiles.save(input, false);
  assert.equal(saved.checkedAt, null);
  assert.deepEqual(saved.models.map((item) => item.id), ["gpt-4.1"]);
  await assert.rejects(profiles.save(saved, true), expected);
});

test("채팅 오류는 원인과 실제 오류 코드만 표시한다", async () => {
  const run = async (send) => {
    const result = await generate({ protocol: "responses", model: { id: "m", options: {} } },
      { messages: [] }, new AbortController().signal, () => {}, send);
    assert.equal(result.ok, false);
    return result.error.message;
  };
  for (const [status, error, expected] of [
    [401, { code: "invalid_api_key" }, "API 키 인증·권한 오류 (HTTP 401 · invalid_api_key)"],
    [403, { code: 403, status: "PERMISSION_DENIED" }, "API 키 인증·권한 오류 (HTTP 403 · PERMISSION_DENIED)"],
    [429, { type: "insufficient_quota" }, "호출 제한 또는 잔액 부족 (HTTP 429 · insufficient_quota)"],
    [400, { code: "context_length_exceeded" }, "입력 한도 초과 (HTTP 400 · context_length_exceeded)"],
    [400, { param: "temperature", code: "out_of_range" }, "Temperature 설정 범위 초과 (HTTP 400 · out_of_range)"],
    [400, { param: "max_tokens", code: "unsupported_parameter" }, "최대 출력 토큰 설정 오류 (HTTP 400 · unsupported_parameter)"],
    [400, { message: "unsupported reasoning.effort" }, "추론 강도 설정 오류 (HTTP 400)"],
    [500, {}, "모델 요청 실패 (HTTP 500)"]
  ]) {
    assert.equal(await run(async () => Response.json({ error: { message: "private-key", ...error } }, { status })), expected);
  }
  assert.equal(await run(async () => stream({ type: "response.failed", response: { error: { code: "server_error" } } })),
    "응답 생성 실패 (server_error)");
  assert.equal(await run(async () => { throw new Error("private-key", { cause: { code: "ECONNREFUSED" } }); }),
    "모델 서버 연결 실패 (ECONNREFUSED)");
  assert.equal(await run(async () => { throw new Error("private-key"); }), "모델 서버 연결 실패");
});

test("제공사별 주소와 키를 분리하고 모델 목록을 갱신해도 설정과 다른 프로필을 유지한다", async (t) => {
  const { profiles, requests, models, db } = fixture(t);
  const a = await profiles.save(profile("개인"), false);
  const b = await profiles.save(profile("작업", "second-key"), false);
  assert.equal(requests[0].url, "https://api.openai.com/v1/models");
  assert.equal(requests[0].redirect, "error");
  assert.equal(a.models.length, 2);
  assert.notEqual(a.id, b.id);
  assert.equal(JSON.stringify(profiles.list()).includes("private-key"), false);
  assert.equal(JSON.stringify(profiles.list()).includes("second-key"), false);
  const row = db.prepare("SELECT secret FROM agent.connection_profiles WHERE id=?").get(a.id);
  assert.notEqual(Buffer.from(row.secret).toString(), "private-key");
  a.models.find((model) => model.id === "gpt-5").enabled = false;
  const updated = await profiles.save(a, false);
  assert.equal(requests.length, 2);
  models.push("gpt-new");
  const refreshed = await profiles.save(updated, true);
  assert.equal(requests[2].headers.Authorization, "Bearer private-key");
  assert.equal(refreshed.models.find((model) => model.id === "gpt-4.1").options.maxOutputTokens, 1000);
  assert.equal(refreshed.models.find((model) => model.id === "gpt-5").enabled, false);
  assert.equal(refreshed.models.find((model) => model.id === "gpt-new").enabled, false);
  await assert.rejects(profiles.connection(a.id, refreshed.revision, "gpt-5"));
  await assert.rejects(profiles.save({ ...refreshed, apiKey: "expired" }, false), /API 키/);
  assert.equal((await profiles.connection(a.id, refreshed.revision, "gpt-4.1")).headers.Authorization, "Bearer private-key");
  profiles.remove(a.id);
  assert.deepEqual(profiles.list().profiles, [b]);
});

test("활성 모델 설정은 조회 없이 저장하고 기본 선택과 같은 프로필의 다른 모델을 유지한다", async (t) => {
  const { profiles, models, requests } = fixture(t);
  models.push("gpt-6.3-astra", "gpt-5.4");
  const saved = await profiles.save(profile("OpenAI"), false);
  profiles.setDefaultModel(saved.id, "gpt-4.1");
  const selected = saved.models.find((item) => item.id === "gpt-5.4");
  assert.ok(selected.reasoningLevels.includes("none"));
  assert.ok(saved.models.find((item) => item.id === "gpt-6.3-astra").reasoningLevels.includes("max"));
  selected.enabled = true;
  selected.options = { reasoningLevel: "none", temperature: 0, maxOutputTokens: 8192 };
  const updated = await profiles.save(saved, false);
  const model = updated.models.find((item) => item.id === selected.id);
  assert.deepEqual(model.options, selected.options);
  model.options.reasoningLevel = "high";
  const next = await profiles.save(updated, false);
  const reopened = profiles.list();
  assert.deepEqual(reopened.defaultModel, { profileId: saved.id, modelId: "gpt-4.1" });
  assert.equal(reopened.profiles[0].models.find((item) => item.id === "gpt-4.1").options.maxOutputTokens, 1000);
  const active = await profiles.connection(next.id, next.revision, selected.id);
  assert.deepEqual(active.model.options, { reasoningLevel: "high", maxOutputTokens: 8192 });
  next.models.find((item) => item.id === selected.id).enabled = false;
  const disabled = await profiles.save(next, false);
  await assert.rejects(profiles.connection(disabled.id, disabled.revision, selected.id), /비활성화/);
  disabled.models.find((item) => item.id === selected.id).enabled = true;
  const restored = await profiles.save(disabled, false);
  assert.deepEqual(restored.models.find((item) => item.id === selected.id).options, active.model.options);
  assert.equal(requests.length, 1);
});

test("API가 알려준 옵션과 제한을 저장하고 목록 갱신 시 다시 적용한다", async (t) => {
  const { db, vault } = fixture(t);
  const entry = { id: "example/model", supported_parameters: ["max_tokens", "reasoning"],
    reasoning: { supported_efforts: ["high", "low"] }, top_provider: { max_completion_tokens: 2000 } };
  const profiles = new AgentProfiles(db, vault, async () => Response.json({ data: [entry] }));
  const saved = await profiles.save({ ...profile("라우터"), providerId: "openrouter",
    models: [{ id: entry.id, enabled: true, options: { temperature: 1, reasoningLevel: "low" } }] }, false);
  const model = profiles.list().profiles[0].models[0];
  assert.equal(model.temperature, false);
  assert.deepEqual(model.reasoningLevels, ["low", "high"]);
  assert.deepEqual(model.options, { reasoningLevel: "low" });
  model.options.maxOutputTokens = 2001;
  assert.match(modelError(model, 1), /최대 2000/);
  await assert.rejects(profiles.save({ ...saved, models: [model] }, false), /최대 출력 토큰/);
  entry.reasoning.supported_efforts = ["high"];
  const refreshed = await profiles.save(saved, true);
  assert.deepEqual(refreshed.models[0].reasoningLevels, ["high"]);
  assert.deepEqual(refreshed.models[0].options, {});
});

test("제공사별로 추론 강도, 출력 한도, Temperature를 지원하는 형식으로 전송한다", async (t) => {
  const { db, vault } = fixture(t);
  for (const [providerId, id, reasoningLevel, expected, metadata] of [
    ["openai", "gpt-6.3-astra", "max", { reasoning: { effort: "max" }, max_output_tokens: 500 }],
    ["google", "gemini-3-flash-preview", "minimal", { reasoning_effort: "minimal", max_tokens: 500, temperature: 0.5 }],
    ["google", "gemini-2.5-pro", "high", { reasoning_effort: "high", max_tokens: 500, temperature: 0.5 }],
    ["anthropic", "claude-opus-4-7", "high", { output_config: { effort: "high" }, max_tokens: 500 }],
    ["anthropic", "claude-haiku-4-5", "high", { temperature: 0.5, max_tokens: 500 }],
    ["anthropic", "claude-test", "low", { output_config: { effort: "low" }, max_tokens: 500 },
      { capabilities: { effort: { supported: true, low: { supported: true } } }, max_tokens: 600 }],
    ["deepseek", "deepseek-v4-pro", "none", { thinking: { type: "disabled" }, temperature: 0.5, max_tokens: 500 }],
    ["xai", "grok-4.6", "high", { reasoning_effort: "high", temperature: 0.5, max_tokens: 500 }],
    ["openrouter", "example/model", "high", { reasoning: { effort: "high" }, max_tokens: 500 },
      { supported_parameters: ["reasoning", "max_tokens"], reasoning: { supported_efforts: ["high"] } }]
  ]) {
    const profiles = new AgentProfiles(db, vault, async () => Response.json({ data: [{ id, ...metadata }] }));
    const saved = await profiles.save({ ...profile(providerId), providerId,
      models: [{ id, enabled: true, options: { reasoningLevel, maxOutputTokens: 500, temperature: 0.5 } }] }, false);
    const connection = await profiles.connection(saved.id, saved.revision, id);
    let payload;
    await generate(connection, { messages: [] }, new AbortController().signal, () => {}, async (_url, init) => {
      payload = JSON.parse(init.body);
      return Response.json({}, { status: 400 });
    });
    const { input, model, stream, stream_options, store, messages, ...options } = payload;
    assert.deepEqual(options, expected, id);
  }
});

test("OpenAI 모델은 생성일 내림차순으로 표시하고 날짜가 같으면 버전 숫자를 비교한다", async (t) => {
  const { db, vault } = fixture(t);
  const data = [
    { id: "gpt-4o", created: 10 }, { id: "gpt-4.1", created: 20 },
    { id: "gpt-5.2", created: 30 }, { id: "gpt-5.10", created: 30 },
    { id: "gpt-image-1", created: 40 }, { id: "gpt-6.3-astra", created: 50 }
  ];
  const profiles = new AgentProfiles(db, vault, async () => Response.json({ data }));
  const saved = await profiles.save(profile("목록"), false);
  assert.deepEqual(saved.models.map((item) => item.id), ["gpt-6.3-astra", "gpt-5.10", "gpt-5.2", "gpt-4.1", "gpt-4o"]);
  assert.deepEqual(saved.models.filter((model) => model.enabled).map((model) => model.id), ["gpt-4.1"]);
  assert.deepEqual((await profiles.save(saved, false)).models, saved.models);
});

test("Ollama Local은 기존 프로필 ID와 로컬 주소 제한을 유지하고 Cloud는 공식 주소와 전용 키를 사용한다", async (t) => {
  const { profiles, requests, models } = fixture(t);
  const { presets } = profiles.list();
  const local = presets.find((preset) => preset.id === "ollama");
  const cloud = presets.find((preset) => preset.id === "ollama-cloud");
  assert.equal(local.name, "Ollama Local");
  assert.equal(cloud.name, "Ollama Cloud");
  const id = "gpt-oss:20b";
  models.splice(0, models.length, id);
  const input = { name: "Ollama", providerId: local.id, baseUrl: local.baseUrl, models: [{ id, enabled: true, options: {} }] };
  assert.match(addressError(local, cloud.baseUrl), /로컬/);
  await assert.rejects(profiles.save({ ...input, baseUrl: cloud.baseUrl }, false), /로컬/);
  await assert.rejects(profiles.save({ ...input, providerId: cloud.id }, false), /API 키 누락/);
  assert.equal(requests.length, 0);

  const device = await profiles.save(input, false);
  profiles.setDefaultModel(device.id, id);
  const hosted = await profiles.save({ ...input, name: cloud.name, providerId: cloud.id,
    baseUrl: "https://other.invalid/v1", apiKey: "cloud-key" }, false);
  assert.equal(requests[0].url, "http://localhost:11434/v1/models");
  assert.equal(requests[0].headers.Authorization, undefined);
  assert.equal(requests[1].url, "https://ollama.com/v1/models");
  assert.equal(requests[1].headers.Authorization, "Bearer cloud-key");
  assert.equal(requests[1].redirect, "error");
  assert.deepEqual(profiles.list().defaultModel, { profileId: device.id, modelId: id });
  await assert.rejects(profiles.save({ ...hosted, providerId: local.id, baseUrl: local.baseUrl }, false), /제공사 변경 불가/);

  for (const [profile, url, auth] of [
    [device, "http://localhost:11434/v1/chat/completions", undefined],
    [hosted, "https://ollama.com/v1/chat/completions", "Bearer cloud-key"]
  ]) {
    const connection = await profiles.connection(profile.id, profile.revision, id);
    let sent;
    const result = await generate(connection, { messages: [] }, new AbortController().signal, () => {}, async (target, init) => {
      sent = { url: target, auth: init.headers.Authorization, redirect: init.redirect };
      return stream({ choices: [{ delta: { content: "응답" }, finish_reason: "stop" }] });
    });
    assert.deepEqual(sent, { url, auth, redirect: "error" });
    assert.equal(result.ok, true);
  }
});

test("키가 다른 주소로 넘어가지 않으며 암호화 불가 시 평문으로 저장하지 않는다", async (t) => {
  const { profiles, requests, vault } = fixture(t);
  const input = { ...profile("직접"), providerId: "custom", baseUrl: "https://one.example/v1/" };
  const saved = await profiles.save(input, false);
  await assert.rejects(profiles.save({ ...saved, baseUrl: "https://two.example/v1" }, true));
  await assert.rejects(profiles.save({ ...input, baseUrl: "http://external.example/v1" }, false));
  vault.isAsyncEncryptionAvailable = async () => false;
  await assert.rejects(profiles.save(profile("암호화 실패"), false), /암호화/);
  assert.equal(requests.length, 1);
  assert.equal(profiles.list().profiles.length, 1);
});

test("같은 대화에서 프로필과 모델을 바꿔도 별도 확인 없이 이전 대화를 이어간다", async (t) => {
  const { history, profiles } = fixture(t);
  const chat = new AgentChat();
  const a = await profiles.save(profile("프로필 A"), false);
  const b = await profiles.save(profile("프로필 B", "key-b"), false);
  const session = history.create("p");
  const events = [];
  const calls = [];
  const send = async (url, init) => {
    calls.push({ url, key: init.headers.Authorization, ...JSON.parse(init.body) });
    return stream({ type: "response.output_text.delta", delta: "응답" }, { type: "response.completed", response: { usage: { input_tokens: 15, output_tokens: 8 } } });
  };
  const run = (item, modelId) => chat.run(1, {
    projectId: "p", sessionId: session.id, requestId: "r" + events.length, prompt: "원고", profileId: item.id, revision: item.revision, modelId
  }, history, profiles, (event) => events.push(event), send);
  await run(a, "gpt-4.1");
  await run(a, "gpt-5");
  await run(b, "gpt-5");
  assert.equal(events.at(-1).type, "finished");
  assert.deepEqual(calls.map((item) => item.model), ["gpt-4.1", "gpt-5", "gpt-5"]);
  assert.equal(calls[0].store, false);
  assert.equal(calls[0].max_output_tokens, 1000);
  assert.equal(calls[2].key, "Bearer key-b");
  assert.equal(calls[2].input.length, 5);
  const { messages } = history.restore("p");
  assert.equal(messages.length, 6);
  assert.equal(messages[5].model.profileName, "프로필 B");
  assert.equal(messages[5].content, "응답");
  assert.equal(messages[5].usage.outputTokens, 8);
});

test("일반 대화 요청과 저장 기록에 편집 중인 자료를 자동으로 포함하지 않는다", async (t) => {
  const { history, profiles } = fixture(t);
  const chat = new AgentChat();
  const profileA = await profiles.save(profile("작업"), false);
  const editor = { projectId: "p", kind: "prompt", id: "a", title: "미공개 제목", content: "미공개 초안", selection: { start: 0, end: 3 } };
  const input = {
    projectId: "p", sessionId: history.create("p").id, requestId: "r", prompt: "문의",
    profileId: profileA.id, revision: profileA.revision, modelId: "gpt-4.1", editor
  };
  let body;
  const events = [];
  await chat.run(1, input, history, profiles, (event) => events.push(event), async (_url, init) => {
    body = init.body;
    return stream({ type: "response.output_text.delta", delta: "답변" }, { type: "response.completed" });
  });
  assert.equal(events.at(-1).type, "finished");
  assert.doesNotMatch(body, /미공개/);
  assert.doesNotMatch(JSON.stringify(history.restore("p")), /미공개/);
  assert.doesNotMatch(JSON.stringify(events), /미공개/);
});

test("Messages와 Chat Completions의 텍스트와 사용량을 읽고 끊긴 스트림을 거부한다", async () => {
  const run = (protocol, ...events) => generate({ protocol, model: { id: "m", options: {} }, profile: {} },
    { messages: [], instructions: "작품 작성" }, new AbortController().signal, () => {}, async () => stream(...events));
  const claude = await run("messages", { type: "message_start", message: { usage: { input_tokens: 1 } } },
    { type: "content_block_delta", delta: { text: "답변" } }, { type: "message_delta", usage: { output_tokens: 3 } }, { type: "message_stop" });
  assert.equal(claude.content, "답변");
  assert.deepEqual(claude.usage, { inputTokens: 1, outputTokens: 3 });
  const other = await run("chat", { choices: [{ delta: { content: "안녕" }, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 2, completion_tokens: 1 } });
  assert.equal(other.content, "안녕");
  assert.equal(other.usage.inputTokens, 2);
  assert.equal((await run("chat", { choices: [{ delta: { content: "미완성" } }] })).ok, false);
});

test("첫 출력 전 중단해도 중단 표시와 사용량 미수신 상태를 기록한다", async (t) => {
  const { history, profiles } = fixture(t);
  const chat = new AgentChat();
  const a = await profiles.save(profile("작업"), false);
  const input = { projectId: "p", sessionId: history.create("p").id, requestId: "r", prompt: "중단", profileId: a.id, revision: a.revision, modelId: "gpt-4.1" };
  const events = [];
  await chat.run(2, input, history, profiles, (event) => events.push(event), async (_url, init) => {
    chat.cancel(2, input);
    init.signal.throwIfAborted();
  });
  assert.equal(events.at(-1).reason, "cancelled");
  const saved = history.restore("p").messages.at(-1);
  assert.equal(saved.cancelled, true);
  assert.equal(saved.content, "");
  assert.deepEqual(saved.callUsage, [{ stage: "cancelled", historyTurns: 0 }]);
});

test("반복 텍스트 출력 도중 중단하면 남은 조각을 무시하고 다음 질문을 보낼 수 있다", async (t) => {
  const { history, profiles } = fixture(t);
  const chat = new AgentChat();
  const a = await profiles.save(profile("작업"), false);
  const input = { projectId: "p", sessionId: history.create("p").id, requestId: "r", prompt: "질문",
    profileId: a.id, revision: a.revision, modelId: "gpt-4.1" };
  const events = [];
  const delta = { type: "response.output_text.delta", delta: "반복" };
  const done = { type: "response.completed", response: { output: [] } };
  let signal;
  await chat.run(2, input, history, profiles, (event) => {
    events.push(event);
    if (event.type === "text-delta" && events.filter((e) => e.type === "text-delta").length === 2) chat.cancel(2, input);
  }, async (_url, init) => {
    signal = init.signal;
    return stream(delta, delta, delta, done);
  });
  assert.equal(signal.aborted, true);
  assert.equal(events.filter((e) => e.type === "text-delta").length, 2);
  assert.equal(events.at(-1).reason, "cancelled");
  assert.deepEqual(history.restore("p").messages.map((m) => m.content), ["질문", "반복반복"]);
  assert.equal(history.restore("p").messages.at(-1).cancelled, true);
  assert.deepEqual([...history.completedTurns("p", input.sessionId)], []);
  await chat.run(2, { ...input, requestId: "next", prompt: "다음" }, history, profiles, (e) => events.push(e),
    async () => stream({ ...delta, delta: "정상 응답" }, done));
  assert.equal(events.at(-1).reason, "complete");
  assert.deepEqual(history.restore("p").messages.map((m) => m.content), ["질문", "반복반복", "다음", "정상 응답"]);
  assert.deepEqual([...history.completedTurns("p", input.sessionId)].map((turn) => turn.answer), ["정상 응답"]);
});
