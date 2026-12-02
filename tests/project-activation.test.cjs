const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { Store } = require("../electron-dist/store.cjs");
const { projectRoot, originAssetRoot, cleanedAssetRoot } = require("../electron/project-paths.cts");
const { classificationCards, findPathRuleCollision, projectPathMatcher, projectPathRules, restorePathTemplate } = require("../electron-dist/asset-path-rules.cjs");
const { calculateAssetProgress } = require("../electron-dist/asset-progress.cjs");
const { copyClassifiedAsset } = require("../electron-dist/classification.cjs");
const { createZip, readArchive, safeArchiveName } = require("../electron-dist/project-archive.cjs");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aaa-project-activation-"));
  const store = new Store(path.join(root, "test.sqlite"));
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const handlers = new Map();
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cts"), "utf8");
  const context = vm.createContext({
    fs, path, store, crypto, Buffer, originAssetRoot, cleanedAssetRoot,
    classificationCards, findPathRuleCollision, projectPathMatcher, projectPathRules, restorePathTemplate, calculateAssetProgress,
    copyClassifiedAsset, createZip, readArchive, safeArchiveName,
    PROJECT_EXTENSIONS: new Set([".png", ".jpg", "original"]),
    IMAGE_EXTENSIONS: new Set([".png", ".jpg"]),
    app: { getPath: () => root },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) }
  });
  for (const [startText, endText] of [
    ["function requiredText(", "function stickerRoot("],
    ["function projectFolderName(", "async function ensureCensorshipCopy("],
    ["function validateProjectConfig(", "const GLOBAL_BACKUP_FORMAT"],
    ['  ipcMain.handle("projects:create"', '  ipcMain.handle("path-rules:preview"'],
    ['  ipcMain.handle("works:get"', '  ipcMain.handle("works:list-images"'],
    ['  ipcMain.handle("works:add-image"', '  ipcMain.handle("works:delete-image"'],
    ['  ipcMain.handle("assets:classification-cards"', '  ipcMain.handle("assets:ai-logs"'],
    ['  ipcMain.handle("assets:classify"', '  ipcMain.on("window:minimize"']
  ]) {
    const start = source.indexOf(startText);
    const end = source.indexOf(endText, start);
    assert.ok(start >= 0 && end > start);
    vm.runInContext(source.slice(start, end), context);
  }
  const call = (name, ...args) => handlers.get(name)({}, ...args);
  let api;
  const preload = fs.readFileSync(path.join(__dirname, "../electron/preload.cts"), "utf8");
  vm.runInNewContext(preload, {
    require: (module) => {
      assert.equal(module, "electron");
      return {
        contextBridge: { exposeInMainWorld: (key, value) => { assert.equal(key, "aaa"); api = value; } },
        ipcRenderer: { invoke: async (name, ...args) => call(name, ...args) }
      };
    }
  });
  const archive = vm.runInContext("({ buildProjectArchive, restoreProjectArchive })", context);
  return { root, store, call, api, archive };
}

test("이름만으로 프로젝트를 생성하고 에셋 폴더 없이 프로젝트를 저장한다", async (t) => {
  const { root, store, call } = fixture(t);
  const before = fs.readdirSync(root);
  const project = await call("projects:create", { name: "새 프로젝트" });
  assert.equal(project.savePath, "");
  assert.equal(project.censorshipConfig.enabled, false);
  const saved = await call("projects:save", { ...project, name: "수정한 이름" });
  assert.equal(saved.name, "수정한 이름");
  assert.equal(saved.savePath, "");
  assert.deepEqual(fs.readdirSync(root), before);
  assert.equal(store.listProjects().length, 1);
});

