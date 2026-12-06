const test = require("node:test");
const assert = require("node:assert/strict");

const rangeModule = import("../src/renderer/features/classification/number-range.ts");
const editorModule = import("../src/renderer/features/classification/path-rule-editor.ts");

test("숫자만 입력한 범위는 기존처럼 0을 유지하며 펼친다", async () => {
  const { expandNumberRange, findNumberRange, parseNumberRange } = await rangeModule;
  const range = findNumberRange(["기쁨=01..99", "---", "008..010"], 16);
  assert.equal(range.fill, false);
  assert.deepEqual(expandNumberRange(range), ["008", "009", "010"]);
  assert.equal(parseNumberRange("1..1001"), null);
  assert.equal(parseNumberRange("기쁨=99..01"), null);
  assert.equal(parseNumberRange("=1..10"), null);
});

test("이름 뒤에 붙인 범위는 해당 항목부터 목록 끝까지 채우고 ID와 구분선을 유지한다", async () => {
  const { fillNumberRange, findNumberRange } = await rangeModule;
  const { parseTagValues, tagValueLines } = await editorModule;
  const text = "기존=00\n---\n기쁨=0001..9999\n슬픔\n\n---\n분노\n공포";
  let nextId = 0;
  const tag = parseTagValues({ values: [] }, text, () => String(nextId++));
  const range = findNumberRange(tagValueLines(tag), text.indexOf("기쁨"));
  const result = fillNumberRange(tag.values, 1, range, false);

  assert.equal(range.fill, true);
  assert.equal(result.count, 4);
  assert.equal(result.hasAssignedValues, false);
  assert.equal(result.duplicate, undefined);
  assert.equal(tagValueLines({ ...tag, values: result.values }).join("\n"), "기존=00\n---\n기쁨=0001\n슬픔=0002\n\n---\n분노=0003\n공포=0004");
  assert.deepEqual(result.values.map(({ id }) => id), tag.values.map(({ id }) => id));
});

test("덮어쓰기는 범위 안의 값만 바꾸고 건너뛰기는 기존 항목과 번호를 보존한다", async () => {
  const { fillNumberRange, parseNumberRange } = await rangeModule;
  const { parseTagValues } = await editorModule;
  const text = "기쁨=01..04\n슬픔=03\n분노\n공포=67\n긴장\n안도\n놀람=99";
  const tag = parseTagValues({ values: [] }, text, () => "");
  const range = parseNumberRange("기쁨=01..04");
  const overwrite = fillNumberRange(tag.values, 0, range, false);
  const skip = fillNumberRange(tag.values, 0, range, true);

  assert.equal(overwrite.hasAssignedValues, true);
  assert.deepEqual(overwrite.values.map(({ value }) => value), ["01", "02", "03", "04", "긴장", "안도", "99"]);
  assert.equal(skip.duplicate, undefined);
  assert.deepEqual(skip.values.map(({ value }) => value), ["01", "03", "02", "67", "04", "안도", "99"]);
});

test("채울 범위 밖의 값과 겹치면 충돌을 반환한다", async () => {
  const { fillNumberRange, parseNumberRange } = await rangeModule;
  const { parseTagValues } = await editorModule;
  const tag = parseTagValues({ values: [] }, "기존=02\n기쁨=01..02\n슬픔", () => "");
  const range = parseNumberRange("기쁨=01..02");
  const result = fillNumberRange(tag.values, 1, range, false);

  assert.equal(result.hasAssignedValues, false);
  assert.equal(result.duplicate, "02");
});
