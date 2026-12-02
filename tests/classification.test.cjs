const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { copyClassifiedAsset, renderRelativePath } = require("../electron-dist/classification.cjs");
const { classificationCards, findPathRuleCollision, projectPathMatcher } = require("../electron-dist/asset-path-rules.cjs");
const { calculateAssetProgress } = require("../electron-dist/asset-progress.cjs");

test("같은 분류 기준을 경로에 반복하면 구간 안에서도 같은 값을 사용한다", () => {
  const project = {
    name: "작품",
    pathTemplate: "{group:scene:1}_{tag:scene}.{extension}",
    tags: [{
      id: "scene", name: "상황", groupBreaks: [2],
      values: [{ id: "walk", value: "walk" }, { id: "idle", value: "idle" }, { id: "run", value: "run" }]
    }]
  };
  assert.equal(calculateAssetProgress(project, []).total, 2);
  const matches = projectPathMatcher(project);
  assert.equal(matches("walk_walk.png"), true);
  assert.equal(matches("walk_idle.png"), false);
  assert.equal(matches("run_run.png"), false);
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aaa-classification-"));
  const source = path.join(root, "source.png");
  fs.writeFileSync(source, Buffer.from("test-image"));
  const project = {
    savePath: path.join(root, "output"),
    pathTemplate: "{tag:character}/{tag:expression}.{extension}",
    tags: [
      { id: "character", name: "캐릭터", values: [{ id: "char-a", value: "A" }] },
      { id: "expression", name: "표정", values: [{ id: "face-1", value: "01" }] }
    ]
  };
  return { root, source, sourcePath: source, project, selections: { character: "char-a", expression: "face-1" } };
}

test("태그와 확장자로 상대 경로를 만든다", () => {
  const data = fixture();
  try { assert.equal(renderRelativePath(data.project, data.selections, data.source), path.join("A", "01.png")); }
  finally { fs.rmSync(data.root, { recursive: true, force: true }); }
});

test("저장 규칙에서 사용하지 않은 분류 기준은 선택하지 않아도 된다", () => {
  const data = fixture();
  data.project.tags.push({ id: "unused", name: "나중에 사용할 기준", values: [{ id: "unused-1", value: "보류" }] });
  try {
    assert.equal(renderRelativePath(data.project, data.selections, data.sourcePath), path.join("A", "01.png"));
  } finally {
    fs.rmSync(data.root, { recursive: true, force: true });
  }
});

test("원본을 유지하고 대상 경로에 복사한다", async () => {
  const data = fixture();
  try {
    const result = await copyClassifiedAsset(data);
    assert.equal(result.collision, false);
    assert.equal(result.destination, path.join(data.project.savePath, "origin_asset", "A", "01.png"));
    assert.equal(fs.readFileSync(data.source, "utf8"), "test-image");
    assert.equal(fs.readFileSync(result.destination, "utf8"), "test-image");
  } finally { fs.rmSync(data.root, { recursive: true, force: true }); }
});

test("기존 대상 파일을 확인 없이 덮어쓰지 않는다", async () => {
  const data = fixture();
  try {
    await copyClassifiedAsset(data);
    const second = await copyClassifiedAsset(data);
    assert.equal(second.collision, true);
  } finally { fs.rmSync(data.root, { recursive: true, force: true }); }
});

test("원본 확장자를 유지해서 복사한다", async () => {
  const data = fixture();
  try {
    const jpgSource = path.join(data.root, "replacement.jpg");
    fs.writeFileSync(jpgSource, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    const replaced = await copyClassifiedAsset({ ...data, sourcePath: jpgSource, overwrite: true });
    assert.equal(path.extname(replaced.destination), ".jpg");
    assert.deepEqual(fs.readFileSync(replaced.destination), fs.readFileSync(jpgSource));
  } finally { fs.rmSync(data.root, { recursive: true, force: true }); }
});

test("저장 루트를 벗어나는 규칙을 거부한다", async () => {
  const data = fixture();
  data.project.pathTemplate = "../outside.{extension}";
  try { await assert.rejects(() => copyClassifiedAsset(data), /사용할 수 없는|저장 위치 밖/); }
  finally { fs.rmSync(data.root, { recursive: true, force: true }); }
});

test("분류 카드, 작업률, 검열 목록은 빈 태그 값과 점이 들어간 파일명을 같은 경로로 본다", async (t) => {
  const data = fixture();
  t.after(() => fs.rmSync(data.root, { recursive: true, force: true }));
  const { project } = data;
  project.censorshipConfig = { enabled: true };
  project.pathTemplate = "{tag:character}\\{tag:partner}{tag:expression}.{extension}";
  project.tags[1].values = [{ id: "face-1", label: "표정 1", value: "pose.v2" }];
  project.tags.push({ id: "partner", name: "상대", values: [{ id: "none", label: "없음", value: "" }, { id: "partner-a", label: "상대 A", value: "B" }] });
  project.tags.push({ id: "unused", values: [{ id: "unused-a", value: "분류에 사용하지 않음" }] });
  data.selections.partner = "none";
  const { relativePath } = await copyClassifiedAsset(data);
  assert.equal(relativePath, path.join("A", "pose.v2.png"));
  const reviewedAsset = { id: "a", relativePath: "a/POSE.v2.webp", reviewStatus: "manual" };
  const assets = [reviewedAsset, { id: "extra", relativePath: "other/pose.v2.png", reviewStatus: "auto" }];
  assert.deepEqual(classificationCards(project, assets, [data.selections, { ...data.selections, partner: "partner-a" }]), [
    { asset: reviewedAsset, name: "POSE.v2.webp" },
    { asset: null, name: "Bpose.v2" }
  ]);
  const matches = projectPathMatcher(project);
  assert.deepEqual(assets.filter((asset) => matches(asset.relativePath)), [reviewedAsset]);
  const progress = calculateAssetProgress(project, assets);
  assert.equal(progress.total, 2);
  assert.equal(progress.overallTotal, 4);
  assert.equal(progress.classified, 1);
  assert.equal(progress.censored, 1);
  assert.deepEqual(progress.groups[0].incomplete.map(({ label, state }) => ({ label, state })), [{ label: "Bpose.v2", state: "unclassified" }]);
  project.tags[1].values.push({ id: "ambiguous", label: "충돌 표정", value: "Bpose.v2" });
  assert.equal(findPathRuleCollision(project.tags, project.pathTemplate)?.path, "A/Bpose.v2.png");
});

test("검열 목록은 대소문자와 구분자 차이를 허용하고 규칙에 없는 경로를 제외한다", () => {
  const project = {
    pathTemplate: "{tag:character}/{tag:pose}.{extension}",
    tags: [
      { id: "character", values: [{ value: "alice" }, { value: "bob" }] },
      { id: "pose", values: [{ value: "idle" }, { value: "run" }] },
      { id: "unused", values: [{ value: "ignored" }] }
    ]
  };
  const matches = projectPathMatcher(project);
  assert.equal(matches("ALICE\\run.png"), true);
  assert.equal(matches("bob/idle.webp"), true);
  assert.equal(matches("charlie/idle.png"), false);
  assert.equal(matches("alice/jump.png"), false);
  const matchesImage = projectPathMatcher(project, { requireImageExtension: true });
  assert.equal(matchesImage("bob/idle.bmp"), true);
  assert.equal(matchesImage("bob/idle.txt"), false);
});