test("에셋 위치와 검열 형식을 지정하면 해당 폴더에 에셋 기능을 활성화한다", async (t) => {
  const { root, call } = fixture(t);
  const project = await call("projects:create", { name: "새 프로젝트" });
  const savePath = path.join(root, "assets");
  const tags = [{ id: "character", name: "캐릭터", values: [{ id: "alice", label: "앨리스", value: "Alice" }] }];
  const saved = await call("projects:save", {
    ...project, savePath, tags, pathTemplate: "{tag:character}.{extension}",
    censorshipConfig: { enabled: true, outputExtension: "original" }
  });
  assert.equal(saved.savePath, savePath);
  assert.equal(saved.censorshipConfig.enabled, true);
  assert.equal(saved.censorshipConfig.outputExtension, "original");
  assert.equal(saved.tags[0].values[0].value, "Alice");
  assert.ok(fs.statSync(originAssetRoot(saved)).isDirectory());
  assert.ok(fs.statSync(cleanedAssetRoot(saved)).isDirectory());
});

test("에셋 위치가 없으면 검열을 켜거나 작업 폴더를 에셋 위치로 사용하지 않는다", async (t) => {
  const { call } = fixture(t);
  const project = await call("projects:create", { name: "새 프로젝트", savePath: "  ", censorshipEnabled: true });
  assert.equal(project.censorshipConfig.enabled, false);
  const saved = await call("projects:save", { ...project, censorshipConfig: { enabled: true } });
  assert.equal(saved.censorshipConfig.enabled, false);
  for (const resolve of [projectRoot, originAssetRoot, cleanedAssetRoot]) {
    assert.throws(() => resolve(saved), /에셋 위치를 지정/);
  }
});

test("프로젝트 생성 시 선택한 위치에 프로젝트명을 덧붙이지 않는다", async (t) => {
  const { root, call } = fixture(t);
  const project = await call("projects:create", { name: "기존 방식", savePath: root, censorshipEnabled: true, censorshipExtension: ".jpg" });
  assert.equal(project.savePath, root);
  assert.equal(fs.existsSync(path.join(root, "기존 방식")), false);
  assert.ok(fs.statSync(originAssetRoot(project)).isDirectory());
  assert.ok(fs.statSync(cleanedAssetRoot(project)).isDirectory());
  assert.equal(project.censorshipConfig.outputExtension, ".jpg");
});

test("작품 저장으로 이름을 변경해도 에셋 위치와 분류 및 검열 설정은 유지한다", async (t) => {
  const { root, store, call } = fixture(t);
  const created = await call("projects:create", { name: "이전 이름" });
  const project = await call("projects:save", {
    ...created, savePath: root,
    tags: [{ id: "character", name: "캐릭터", values: [{ id: "alice", label: "앨리스", value: "Alice" }] }],
    pathTemplate: "{tag:character}.{extension}",
    censorshipConfig: { enabled: true, outputExtension: ".png" }
  });
  const work = await call("works:get", project.id);
  assert.equal(work.projectName, "이전 이름");
  const saved = await call("works:save", { ...work, projectName: " 새 이름 ", introduction: "소개 글", tags: ["판타지"] });
  assert.equal(saved.projectName, "새 이름");
  assert.equal(saved.introduction, "소개 글");
  assert.deepEqual(saved.tags, ["판타지"]);
  const renamed = store.getProject(project.id);
  assert.equal(renamed.name, "새 이름");
  assert.equal(renamed.savePath, project.savePath);
  assert.deepEqual(renamed.tags, project.tags);
  assert.equal(renamed.pathTemplate, project.pathTemplate);
  assert.deepEqual(renamed.censorshipConfig, project.censorshipConfig);
  const nameOnly = await call("works:save", { ...saved, projectName: "이름만 수정" });
  assert.equal(nameOnly.projectName, "이름만 수정");
  assert.equal(nameOnly.introduction, "소개 글");
});

test("빈 프로젝트 이름은 기존 이름과 작품 내용을 덮어쓰지 않는다", async (t) => {
  const { store, call } = fixture(t);
  const project = await call("projects:create", { name: "작품" });
  const work = await call("works:save", { projectId: project.id, projectName: "작품", introduction: "기존 소개" });
  assert.throws(() => call("works:save", { ...work, projectName: "  ", introduction: "변경 내용" }), /프로젝트 이름/);
  assert.equal(store.getProject(project.id).name, "작품");
  assert.equal(store.getWork(project.id).introduction, "기존 소개");
  const { projectName, ...withoutName } = work;
  const saved = await call("works:save", { ...withoutName, introduction: "다른 소개" });
  assert.equal(saved.projectName, "작품");
  assert.equal(saved.introduction, "다른 소개");
});

