const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Store } = require("../electron-dist/store.cjs");
const { planAssetRenames, inspectAssetRenamePlan, applyAssetRenames, recoverAssetRenames } = require("../electron-dist/asset-renames.cjs");

function projectWithValues(project, pairs) {
  return {
    ...project,
    pathTemplate: "{tag:expression}.{extension}",
    tags: [{
      id: "expression",
      name: "표정",
      values: pairs.map(([label, value], index) => ({ id: `value-${index}`, label, value }))
    }]
  };
}

function fixture(t) {
  const parent = path.resolve(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "aaa-asset-renames-"));
  const databasePath = path.join(root, "test.sqlite");
  let store = new Store(databasePath);
  t.after(() => {
    store.close();
    if (path.dirname(root) === parent && path.basename(root).startsWith("aaa-asset-renames-")) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  const created = store.createProject({ name: "작품", savePath: root, censorshipConfig: { enabled: true, outputExtension: ".webp" } });
  const originalDirectory = path.join(root, "asset_original");
  const cleanedDirectory = path.join(root, "asset_censored");
  fs.mkdirSync(originalDirectory);
  fs.mkdirSync(cleanedDirectory);
  const previous = store.saveProject(projectWithValues(created, [["웃음", "01"], ["놀람", "02"]]));

  function addAsset(value, content) {
    const relativePath = `${value}.png`;
    const savedPath = path.join(originalDirectory, relativePath);
    const cleanedPath = path.join(cleanedDirectory, `${value}.webp`);
    fs.writeFileSync(savedPath, content);
    fs.writeFileSync(cleanedPath, `clean ${content}`);
    const asset = store.addAsset({ projectId: previous.id, sourceName: "original.png", relativePath, savedPath });
    store.setAssetReview(asset.id, "manual", cleanedPath);
    return store.getAsset(asset.id);
  }
  return {
    previous, originalDirectory, cleanedDirectory, addAsset,
    get store() { return store; },
    reopen() {
      store.close();
      store = new Store(databasePath);
      return store;
    }
  };
}

test("3,001개 에셋의 저장값이 한꺼번에 바뀌어도 표시명으로 새 경로를 찾는다", async () => {
  const pairs = Array.from({ length: 3001 }, (_, index) => [`표정 ${index}`, `old-${index}`]);
  const previous = projectWithValues({ savePath: path.resolve("sample") }, pairs);
  const next = projectWithValues(previous, pairs.map(([label], index) => [label, `new-${index}`]).reverse());
  const assets = pairs.map(([, value], index) => ({ id: String(index), relativePath: `${value}.png` }));
  const { changes, summary } = await planAssetRenames(previous, next, assets);
  assert.equal(summary.count, 3001);
  assert.equal(summary.unmatched, 0);
  assert.equal(changes[25].relativePath, "new-25.png");
  assert.equal(changes.at(-1).relativePath, "new-3000.png");
});

test("서로의 이름을 쓰는 에셋의 원본과 검열본을 교환하고 DB 경로를 갱신한다", async (t) => {
  const { store, previous, originalDirectory, cleanedDirectory, addAsset } = fixture(t);
  const first = addAsset("01", "smile");
  addAsset("02", "surprise");
  const next = projectWithValues(previous, [["놀람", "01"], ["웃음", "02"]]);
  const assets = store.listAssets(previous.id);
  const { changes, summary } = await inspectAssetRenamePlan(previous, next, assets);
  assert.equal(summary.originals, 2);
  assert.equal(summary.cleaned, 2);
  const progress = [];
  await applyAssetRenames(store, previous, next, assets, changes, (...event) => progress.push(event));
  assert.equal(fs.readFileSync(path.join(originalDirectory, "02.png"), "utf8"), "smile");
  assert.equal(fs.readFileSync(path.join(originalDirectory, "01.png"), "utf8"), "surprise");
  assert.equal(fs.readFileSync(path.join(cleanedDirectory, "02.webp"), "utf8"), "clean smile");
  assert.equal(store.getAsset(first.id).cleanedPath, path.join(cleanedDirectory, "02.webp"));
  assert.equal(store.getAsset(first.id).reviewStatus, "manual");
  const savedValues = store.getProject(previous.id).tags[0].values.map(({ label, value }) => [label, value]);
  assert.deepEqual(savedValues, [["놀람", "01"], ["웃음", "02"]]);
  assert.deepEqual(store.listAssetRenameJobs(), []);
  assert.deepEqual(progress.filter(([phase, completed, total]) => ["staging", "placing"].includes(phase) && completed === total), [
    ["staging", 4, 4], ["placing", 4, 4]
  ]);
});

test("표시명이 없어진 에셋은 건너뛰고 매칭된 에셋에는 새 폴더 경로를 적용한다", async (t) => {
  const { store, previous, originalDirectory, cleanedDirectory, addAsset } = fixture(t);
  const removed = addAsset("01", "smile");
  const kept = addAsset("02", "surprise");
  const next = {
    ...projectWithValues(previous, [["미소", "03"], ["놀람", "04"]]),
    pathTemplate: "new/{tag:expression}.{extension}"
  };
  const assets = store.listAssets(previous.id);
  const { changes, summary } = await inspectAssetRenamePlan(previous, next, assets);
  assert.equal(summary.count, 1);
  assert.equal(summary.unmatched, 1);
  await applyAssetRenames(store, previous, next, assets, changes, () => {});
  assert.equal(fs.readFileSync(removed.savedPath, "utf8"), "smile");
  assert.equal(fs.readFileSync(path.join(originalDirectory, "new", "04.png"), "utf8"), "surprise");
  assert.equal(store.getAsset(kept.id).cleanedPath, path.join(cleanedDirectory, "new", "04.webp"));
});

test("확인창은 디스크에 있는 원본과 검열본을 따로 세고 원본이 없는 등록 항목은 제외한다", async (t) => {
  const { store, previous, addAsset } = fixture(t);
  const missing = addAsset("01", "smile");
  const present = addAsset("02", "surprise");
  const next = projectWithValues(previous, [["웃음", "03"], ["놀람", "04"]]);
  fs.unlinkSync(missing.savedPath);
  fs.unlinkSync(present.cleanedPath);
  store.setAssetReview(present.id, "unreviewed", "");
  const assets = store.listAssets(previous.id);
  const { changes, summary } = await inspectAssetRenamePlan(previous, next, assets);
  assert.equal(summary.count, 1);
  assert.equal(summary.originals, 1);
  assert.equal(summary.cleaned, 0);
  assert.equal(summary.missing, 1);
  assert.equal(changes[0].asset.id, present.id);
  await applyAssetRenames(store, previous, next, assets, changes, () => {});
  assert.equal(store.getAsset(present.id).relativePath, "04.png");
  assert.equal(store.getAsset(missing.id).relativePath, "01.png");
});

test("대상 파일이 이미 있으면 이름 변경을 시작하기 전에 중단한다", async (t) => {
  const { store, previous, originalDirectory, addAsset } = fixture(t);
  const first = addAsset("01", "smile");
  fs.writeFileSync(path.join(originalDirectory, "new.png"), "external");
  const next = projectWithValues(previous, [["웃음", "new"], ["놀람", "02"]]);
  const assets = store.listAssets(previous.id);
  const { changes } = await inspectAssetRenamePlan(previous, next, assets);
  await assert.rejects(applyAssetRenames(store, previous, next, assets, changes, () => {}), /이미 사용 중인 파일/);
  assert.equal(fs.readFileSync(first.savedPath, "utf8"), "smile");
  assert.equal(fs.readFileSync(path.join(originalDirectory, "new.png"), "utf8"), "external");
  assert.deepEqual(store.listAssetRenameJobs(), []);
});

test("DB 저장에 실패하면 이동한 원본과 검열본을 모두 원래 이름으로 돌린다", async (t) => {
  const { store, previous, addAsset } = fixture(t);
  const first = addAsset("01", "smile");
  const second = addAsset("02", "surprise");
  const next = projectWithValues(previous, [["웃음", "02"], ["놀람", "01"]]);
  const assets = store.listAssets(previous.id);
  const { changes } = await inspectAssetRenamePlan(previous, next, assets);
  store.db.exec("CREATE TRIGGER fail_asset_rename BEFORE UPDATE OF relative_path ON assets BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  await assert.rejects(applyAssetRenames(store, previous, next, assets, changes, () => {}), /test failure/);
  assert.equal(fs.readFileSync(first.savedPath, "utf8"), "smile");
  assert.equal(fs.readFileSync(second.savedPath, "utf8"), "surprise");
  assert.equal(fs.readFileSync(first.cleanedPath, "utf8"), "clean smile");
  assert.equal(store.getAsset(first.id).relativePath, "01.png");
  assert.deepEqual(store.getProject(previous.id).tags, previous.tags);
  assert.deepEqual(store.listAssetRenameJobs(), []);
});

test("앱을 다시 열면 최종 이름으로 옮기다 중단된 작업을 복구한다", async (t) => {
  const data = fixture(t);
  const first = data.addAsset("01", "smile");
  const second = data.addAsset("02", "surprise");
  const moves = [
    { source: first.savedPath, destination: second.savedPath, temporary: path.join(data.originalDirectory, ".first.tmp") },
    { source: second.savedPath, destination: first.savedPath, temporary: path.join(data.originalDirectory, ".second.tmp") }
  ];
  data.store.recordAssetRenameJob({ projectId: data.previous.id, phase: "staging", moves });
  for (const move of moves) fs.renameSync(move.source, move.temporary);
  data.store.setAssetRenamePhase(data.previous.id, "placing");
  fs.renameSync(moves[0].temporary, moves[0].destination);
  const reopened = data.reopen();
  await recoverAssetRenames(reopened, reopened.listAssetRenameJobs()[0]);
  assert.equal(fs.readFileSync(first.savedPath, "utf8"), "smile");
  assert.equal(fs.readFileSync(second.savedPath, "utf8"), "surprise");
  assert.deepEqual(reopened.listAssetRenameJobs(), []);
});
