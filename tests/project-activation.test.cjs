const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { Store } = require("../electron-dist/store.cjs");
const { createZip } = require("../electron-dist/project-archive.cjs");
const { projectRoot, originAssetRoot, cleanedAssetRoot } = require("../electron-dist/project-paths.cjs");
const { projectPathMatcher } = require("../electron-dist/asset-path-rules.cjs");

const mainPath = path.resolve(__dirname, "../electron-dist/main.cjs");
const preloadPath = path.resolve(__dirname, "../electron-dist/preload.cjs");
const requireMain = createRequire(mainPath);

function fixture(t) {
  const parent = path.resolve(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "aaa-project-activation-"));
  const store = new Store(path.join(root, "test.sqlite"));
  t.after(() => {
    store.close();
    assert.equal(path.dirname(root), parent);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const handlers = new Map();
  const openedFolders = [];
  const electron = {
    shell: { openPath: async (folder) => { openedFolders.push(folder); return ""; } },
    app: {
      getPath: () => root,
      getVersion: () => "0.0.0",
      setPath() {},
      requestSingleInstanceLock: () => true,
      on() {},
      // Keep window startup pending while the fixture registers IPC with its own store.
      whenReady: () => new Promise(() => {})
    },
    protocol: { registerSchemesAsPrivileged() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} }
  };
  const source = fs.readFileSync(mainPath, "utf8");
  const archive = vm.runInNewContext(`${source}\nstore = testStore;\nregisterIpc();\n({ buildProjectArchive, restoreProjectArchive });`, {
    exports: {}, Buffer, process, testStore: store,
    require: (name) => name === "electron" ? electron : name === "electron-updater" ? {} : requireMain(name)
  }, { filename: mainPath });
  const call = (name, ...args) => handlers.get(name)({}, ...args);
  let api;
  const preload = fs.readFileSync(preloadPath, "utf8");
  vm.runInNewContext(preload, {
    exports: {},
    require: (module) => {
      assert.equal(module, "electron");
      return {
        contextBridge: { exposeInMainWorld: (key, value) => { assert.equal(key, "aaa"); api = value; } },
        ipcRenderer: { invoke: async (name, ...args) => call(name, ...args) }
      };
    }
  }, { filename: preloadPath });
  return { root, store, call, api, archive, openedFolders };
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
  assert.deepEqual(fs.readdirSync(savePath).sort(), ["asset_censored", "asset_original", "title"]);
  assert.ok(fs.statSync(originAssetRoot(saved)).isDirectory());
  assert.ok(fs.statSync(cleanedAssetRoot(saved)).isDirectory());
});

