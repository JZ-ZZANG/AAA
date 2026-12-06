export type TagValue = { id: string; label?: string; value: string };
type RuleTag = { id: string; name: string; values: TagValue[]; groupBreaks?: number[] };

export function pathRuleTokens(tags: Pick<RuleTag, "id" | "name" | "groupBreaks">[]) {
  return tags.filter((tag) => tag.name.trim()).flatMap((tag) => [
    { name: tag.name, token: `{tag:${tag.id}}` },
    ...Array.from({ length: tag.groupBreaks?.length ? tag.groupBreaks.length + 1 : 0 }, (_, index) => ({
      name: `${tag.name}_${index + 1}`,
      token: `{group:${tag.id}:${index + 1}}`
    }))
  ]);
}

export function editableRule(template: string, tags: Pick<RuleTag, "id" | "name" | "groupBreaks">[]) {
  if (!template) return "";
  const names = new Map(pathRuleTokens(tags).map(({ name, token }) => [token, name]));
  return template.replace(/\.\{extension\}$/, "").replace(/\{(?:tag|group):[^{}]+\}/g, (token) => {
    const name = names.get(token);
    return name ? `{${name}}` : token;
  });
}

export function storedRule(ruleText: string, tags: Pick<RuleTag, "id" | "name" | "groupBreaks">[]) {
  const tokens = new Map<string, string>();
  for (const { name, token } of pathRuleTokens(tags)) tokens.set(name, tokens.has(name) ? "" : token);
  const value = ruleText.trim().replace(/\{([^{}]+)\}/g, (token, name) => tokens.get(name) || token);
  return value ? `${value}.{extension}` : "";
}

export function classificationPathRules<T extends RuleTag>(pathTemplate: string, tags: T[]) {
  return pathTemplate.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((id) => {
    const groups = new Map<string, number>();
    const template = id.replace(/\{group:([^{}]+):(\d+)\}/g, (_token, tagId, group) => {
      groups.set(tagId, Number(group));
      return `{tag:${tagId}}`;
    });
    const usedTags = tags.filter((tag) => template.includes(`{tag:${tag.id}}`));
    return {
      id,
      groupTagIds: [...groups.keys()],
      tags: usedTags.map((tag) => {
        const group = groups.get(tag.id);
        if (!group) return tag;
        const breaks = tag.groupBreaks ?? [];
        return { ...tag, values: group <= breaks.length + 1 ? tag.values.slice(breaks[group - 2] ?? 0, breaks[group - 1] ?? tag.values.length) : [] };
      })
    };
  });
}

function tagValueText({ label, value }: TagValue) {
  if ((label ?? value) === "---" && value === "---") return "---=---";
  const text = label === undefined || label === value ? value : `${label}=${value}`;
  return text.replace(/\r\n?/g, "\n");
}

export function tagValueLines(tag: Pick<RuleTag, "values" | "groupBreaks">) {
  const lines = [];
  let offset = 0;
  for (const end of tag.groupBreaks ?? []) {
    lines.push(...tag.values.slice(offset, end).map(tagValueText), "---");
    offset = end;
  }
  return [...lines, ...tag.values.slice(offset).map(tagValueText)];
}

export function isGroupSeparator(line: string) {
  return line.trim() === "---";
}

export function parseTagValues(tag: Pick<RuleTag, "values">, text: string, makeId: () => string) {
  const groupBreaks = [];
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    if (isGroupSeparator(line)) groupBreaks.push(lines.length);
    else lines.push(line);
  }
  const idsByLine = new Map<string, string[]>();
  for (const value of tag.values) {
    const line = tagValueText(value);
    if (!idsByLine.has(line)) idsByLine.set(line, []);
    idsByLine.get(line).push(value.id);
  }
  const matchingIds = lines.map((line) => idsByLine.get(line)?.shift());
  const reservedIds = new Set(matchingIds);
  const values = lines.map((line, index) => {
    const separator = line.indexOf("=");
    const label = separator >= 0 ? line.slice(0, separator) : line;
    const value = separator >= 0 ? line.slice(separator + 1) : line;
    const previousId = tag.values[index]?.id;
    const id = matchingIds[index] || (previousId && !reservedIds.has(previousId) ? previousId : makeId());
    return { id, label, value };
  });
  return { values, groupBreaks };
}
