const test = require("node:test");
const assert = require("node:assert/strict");

test("분류 기준은 기본적으로 첫 항목을 사이드바, 중간 항목을 상단바, 마지막 항목을 카드에 배치한다", async () => {
  const { classificationTagAreas } = await import("../src/renderer/features/classification/layout.ts");
  const tags = [{ id: "character" }, { id: "pose" }, { id: "expression" }];
  assert.deepEqual(classificationTagAreas(tags), {
    sidebarTagIds: ["character"],
    cardTagIds: ["expression"],
    topbarTagIds: ["pose"]
  });
  assert.deepEqual(classificationTagAreas(tags.slice(0, 2)), {
    sidebarTagIds: ["character"],
    cardTagIds: ["pose"],
    topbarTagIds: []
  });
  assert.deepEqual(classificationTagAreas(tags.slice(0, 1)), {
    sidebarTagIds: ["character"],
    cardTagIds: [],
    topbarTagIds: []
  });
});

test("저장한 분류 영역 배치를 적용하고 중복 및 삭제된 기준을 제거한다", async () => {
  const { classificationTagAreas } = await import("../src/renderer/features/classification/layout.ts");
  const tags = [{ id: "character" }, { id: "pose" }, { id: "expression" }];
  assert.deepEqual(classificationTagAreas(tags, {
    sidebarTagIds: ["pose", "pose", "deleted"],
    topbarTagIds: ["pose", "character"]
  }), {
    sidebarTagIds: ["pose"],
    cardTagIds: ["expression"],
    topbarTagIds: ["character"]
  });
});

test("구분선으로 나눈 분류 값과 여러 저장 규칙이 기존 분류 화면을 함께 사용한다", async () => {
  const { classificationProjectAreas } = await import("../src/renderer/features/classification/layout.ts");
  const { classificationPathRules, editableRule, pathRuleTokens, storedRule } = await import("../src/renderer/features/classification/path-rule-editor.ts");
  const tags = [
    { id: "category", name: "분류기준1", groupBreaks: [2], values: [{ id: "a", value: "first" }, { id: "b", value: "second" }, { id: "c", value: "third" }] },
    { id: "regular", name: "분류기준2", values: [{ id: "idle", value: "idle" }] },
    { id: "extra", name: "분류기준3", values: [{ id: "logo", value: "logo" }] }
  ];
  const pathTexts = ["{분류기준1_1}/{분류기준2}", "{분류기준1_2}/{분류기준3}"];
  const templates = pathTexts.map((text) => storedRule(text, tags));
  assert.deepEqual(templates, ["{group:category:1}/{tag:regular}.{extension}", "{group:category:2}/{tag:extra}.{extension}"]);
  assert.deepEqual(templates.map((template) => editableRule(template, tags)), pathTexts);
  assert.deepEqual(pathRuleTokens(tags).map((item) => item.name), ["분류기준1", "분류기준1_1", "분류기준1_2", "분류기준2", "분류기준3"]);
  const rules = classificationPathRules(templates.join("\n"), tags);
  assert.deepEqual(rules.map((rule) => rule.tags[0].values.map((value) => value.id)), [["a", "b"], ["c"]]);
  const areas = classificationProjectAreas(tags, rules, {});
  assert.deepEqual(areas.sidebarTagIds, ["category"]);
  assert.deepEqual(areas.topbarTagIds, []);
  assert.deepEqual(areas.cardTagIds, ["regular", "extra"]);
  assert.equal(areas.ruleTags[0].values.length, 3);
});

test("여러 구분선을 입력해도 값 ID와 빈 구간이 보존된다", async () => {
  const { classificationPathRules, parseTagValues, tagValueLines } = await import("../src/renderer/features/classification/path-rule-editor.ts");
  const tag = { id: "category", name: "분류", values: [{ id: "a", label: "A", value: "first" }, { id: "b", label: "B", value: "second" }] };
  const text = "B=second\n---\n---\nA=first\n---";
  const result = { ...tag, ...parseTagValues(tag, text, () => "new-id") };
  assert.deepEqual(result.groupBreaks, [1, 1, 2]);
  assert.deepEqual(result.values.map((value) => value.id), ["b", "a"]);
  assert.equal(tagValueLines(result).join("\n"), text);
  const literal = { values: [{ id: "literal", label: "---", value: "---" }] };
  assert.deepEqual(parseTagValues(literal, tagValueLines(literal).join("\n"), () => "new-id"), { ...literal, groupBreaks: [] });
  const rules = classificationPathRules("{group:category:1}.{extension}\n{group:category:2}.{extension}\n{group:category:3}.{extension}\n{group:category:4}.{extension}", [result]);
  assert.deepEqual(rules.map((rule) => rule.tags[0].values.map((value) => value.id)), [["b"], [], ["a"], []]);
});
