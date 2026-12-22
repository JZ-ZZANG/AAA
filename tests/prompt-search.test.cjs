const test = require("node:test");
const assert = require("node:assert/strict");
const search = import("../src/renderer/components/prompt-search.ts");
const defaults = { matchCase: false, wholeWord: false, regex: false };

test("기본 찾기는 마크다운 및 정규식 문자를 그대로 비교하고 빈 줄과 이모지의 위치를 반영한다", async () => {
  const { findInPrompt } = await search;
  const phrase = "[A.*+?^$()|{}\\] <&>";
  const prefix = "# 제목\n\n🎉 ";
  const text = prefix + phrase;
  assert.deepEqual(findInPrompt(text, phrase.toLowerCase(), defaults).matches, [{ start: prefix.length, end: text.length }]);
  assert.equal(findInPrompt(text, phrase.toLowerCase(), { ...defaults, matchCase: true }).matches.length, 0);
});

test("한글 단어의 조사와 숫자, 밑줄은 단어 경계로 취급하지 않는다", async () => {
  const { findInPrompt } = await search;
  const text = "별 별을 작은별 별2 별_ (별) 별!";
  const { matches } = findInPrompt(text, "별", { ...defaults, wholeWord: true });
  assert.deepEqual(matches.map(({ start }) => start), [0, text.indexOf("(별)") + 1, text.lastIndexOf("별")]);
});

test("개별 바꾸기는 선택한 일치 항목만 수정하고 일반 문자열의 $ 기호를 보존한다", async () => {
  const { findInPrompt, replacementEdit } = await search;
  const text = "하나 하나 하나";
  const { matches, expression } = findInPrompt(text, "하나", defaults);
  assert.deepEqual(replacementEdit(text, expression, "$&", false, matches[1]), { start: 3, end: 5, inserted: "$&" });
  assert.equal(replacementEdit(text, expression, "", false).inserted, "  ");
  assert.equal(replacementEdit(text, expression, "하나둘", false).inserted, "하나둘 하나둘 하나둘");
});

test("정규식 캡처와 전후 문맥을 개별 및 전체 바꾸기에 동일하게 반영한다", async () => {
  const { findInPrompt, replacementEdit } = await search;
  const text = "A1 A22 B3";
  const { matches, expression } = findInPrompt(text, "(?<=A)(\\d+)", { ...defaults, regex: true });
  assert.deepEqual(replacementEdit(text, expression, "[$1]", true, matches[1]), { start: 4, end: 6, inserted: "[22]" });
  assert.equal(replacementEdit(text, expression, "[$1]", true).inserted, "A[1] A[22] B3");
});

test("빈 검색어, 잘못된 정규식, 길이가 0인 줄 시작 패턴을 처리한다", async () => {
  const { findInPrompt, replacementEdit } = await search;
  const options = { ...defaults, regex: true };
  const text = "가\n\n나";
  assert.deepEqual(findInPrompt(text, "", options).matches, []);
  assert.equal(findInPrompt(text, "(", options).invalid, true);
  const { matches, expression } = findInPrompt(text, "^", options);
  assert.equal(matches.length, 3);
  assert.equal(replacementEdit(text, expression, "- ", true).inserted, "- 가\n- \n- 나");
});