test("에셋 활성화 전 등록한 타이틀 이미지는 활성화 후에도 유지된다", async (t) => {
  const { root, store, call } = fixture(t);
  const project = await call("projects:create", { name: "작품" });
  const slot = store.createWorkTitleSlot(project.id);
  const sourcePath = path.join(root, "source.png");
  fs.writeFileSync(sourcePath, "title-image");
  const image = await call("works:add-image", { projectId: project.id, slotId: slot.id, sourcePath });
  assert.equal(image.savedPath, path.join(root, "projects", project.id, "title_images", "Title001.png"));
  assert.equal(fs.readFileSync(image.savedPath, "utf8"), "title-image");
  await call("projects:save", { ...project, savePath: path.join(root, "assets") });
  const retained = store.listWorkTitleImages(project.id).find((item) => item.id === slot.id);
  assert.equal(retained.savedPath, image.savedPath);
  assert.equal(fs.readFileSync(retained.savedPath, "utf8"), "title-image");
  assert.equal(fs.readFileSync(sourcePath, "utf8"), "title-image");
});

test("저장 핸들러가 충돌을 검증하고 프리로드를 통해 기존 에셋 규칙을 계속 제공한다", async (t) => {
  const { root, store, api } = fixture(t);
  const project = await api.projects.create({ name: "작품" });
  const savePath = path.join(root, "assets");
  const tags = [{ id: "character", name: "캐릭터", values: [{ id: "alice", label: "앨리스", value: "Alice" }] }];
  const pathTemplate = "{tag:character}.{extension}";
  await api.projects.save({ ...project, savePath, tags, pathTemplate, censorshipConfig: { enabled: true } });
  store.addAsset({ projectId: project.id, sourceName: "source.png", relativePath: "Alice.png", savedPath: path.join(savePath, "origin_asset", "Alice.png"), fileSize: 1, modifiedAt: 1 });
  tags[0].values.push({ id: "other", label: "다른 값", value: "ALICE" });
  await assert.rejects(() => api.projects.save({ ...project, savePath, tags, pathTemplate }), /서로 다른 조합이 같은 경로/);
  store.db.prepare("UPDATE tag_values SET label = '', value = ? WHERE id = ?").run("앨리스=Alice", "alice");
  const [card] = await api.assets.classificationCards(project.id, [{ character: "alice" }]);
  assert.equal(card.name, "Alice.png");
  assert.equal(card.asset.id, (await api.assets.listForCensorship(project.id))[0].id);
  const progress = await api.assets.progress(project.id);
  assert.equal(progress.overallTotal, 2);
  assert.equal(progress.complete, 1);
  assert.equal(progress.groups[0].incomplete[0].state, "uncensored");
  assert.equal(store.db.prepare("SELECT value FROM tag_values WHERE id = ?").get("alice").value, "앨리스=Alice");
});

