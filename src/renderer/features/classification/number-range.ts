import type { TagValue } from "./path-rule-editor";

const MAX_RANGE_ITEMS = 1000;

export function parseNumberRange(line: string) {
  if (line.includes("\n")) return null;
  const match = /^(?:([^=]+)=)?\s*(\d+)\s*(?:\.\.|~)\s*(\d+)\s*$/.exec(line);
  if (!match) return null;

  const [, label, firstText, lastText] = match;
  const fill = label !== undefined;
  if (fill && !label.trim()) return null;

  const first = Number(firstText);
  const last = Number(lastText);
  const count = last - first + 1;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || count < 1 || (!fill && count > MAX_RANGE_ITEMS)) return null;

  const width = Math.max(firstText.startsWith("0") ? firstText.length : 0, lastText.startsWith("0") ? lastText.length : 0);
  return { first, count, width, fill };
}

export function findNumberRange(lines: string[], cursor: number) {
  let offset = 0;
  const ranges = lines.flatMap((line, lineIndex) => {
    const start = offset;
    const end = start + line.length;
    offset = end + 1;
    const range = parseNumberRange(line);
    return range ? [{ ...range, lineIndex, start, end }] : [];
  });
  const range = ranges.length === 1 ? ranges[0] : ranges.find(({ start, end }) => cursor >= start && cursor <= end);
  if (!range) return null;

  const { end, ...result } = range;
  return result;
}

type NumberRange = NonNullable<ReturnType<typeof parseNumberRange>>;

function rangeNumber({ first, width }: NumberRange, index: number) {
  return String(first + index).padStart(width, "0");
}

export function expandNumberRange(range: NumberRange) {
  return Array.from({ length: range.count }, (_, index) => rangeNumber(range, index));
}

function hasAssignedValue(item: TagValue) {
  return (item.label ?? item.value).trim() !== item.value.trim();
}

export function fillNumberRange(values: TagValue[], startIndex: number, range: NumberRange, skipAssigned: boolean) {
  const filled = values.slice();
  const reservedNumbers = new Set<string>();
  if (skipAssigned) {
    values.forEach((item, index) => {
      if (index < startIndex || (index > startIndex && hasAssignedValue(item))) reservedNumbers.add(item.value.trim());
    });
  }

  const assignedNumbers = new Set<string>();
  let hasAssignedValues = false;
  let numberIndex = 0;

  for (let index = startIndex; index < values.length && numberIndex < range.count; index += 1) {
    const item = values[index];
    const label = item.label ?? item.value;
    if (!label.trim()) continue;

    if (index !== startIndex && hasAssignedValue(item)) {
      hasAssignedValues = true;
      if (skipAssigned) continue;
    }

    while (numberIndex < range.count && reservedNumbers.has(rangeNumber(range, numberIndex))) numberIndex += 1;
    if (numberIndex === range.count) break;
    const value = rangeNumber(range, numberIndex);
    numberIndex += 1;
    assignedNumbers.add(value);
    filled[index] = { ...item, label, value };
  }

  const duplicate = values.find((item, index) => filled[index] === item && assignedNumbers.has(item.value.trim()));
  return { values: filled, hasAssignedValues, duplicate: duplicate?.value.trim(), count: assignedNumbers.size };
}
