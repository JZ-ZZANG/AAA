type Tag = { id: string; values: { id: string; label?: string; value: string }[] };
type TagCombination = { selections: Record<string, string>; labels: string[] };
type SavedTagAreas = { sidebarTagIds?: string[]; topbarTagIds?: string[] };
type ClassificationPathRule = { tags: Tag[]; groupTagIds: string[] };

export function combinations(tags: Tag[]): TagCombination[] {
  return tags.reduce<TagCombination[]>(
    (rows, tag) => rows.flatMap((row) => tag.values.map((value) => ({
      selections: { ...row.selections, [tag.id]: value.id },
      labels: [...row.labels, value.label || value.value]
    }))),
    [{ selections: {}, labels: [] }]
  );
}

export function classificationTagAreas(ruleTags: Pick<Tag, "id">[], layout: SavedTagAreas = {}) {
  const ruleTagIds = ruleTags.map((tag) => tag.id);
  const validTagIds = new Set(ruleTagIds);
  const uniqueValidIds = (ids: string[] | undefined) => Array.isArray(ids) ? [...new Set(ids.filter((id) => validTagIds.has(id)))] : [];
  const hasSavedAreas = Array.isArray(layout.sidebarTagIds) || Array.isArray(layout.topbarTagIds);
  const sidebarTagIds = hasSavedAreas ? uniqueValidIds(layout.sidebarTagIds) : ruleTagIds.slice(0, 1);
  const sidebarIdSet = new Set(sidebarTagIds);
  const topbarTagIds = (hasSavedAreas ? uniqueValidIds(layout.topbarTagIds) : ruleTagIds.length > 2 ? ruleTagIds.slice(1, -1) : [])
    .filter((id) => !sidebarIdSet.has(id));
  const topbarIdSet = new Set(topbarTagIds);
  const cardTagIds = ruleTagIds.filter((id) => !sidebarIdSet.has(id) && !topbarIdSet.has(id));
  return { sidebarTagIds, cardTagIds, topbarTagIds };
}

export function classificationProjectAreas<T extends Tag & { name: string }>(
  tags: T[], rules: { tags: Pick<Tag, "id">[] }[], layout: SavedTagAreas
) {
  const usedIds = new Set(rules.flatMap((rule) => rule.tags.map((tag) => tag.id)));
  const ruleTags = tags.filter((tag) => usedIds.has(tag.id));
  const defaults = classificationTagAreas(rules[0]?.tags ?? [], layout);
  const areas = classificationTagAreas(ruleTags, {
    sidebarTagIds: layout.sidebarTagIds ?? defaults.sidebarTagIds,
    topbarTagIds: layout.topbarTagIds ?? defaults.topbarTagIds
  });
  return { ruleTags, ...areas };
}

export function classificationRulesForSelection<T extends ClassificationPathRule>(
  rules: T[], tags: Tag[], cardTagIds: string[], selections: Record<string, string>
) {
  const groupedFilters = new Set(rules.flatMap((rule) => rule.groupTagIds).filter((id) => !cardTagIds.includes(id)));
  const availableValues = new Map<string, Set<string>>();

  for (const tag of tags) {
    if (!groupedFilters.has(tag.id)) continue;
    const covered = new Set(rules.flatMap((rule) => rule.tags.find((item) => item.id === tag.id)?.values.map((value) => value.id) ?? []));
    const available = tag.values.filter((value) => !covered.has(value.id));
    if (available.length) availableValues.set(tag.id, new Set(available.map((value) => value.id)));
  }

  return rules.filter((rule) => {
    const matchesGroups = rule.tags.every((tag) => !rule.groupTagIds.includes(tag.id) || !groupedFilters.has(tag.id)
      || tag.values.some((value) => value.id === selections[tag.id]));
    if (!matchesGroups) return false;
    if (rule.groupTagIds.length || rule.tags.some((tag) => groupedFilters.has(tag.id))) return true;
    return [...availableValues].every(([id, values]) => values.has(selections[id]));
  });
}
