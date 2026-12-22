// 화면에 표시된 문단 안에서만 검색한다. 강조·인라인 코드로 분리된 글자는 이어서 비교한다.
export function historyRanges(feed: HTMLElement, expression: RegExp) {
  const blocks = feed.querySelectorAll(
    ".agent-question-text, [data-message-id] .agent-markdown :is(h1, h2, h3, h4, h5, h6, p > span, blockquote > span, li, th, td, pre > code)"
  );
  const ranges: Range[] = [];
  for (const block of blocks) {
    const walker = feed.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    let offset = 0;
    function locate(position: number, start = false): [Node, number] {
      while (position > offset + node.textContent.length || (start && position === offset + node.textContent.length)) {
        offset += node.textContent.length;
        node = walker.nextNode();
      }
      return [node, position - offset];
    }
    for (const hit of block.textContent.matchAll(expression)) {
      if (!hit[0].length) continue;
      const range = feed.ownerDocument.createRange();
      range.setStart(...locate(hit.index, true));
      range.setEnd(...locate(hit.index + hit[0].length));
      ranges.push(range);
    }
  }
  return ranges;
}
