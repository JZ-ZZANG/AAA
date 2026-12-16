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

function classificationGroupFilters(rules: ClassificationPathRule[], tags: Tag[], cardTagIds: string[]) {
  const groupedFilters = new Set(rules.flatMap((rule) => rule.groupTagIds).filter((id) => !cardTagIds.includes(id)));
  const availableValues = new Map<string, Set<string>>();

  for (const tag of tags) {
    if (!groupedFilters.has(tag.id)) continue;
    const covered = new Set(rules.flatMap((rule) => rule.tags.find((item) => item.id === tag.id)?.values.map((value) => value.id) ?? []));
    const available = tag.values.filter((value) => !covered.has(value.id));
    if (available.length) availableValues.set(tag.id, new Set(available.map((value) => value.id)));
  }

  const independent = (rule: ClassificationPathRule) =>
    !rule.groupTagIds.length && !rule.tags.some((tag) => groupedFilters.has(tag.id));
  return { groupedFilters, availableValues, independent };
}

export function classificationRulesForSelection<T extends ClassificationPathRule>(
  rules: T[], tags: Tag[], cardTagIds: string[], selections: Record<string, string>
) {
  const { groupedFilters, availableValues, independent } = classificationGroupFilters(rules, tags, cardTagIds);
  return rules.filter((rule) => {
    const matchesGroups = rule.tags.every((tag) => !rule.groupTagIds.includes(tag.id) || !groupedFilters.has(tag.id)
      || tag.values.some((value) => value.id === selections[tag.id]));
    if (!matchesGroups) return false;
    if (!independent(rule)) return true;
    return [...availableValues].every(([id, values]) => values.has(selections[id]));
  });
}

export function classificationAssetGroups<T extends { ruleIndex: number; selections: Record<string, string> }>(
  assets: T[], rules: ClassificationPathRule[], areas: ReturnType<typeof classificationProjectAreas>
) {
  const { ruleTags, sidebarTagIds, topbarTagIds, cardTagIds } = areas;
  const sidebar = ruleTags.filter((tag) => sidebarTagIds.includes(tag.id));
  const topbar = ruleTags.filter((tag) => topbarTagIds.includes(tag.id));
  const cards = ruleTags.filter((tag) => cardTagIds.includes(tag.id));
  const categoryTags = sidebar.length ? sidebar : topbar.slice(0, 1);
  const positions = new Map(ruleTags.map((tag) => [tag.id, new Map(tag.values.map((value, index) => [value.id, index]))]));
  const { availableValues, independent } = classificationGroupFilters(rules, ruleTags, cardTagIds);
  const defaults = Object.fromEntries([...availableValues].map(([id, values]) => [id, values.values().next().value]));
  const ruleDefaults = rules.map((rule) => independent(rule) ? defaults : {});

  // Rank only files that exist, without generating every possible card.
  const rows = assets.map((asset) => {
    const selections = { ...ruleDefaults[asset.ruleIndex], ...asset.selections };
    const position = (tag: Tag) => positions.get(tag.id).get(selections[tag.id]) ?? tag.values.length;
    const category = categoryTags.map(position);
    const order = [...sidebar.map(position), ...topbar.map(position), asset.ruleIndex, ...cards.map(position)];
    return { asset, category, order };
  });
  rows.sort((a, b) => {
    for (let i = 0; i < a.order.length; i++) {
      if (a.order[i] !== b.order[i]) return a.order[i] - b.order[i];
    }
    return 0;
  });

  const groups = new Map<string, { key: string; label: string; assets: T[] }>();
  for (const { asset, category } of rows) {
    const key = category.join(":");
    if (!groups.has(key)) {
      const label = categoryTags.map((tag, index) => {
        const value = tag.values[category[index]];
        return value?.label || value?.value || "공통";
      }).join(" · ");
      groups.set(key, { key, label: label || "전체", assets: [] });
    }
    groups.get(key).assets.push(asset);
  }
  return [...groups.values()];
}
