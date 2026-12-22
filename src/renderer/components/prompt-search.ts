export type FindOptions = { matchCase: boolean; wholeWord: boolean; regex: boolean };
export type FindMatch = { start: number; end: number };

export function findExpression(query: string, options: FindOptions) {
  if (!query) return null;
  let source = options.regex ? query : query.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
  if (options.wholeWord) {
    const word = "[\\p{L}\\p{M}\\p{N}_]";
    source = "(?<!" + word + ")(?:" + source + ")(?!" + word + ")";
  }
  try {
    return new RegExp(source, options.matchCase ? "gmu" : "gimu");
  } catch {
    return null;
  }
}

export function findInPrompt(text: string, query: string, options: FindOptions) {
  const matches: FindMatch[] = [];
  const expression = findExpression(query, options);
  if (!expression) return { matches, expression, invalid: !!query };
  for (const match of text.matchAll(expression)) {
    matches.push({ start: match.index, end: match.index + match[0].length });
  }
  return { matches, expression, invalid: false };
}

export function replacementEdit(text: string, expression: RegExp, replacement: string, regex: boolean, current?: FindMatch) {
  // 한 건만 바꿀 때도 원문 전체를 대상으로 해야 전후방 탐색과 캡처 그룹이 유지된다.
  const pattern = current ? new RegExp(expression.source, expression.flags.replace("g", "y")) : expression;
  if (current) pattern.lastIndex = current.start;
  const updated = regex ? text.replace(pattern, replacement) : text.replace(pattern, () => replacement);
  const { start, end } = current ?? { start: 0, end: text.length };
  const inserted = updated.slice(start, updated.length - (text.length - end));
  return { start, end, inserted };
}
