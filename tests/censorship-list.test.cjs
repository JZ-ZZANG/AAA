const test = require("node:test");
const assert = require("node:assert/strict");

const groups = ["a", "b", "c"].map((key) => ({
  key, label: key,
  assets: [
    { id: key + "1", reviewStatus: "manual" },
    { id: key + "2", reviewStatus: "unreviewed" }
  ]
}));
const options = { filter: "all", selectedId: "b1", listEditing: false, collapsedGroups: new Set(["b"]) };

test("수동완료 1,000건은 순차 처리하고 모든 결과와 실패 건수를 진행률에 반영한다", async () => {
  const { completeManualSelection } = await import("../src/renderer/features/censorship/asset-list.ts");
  const ids = Array.from({ length: 1000 }, (_, index) => String(index));
  let running = 0;
  let peak = 0;
  let reported = 0;
  const failures = await completeManualSelection(ids, async (id) => {
    running++;
    peak = Math.max(peak, running);
    await Promise.resolve();
    running--;
    return id !== "499";
  }, (completed, failed) => {
    assert.equal(completed, ++reported);
    assert.equal(failed, completed >= 500 ? 1 : 0);
  });
  assert.equal(peak, 1);
  assert.equal(reported, ids.length);
  assert.deepEqual(failures.map(({ id }) => id), ["499"]);
});

test("선택한 이미지의 카테고리를 접어도 편집을 유지하고 앞뒤의 펼친 항목으로 이동한다", async () => {
  const { censorshipList } = await import("../src/renderer/features/censorship/asset-list.ts");
  const list = censorshipList(groups, options);
  assert.equal(list.selected.id, "b1");
  assert.equal(list.previousId, "a2");
  assert.equal(list.nextId, "c1");
  assert.deepEqual(list.visibleListIds, ["a1", "a2", "c1", "c2"]);
  const reopened = censorshipList(groups, { ...options, collapsedGroups: new Set() });
  assert.equal(reopened.nextId, "b2");
});

test("상태가 바뀐 현재 이미지는 제자리에 유지하고 목록 편집은 필터와 접기 상태를 모두 반영한다", async () => {
  const { censorshipList } = await import("../src/renderer/features/censorship/asset-list.ts");
  const filtered = { ...options, filter: "unreviewed", selectedId: "c1" };
  assert.deepEqual(censorshipList(groups, filtered).visibleListIds, ["a2", "c1", "c2"]);
  const editing = censorshipList(groups, { ...filtered, listEditing: true });
  assert.deepEqual(editing.visibleListIds, ["a2", "c2"]);
  assert.equal(editing.filteredGroups[1].collapsed, true);
});

test("모두 접으면 이동과 전체 선택 대상이 없고 필터 결과가 없으면 빈 목록을 표시한다", async () => {
  const { censorshipList } = await import("../src/renderer/features/censorship/asset-list.ts");
  const closed = censorshipList(groups, { ...options, collapsedGroups: new Set(["a", "b", "c"]) });
  assert.equal(closed.selected.id, "b1");
  assert.equal(closed.previousId, undefined);
  assert.equal(closed.nextId, undefined);
  assert.deepEqual(closed.visibleListIds, []);
  const empty = censorshipList(groups, { ...options, filter: "failed", selectedId: "" });
  assert.deepEqual(empty.filteredGroups, []);
  assert.equal(empty.selected, undefined);
});
