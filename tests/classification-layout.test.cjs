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

test("구간이 지정된 분류 화면에 독립 저장 규칙의 카드가 섞이지 않는다", async () => {
  const { classificationProjectAreas, classificationRulesForSelection, combinations } = await import("../src/renderer/features/classification/layout.ts");
  const { classificationPathRules, storedRule } = await import("../src/renderer/features/classification/path-rule-editor.ts");
  const values = (start, end) => Array.from({ length: end - start + 1 }, (_, index) => {
    const value = String(start + index).padStart(3, "0");
    return { id: value, value };
  });
  const tags = [
    { id: "category", name: "규칙1", groupBreaks: [2], values: ["A", "B", "C"].map((value) => ({ id: value, value })) },
    { id: "scene", name: "규칙2", values: values(1, 300) },
    { id: "extra", name: "규칙3", values: values(901, 999) }
  ];
  const firstPath = "{규칙1_1}/{규칙2}";
  for (const [secondPath, commonCount, firstCommonValue] of [["{규칙2}", 300, "001"], ["{규칙3}", 99, "901"]]) {
    const templates = [firstPath, secondPath].map((rule) => storedRule(rule, tags));
    const rules = classificationPathRules(templates.join("\n"), tags);
    const { ruleTags, cardTagIds } = classificationProjectAreas(tags, rules, {});
    const cardsFor = (category) => classificationRulesForSelection(rules, ruleTags, cardTagIds, { category })
      .flatMap((rule) => combinations(rule.tags.filter((tag) => cardTagIds.includes(tag.id))).map((card) => ({ ...card, ruleId: rule.id })));
    for (const category of ["A", "B"]) {
      const cards = cardsFor(category);
      assert.equal(cards.length, 300);
      assert.ok(cards.every((card) => card.ruleId === templates[0]));
      assert.equal(cards.at(-1).selections.scene, "300");
    }
    const commonCards = cardsFor("C");
    assert.equal(commonCards.length, commonCount);
    assert.ok(commonCards.every((card) => card.ruleId === templates[1]));
    assert.equal(commonCards[0].labels[0], firstCommonValue);
  }
});

test("모든 분류 값에 구간 규칙이 있어도 독립 규칙에 접근할 수 있다", async () => {
  const { classificationRulesForSelection } = await import("../src/renderer/features/classification/layout.ts");
  const a = { id: "a", value: "A" };
  const b = { id: "b", value: "B" };
  const tags = [{ id: "category", values: [a, b] }];
  const first = { tags: [{ id: "category", values: [a] }], groupTagIds: ["category"] };
  const second = { tags: [{ id: "category", values: [b] }], groupTagIds: ["category"] };
  const standalone = { tags: [], groupTagIds: [] };
  assert.deepEqual(classificationRulesForSelection([first, second, standalone], tags, [], { category: "a" }), [first, standalone]);
});

test("검열 목록은 설정한 사이드바, 상단바, 카드 순서대로 존재하는 에셋만 묶는다", async () => {
  const { classificationAssetGroups, classificationProjectAreas } = await import("../src/renderer/features/classification/layout.ts");
  const tags = ["face", "pose", "character"].map((id) => ({
    id, name: id, values: ["z", "a"].map((value) => ({ id: value, label: id + value, value }))
  }));
  const rules = [{ tags, groupTagIds: [] }];
  const areas = classificationProjectAreas(tags, rules, { sidebarTagIds: ["character"], topbarTagIds: ["pose"] });
  const assets = ["aaa", "azz", "zza", "zzz", "zaz"].map((id) => ({
    id, ruleIndex: 0, selections: { character: id[0], pose: id[1], face: id[2] }
  }));
  const groups = classificationAssetGroups(assets, rules, areas);
  assert.deepEqual(groups.map((group) => group.label), ["characterz", "charactera"]);
  assert.deepEqual(groups.map((group) => group.assets.map((asset) => asset.id)), [["zzz", "zza", "zaz"], ["azz", "aaa"]]);
});

test("검열 목록에서 구간 밖의 독립 저장 규칙도 분류 화면과 같은 항목에 배치한다", async () => {
  const { classificationAssetGroups, classificationProjectAreas } = await import("../src/renderer/features/classification/layout.ts");
  const { classificationPathRules } = await import("../src/renderer/features/classification/path-rule-editor.ts");
  const tags = [
    { id: "category", name: "종류", groupBreaks: [1], values: [{ id: "a", value: "A" }, { id: "b", value: "B" }] },
    { id: "scene", name: "장면", values: [{ id: "one", value: "01" }] }
  ];
  const rules = classificationPathRules("{group:category:2}/{tag:scene}.{extension}\n{tag:scene}.{extension}", tags);
  const areas = classificationProjectAreas(tags, rules, {});
  const assets = [
    { ruleIndex: 0, selections: { category: "b", scene: "one" } },
    { ruleIndex: 1, selections: { scene: "one" } }
  ];
  const groups = classificationAssetGroups(assets, rules, areas);
  assert.deepEqual(groups.map((group) => group.label), ["A", "B"]);
  assert.deepEqual(groups.flatMap((group) => group.assets), [assets[1], assets[0]]);
});
