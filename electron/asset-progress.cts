const { assetPathKey, referencedTags, renderPathRule } = require("./asset-path-rules.cjs");

function combinations(tags) {
  return tags.reduce(
    (rows, tag) => rows.flatMap((row) => tag.values.map((value) => ({
      selections: { ...row.selections, [tag.id]: value.id },
      labels: [...row.labels, value.label || value.value]
    }))),
    [{ selections: {}, labels: [] }]
  );
}

function calculateAssetProgress(project, assets) {
  if (!project.tags.length || !project.pathTemplate) return null;
  const template = project.pathTemplate;
  const pathSegments = template.split(/[\\/]/);
  const firstFolderTemplate = pathSegments.length > 1 ? pathSegments[0] : "";
  const primaryTags = referencedTags(project.tags, firstFolderTemplate);
  const ruleTags = referencedTags(project.tags, template);
  const groupKey = (selections) => JSON.stringify(primaryTags.map((tag) => selections[tag.id]));
  const groups = primaryTags.length
    ? combinations(primaryTags).map((row) => ({ name: row.labels.join(" · "), selections: row.selections, valueId: Object.values(row.selections).join(":") }))
    : [{ name: project.name, selections: {}, valueId: null }];
  const rowsByGroup = new Map<string, Map<string, { key: string; label: string }>>();
  for (const group of groups) {
    rowsByGroup.set(groupKey(group.selections), new Map());
  }

  const assetByPath = new Map();
  for (const asset of assets) {
    const key = assetPathKey(asset.relativePath);
    const reviewed = ["auto", "manual"].includes(asset.reviewStatus);
    assetByPath.set(key, assetByPath.get(key) || reviewed);
  }

  const expectedPaths = new Set();
  for (const { selections } of combinations(ruleTags)) {
    const relativePath = renderPathRule(template, ruleTags, selections);
    const key = relativePath.toLowerCase();
    const pathParts = relativePath.split("/");
    const label = (primaryTags.length && pathParts.length > 1 ? pathParts.slice(1) : pathParts).join("\\");
    rowsByGroup.get(groupKey(selections)).set(key, { key, label });
    expectedPaths.add(key);
  }

  const censorshipEnabled = project.censorshipConfig?.enabled === true;
  const results = groups.map(({ name, selections, valueId }) => {
    const rows = rowsByGroup.get(groupKey(selections));
    const incomplete = [];
    for (const [key, row] of rows) {
      if (!assetByPath.has(key)) incomplete.push({ ...row, state: "unclassified" });
      else if (censorshipEnabled && !assetByPath.get(key)) incomplete.push({ ...row, state: "uncensored" });
    }
    return { name, valueId, total: rows.size, complete: rows.size - incomplete.length, incomplete };
  });
  let classified = 0;
  let censored = 0;
  for (const key of expectedPaths) {
    if (assetByPath.has(key)) classified++;
    if (assetByPath.get(key)) censored++;
  }
  const total = results.reduce((sum, group) => sum + group.total, 0);
  const complete = censorshipEnabled ? classified + censored : classified;
  const overallTotal = censorshipEnabled ? total * 2 : total;
  return { total, overallTotal, complete, classified, censored, groups: results, primaryName: primaryTags.map((tag) => tag.name).join(" · ") || "프로젝트" };
}

module.exports = { calculateAssetProgress };