test("구간별 저장 규칙으로 분류하고 여러 규칙과 구분선을 ZIP 복원에서도 유지한다", async (t) => {
  const { root, api, archive } = fixture(t);
  const project = await api.projects.create({ name: "작품" });
  const tags = [
    { id: "category", name: "분류기준1", groupBreaks: [2], values: [
      { id: "a", label: "A", value: "first" }, { id: "b", label: "B", value: "second" }, { id: "c", label: "C", value: "third" }
    ] },
    { id: "regular", name: "분류기준2", values: [{ id: "idle", label: "기본", value: "Idle" }, { id: "sit", label: "앉기", value: "Sit" }] },
    { id: "extra", name: "분류기준3", values: [{ id: "logo", label: "로고", value: "Logo" }] }
  ];
  const first = "{group:category:1}/{tag:regular}.{extension}";
  const second = "{group:category:2}/{tag:extra}.{extension}";
  const saved = await api.projects.save({ ...project, tags, savePath: path.join(root, "assets"), pathTemplate: [first, second].join("\n") });
  assert.deepEqual(saved.tags[0].groupBreaks, [2]);
  assert.equal(saved.pathTemplate, [first, second].join("\n"));
  const sourcePath = path.join(root, "original.jpg");
  fs.writeFileSync(sourcePath, "image");
  const selections = { category: "c", extra: "logo" };
  const result = await api.assets.classify({ projectId: saved.id, sourcePath, selections, ruleId: second });
  assert.equal(result.relativePath, path.join("third", "Logo.jpg"));
  assert.equal(fs.readFileSync(result.destination, "utf8"), "image");
  await assert.rejects(() => api.assets.classify({ projectId: saved.id, sourcePath, selections, ruleId: first }), /맞는 저장 규칙이 없습니다/);
  const cards = await api.assets.classificationCards(saved.id, [
    { selections, ruleId: second }, { selections: { category: "a", regular: "idle" }, ruleId: first },
    { selections: { category: "b", regular: "sit" }, ruleId: first }
  ]);
  assert.equal(cards[0].asset.id, result.asset.id);
  assert.deepEqual(cards.map((card) => card.name), ["Logo.jpg", "Idle", "Sit"]);
  assert.equal((await api.assets.listForCensorship(saved.id))[0].id, result.asset.id);
  const matches = projectPathMatcher(saved, { requireImageExtension: true });
  assert.equal(matches("first/Idle.jpg"), true);
  assert.equal(matches("third/Logo.jpg"), true);
  assert.equal(matches("third/Idle.jpg"), false);
  assert.equal(matches("second/Logo.jpg"), false);
  const progress = await api.assets.progress(saved.id);
  assert.equal(progress.total, 5);
  assert.deepEqual(progress.groups.map(({ name, total, complete }) => [name, total, complete]), [["A", 2, 0], ["B", 2, 0], ["C", 1, 1]]);

  const archivePath = path.join(root, "project.zip");
  fs.writeFileSync(archivePath, await archive.buildProjectArchive(saved));
  const restored = await archive.restoreProjectArchive(archivePath, root);
  const [category, regular, extra] = restored.tags;
  assert.deepEqual(category.groupBreaks, [2]);
  assert.equal(restored.pathTemplate, [`{group:${category.id}:1}/{tag:${regular.id}}.{extension}`, `{group:${category.id}:2}/{tag:${extra.id}}.{extension}`].join("\n"));
  const [restoredCard] = await api.assets.classificationCards(restored.id, [{ [category.id]: category.values[2].id, [extra.id]: extra.values[0].id }]);
  assert.equal(restoredCard.asset.relativePath, result.relativePath);
});

test("구간 번호와 여러 규칙의 경로 충돌을 확인한 후에만 저장한다", async (t) => {
  const { root, store, api } = fixture(t);
  const project = await api.projects.create({ name: "작품" });
  const tags = [
    { id: "category", name: "분류", groupBreaks: [1], values: [{ id: "a", label: "A", value: "First" }, { id: "b", label: "B", value: "Second" }] },
    { id: "scene", name: "상황", values: [{ id: "idle", label: "기본", value: "Idle" }] }
  ];
  const first = "{group:category:1}/{tag:scene}.{extension}";
  const saved = await api.projects.save({ ...project, tags, savePath: root, pathTemplate: first });
  await assert.rejects(() => api.projects.save({ ...saved, pathTemplate: first + "\nfirst\\{tag:scene}.{extension}" }), /저장 규칙 1.*저장 규칙 2.*같은 경로/);
  await assert.rejects(() => api.projects.save({ ...saved, pathTemplate: "{group:category:3}.{extension}" }), /존재하지 않는 분류 구간/);
  await assert.rejects(() => api.projects.save({ ...saved, pathTemplate: "{group:category:1}/{group:category:2}.{extension}" }), /서로 다른 구간/);
  assert.equal(store.getProject(saved.id).pathTemplate, first);
});