test("버전 정보가 없는 ZIP을 복원하고 설정을 저장해도 기존 에셋 폴더를 유지한다", async (t) => {
  const { root, call, archive } = fixture(t);
  const archivePath = path.join(root, "legacy.zip");
  const manifest = {
    format: "aaa-project", version: 1,
    project: { name: "기존", tags: [], pathTemplate: "", censorshipConfig: { enabled: true } },
    assets: [{ relativePath: "A.png", originalPath: "files/origin/A.png", cleanedPath: "files/cleaned/A.png", reviewStatus: "manual" }]
  };
  fs.writeFileSync(archivePath, createZip([
    { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
    { name: "files/origin/A.png", data: Buffer.from("original") },
    { name: "files/cleaned/A.png", data: Buffer.from("censored") }
  ]));
  const restored = await archive.restoreProjectArchive(archivePath, root);
  const saved = await call("projects:save", { ...restored, assetFolderVersion: 2 });
  assert.equal(saved.assetFolderVersion, 1);
  assert.deepEqual(fs.readdirSync(saved.savePath).sort(), ["cleaned_asset", "origin_asset", "title"]);
  assert.equal(fs.readFileSync(path.join(saved.savePath, "origin_asset", "A.png"), "utf8"), "original");
  assert.equal(fs.readFileSync(path.join(saved.savePath, "cleaned_asset", "A.png"), "utf8"), "censored");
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

test("에셋 활성화 시 타이틀을 이동하고 추가 이미지와 ZIP 복원에도 title 폴더를 사용한다", async (t) => {
  const { root, store, call, api, archive, openedFolders } = fixture(t);
  const project = await call("projects:create", { name: "작품" });
  await api.works.openTitleFolder(project.id);
  assert.deepEqual(openedFolders, [path.join(root, "projects", project.id, "title_images")]);
  const slot = store.createWorkTitleSlot(project.id);
  const sourcePath = path.join(root, "source.png");
  fs.writeFileSync(sourcePath, "title-image");
  const image = await call("works:add-image", { projectId: project.id, slotId: slot.id, sourcePath });
  assert.equal(image.savedPath, path.join(root, "projects", project.id, "title_images", "Title001.png"));
  assert.equal(fs.readFileSync(image.savedPath, "utf8"), "title-image");
  const saved = await call("projects:save", { ...project, savePath: path.join(root, "assets") });
  const directory = path.join(saved.savePath, "title");
  const retained = store.listWorkTitleImages(project.id).find((item) => item.id === slot.id);
  assert.equal(retained.savedPath, path.join(directory, "Title001.png"));
  assert.equal(fs.existsSync(image.savedPath), false);
  assert.equal(fs.readFileSync(retained.savedPath, "utf8"), "title-image");
  assert.equal(fs.readFileSync(sourcePath, "utf8"), "title-image");
  const second = store.createWorkTitleSlot(project.id);
  const added = await api.works.addImage({ projectId: project.id, slotId: second.id, sourcePath });
  assert.equal(added.savedPath, path.join(directory, "Title002.png"));
  await api.works.openTitleFolder(project.id);
  assert.equal(openedFolders.at(-1), directory);
  const archivePath = path.join(root, "title.zip");
  fs.writeFileSync(archivePath, await archive.buildProjectArchive(saved));
  const restored = await archive.restoreProjectArchive(archivePath, root);
  assert.deepEqual(store.listWorkTitleImages(restored.id).map((item) => item.savedPath),
    ["Title001.png", "Title002.png"].map((file) => path.join(restored.savePath, "title", file)));
});

test("기존 타이틀과 목적지 파일이 충돌하면 먼저 복사한 파일을 정리하고 경로를 유지한다", async (t) => {
  const { root, store, call } = fixture(t);
  const project = await call("projects:create", { name: "기존 작품", savePath: root });
  for (const name of ["Title001.png", "Title002.png"]) {
    const file = path.join(root, name);
    fs.writeFileSync(file, "original");
    store.addWorkTitleImage(project.id, name, file);
  }
  const conflict = path.join(root, "title", "Title002.png");
  fs.writeFileSync(conflict, "existing");
  await assert.rejects(() => call("projects:save", { ...project, name: "변경" }), /같은 이름/);
  assert.equal(fs.readFileSync(conflict, "utf8"), "existing");
  assert.equal(fs.existsSync(path.join(root, "title", "Title001.png")), false);
  assert.equal(store.getProject(project.id).name, project.name);
  for (const item of store.listWorkTitleImages(project.id)) {
    assert.equal(item.savedPath, path.join(root, item.sourceName));
    assert.equal(fs.readFileSync(item.savedPath, "utf8"), "original");
  }
});

test("저장 핸들러가 충돌을 검증하고 프리로드를 통해 기존 에셋 규칙을 계속 제공한다", async (t) => {
  const { root, store, api } = fixture(t);
  const project = await api.projects.create({ name: "작품" });
  const savePath = path.join(root, "assets");
  const tags = [{ id: "character", name: "캐릭터", values: [{ id: "alice", label: "앨리스", value: "Alice" }] }];
  const pathTemplate = "{tag:character}.{extension}";
  await api.projects.save({ ...project, savePath, tags, pathTemplate, censorshipConfig: { enabled: true } });
  store.addAsset({ projectId: project.id, sourceName: "source.png", relativePath: "Alice.png", savedPath: path.join(savePath, "asset_original", "Alice.png"), fileSize: 1, modifiedAt: 1 });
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
  assert.equal(restored.assetFolderVersion, 2);
  assert.equal(fs.readFileSync(path.join(restored.savePath, "asset_original", result.relativePath), "utf8"), "image");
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
