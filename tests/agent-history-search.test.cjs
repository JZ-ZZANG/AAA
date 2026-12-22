const test = require("node:test");
const assert = require("node:assert/strict");
const { historyRanges } = require("../src/renderer/features/agent/history-search.ts");
const { findExpression } = require("../src/renderer/components/prompt-search.ts");

function search(t, blocks, query, options = {}) {
  const previous = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  t.after(() => {
    if (previous) globalThis.NodeFilter = previous;
    else delete globalThis.NodeFilter;
  });
  const feed = {
    querySelectorAll: () => blocks.map((parts) => ({ parts, textContent: parts.join("") })),
    ownerDocument: {
      createTreeWalker(block) {
        let i = 0;
        return { nextNode: () => i < block.parts.length ? { textContent: block.parts[i++] } : null };
      },
      createRange: () => ({
        setStart(node, offset) { this.start = [node.textContent, offset]; },
        setEnd(node, offset) { this.end = [node.textContent, offset]; }
      })
    }
  };
  return historyRanges(feed, findExpression(query, options));
}

test("채팅 기록에서 인라인 강조를 가로지르는 문구와 이모지 뒤의 반복 문구를 찾는다", (t) => {
  const ranges = search(t, [["🌙달", "빛", "과 달빛"]], "달빛");
  assert.deepEqual(ranges.map(({ start, end }) => [start, end]), [
    [["🌙달", 2], ["빛", 1]],
    [["과 달빛", 2], ["과 달빛", 4]]
  ]);
});

test("서로 다른 메시지나 문단을 이어 붙여 검색하지 않는다", (t) => {
  assert.equal(search(t, [["달"], ["빛"]], "달빛").length, 0);
});

test("같은 표현이 연속된 서식 경계와 여러 답변에서 각각 강조된다", (t) => {
  const ranges = search(t, [["a", "A"], ["a"]], "a");
  assert.deepEqual(ranges.map(({ start }) => start), [["a", 0], ["A", 0], ["a", 0]]);
});

test("채팅 정규식은 보이는 글자가 없는 일치를 건너뛴다", (t) => {
  assert.equal(search(t, [["본문"]], "^", { regex: true }).length, 0);
});
