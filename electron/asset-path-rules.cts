const path = require("node:path");
const { cleanedAssetRoot } = require("./project-paths.cjs");

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif", ".bmp"]);
const PROJECT_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif"]);
const INVALID_PART = /[<>:"|?*\x00-\x1f]/;
const RESERVED_PART = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function referencedTags(tags, template) {
  const ids = new Set([...template.matchAll(/\{tag:([^}]+)\}/g)].map((match) => match[1]));
  return tags.filter((tag) => ids.has(tag.id));
}

function renderTagValues(template, values, extension) {
  let result = extension
    ? template.replaceAll("{extension}", extension)
    : template.replaceAll(".{extension}", "").replaceAll("{extension}", "");
  result = result.replace(/\{tag:([^}]+)\}/g, (token, id) => values.get(id) ?? token);
  return result.replaceAll("\\", "/");
}

function renderPathRule(template, tags, selections, extension = "") {
  const values = new Map();
  for (const tag of tags) {
    const selected = tag.values.find((item) => item.id === selections[tag.id]);
    if (!selected && extension) throw new Error(`${tag.name} 값을 선택해 주세요.`);
    values.set(tag.id, selected?.value || "");
  }
  return renderTagValues(template, values, extension);
}

function restorePathTemplate(template, bindings) {
  if (typeof template !== "string" || !template.includes("{slot:")) return template || "";
  return template.replace(/\{slot:([^}]+)\}/g, (token, slot) => {
    const tagId = bindings?.defaults?.[slot];
    return typeof tagId === "string" ? `{tag:${tagId}}` : token;
  });
}

function projectPathRules(project) {
  const templates = String(project.pathTemplate || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const tagsById = new Map();
  for (const tag of project.tags) tagsById.set(tag.id, tag);
  return templates.map((id, index) => {
    const name = `저장 규칙 ${index + 1}`;
    const groups = new Map();
    const template = id.replace(/\{group:([^{}]+):(\d+)\}/g, (_token, tagId, number) => {
      const tag = tagsById.get(tagId);
      const breaks = tag?.groupBreaks ?? [];
      const group = Number(number);
      if (!tag || !breaks.length || group < 1 || group > breaks.length + 1) {
        throw new Error(`${name}에 존재하지 않는 분류 구간이 있습니다.`);
      }
      if (groups.has(tagId) && groups.get(tagId) !== group) {
        throw new Error(`${name}에서 하나의 분류 기준에 서로 다른 구간이 지정되어 있습니다.`);
      }
      groups.set(tagId, group);
      return `{tag:${tagId}}`;
    });
    const tags = referencedTags(project.tags, template).map((tag) => {
      const group = groups.get(tag.id);
      if (!group) return tag;
      const breaks = tag.groupBreaks;
      return { ...tag, values: tag.values.slice(breaks[group - 2] ?? 0, breaks[group - 1] ?? tag.values.length) };
    });
    return { id, name, template, tags, groupTagIds: [...groups.keys()] };
  });
}

function ruleMatchesSelections(rule, selections) {
  return rule.tags.every((tag) => !rule.groupTagIds.includes(tag.id) || tag.values.some((value) => value.id === selections[tag.id]));
}

function renderRelativePath(project, selections, sourcePath, ruleId = "") {
  const extension = path.extname(sourcePath).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(extension)) throw new Error("지원하지 않는 이미지 형식입니다.");
  const rules = projectPathRules(project);
  if (!rules.length) throw new Error("저장 경로 규칙을 먼저 설정해 주세요.");
  const rule = ruleId ? rules.find((item) => item.id === ruleId) : rules.find((item) => ruleMatchesSelections(item, selections));
  if (!rule || !ruleMatchesSelections(rule, selections)) throw new Error("선택한 분류 값에 맞는 저장 규칙이 없습니다.");
  const { template, tags } = rule;

  return validateRelativeAssetPath(renderPathRule(template, tags, selections, extension.slice(1)));
}

function validateRelativeAssetPath(relativePath) {
  if (/\{(?:tag|group):[^}]+\}/.test(relativePath)) throw new Error("저장 규칙의 분류 기준을 확인해 주세요.");
  if (relativePath.startsWith("/") || /^[a-zA-Z]:/.test(relativePath)) throw new Error("상대 경로만 사용할 수 있습니다.");
  const parts = relativePath.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || INVALID_PART.test(part) || RESERVED_PART.test(part) || /[. ]$/.test(part))) {
    throw new Error("경로에 사용할 수 없는 폴더명 또는 파일명이 있습니다.");
  }
  if (!path.extname(parts.at(-1))) throw new Error("경로 규칙의 파일명에 {extension}을 포함해 주세요.");
  return parts.join(path.sep);
}

function* pathRuleCollisionSteps(tags, rules) {
  const pathRules = typeof rules === "string" ? [{ id: "", name: "기본", template: rules }] : rules;
  const seen = new Map();
  for (const rule of pathRules) {
    const referenced = referencedTags(rule.tags ?? tags, rule.template);
    const values = new Map();
    function* visit(index, labels) {
      if (index === referenced.length) {
        const finalPath = renderTagValues(rule.template, values, "png").replace(/\/+/g, "/");
        const key = finalPath.toLowerCase();
        const previous = seen.get(key);
        if (previous) {
          const collision = { path: finalPath, first: previous.labels, second: labels };
          return previous.rule.id === rule.id ? collision : { ...collision, firstRule: previous.rule.name, secondRule: rule.name };
        }
        seen.set(key, { rule, labels });
        yield;
        return null;
      }
      const tag = referenced[index];
      for (const option of tag.values) {
        values.set(tag.id, option.value);
        const collision = yield* visit(index + 1, [...labels, `${tag.name}=${option.label}`]);
        if (collision) return collision;
      }
      return null;
    }
    const collision = yield* visit(0, []);
    if (collision) return collision;
  }
  return null;
}

function findPathRuleCollision(tags, rules) {
  const steps = pathRuleCollisionSteps(tags, rules);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

async function findPathRuleCollisionAsync(tags, rules) {
  const steps = pathRuleCollisionSteps(tags, rules);
  let count = 0;
  let step = steps.next();
  while (!step.done) {
    if (++count % 1024 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    step = steps.next();
  }
  return step.value;
}

function withoutExtension(relativePath) {
  return relativePath.replace(/\.[^\\/.]+$/, "");
}

function assetPathKey(relativePath) {
  const normalized = relativePath.replaceAll("\\", "/");
  const extension = path.posix.extname(normalized);
  return normalized.slice(0, normalized.length - extension.length).toLowerCase();
}

function censorshipOutputExtension(project, assetPath) {
  const configured = project.censorshipConfig.outputExtension;
  const extension = configured === "original" ? path.extname(assetPath).toLowerCase() : configured;
  return PROJECT_EXTENSIONS.has(extension) ? extension : ".png";
}

function censoredOutputPath(project, asset) {
  const extension = censorshipOutputExtension(project, asset.savedPath);
  return path.join(cleanedAssetRoot(project), asset.relativePath.replace(/\.[^./\\]+$/, extension));
}

function escapeRegularExpression(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pathRuleValueReader(tags, pathTemplate, requireImageExtension) {
  const template = requireImageExtension ? pathTemplate : pathTemplate.replaceAll(".{extension}", "").replaceAll("{extension}", "");
  let pattern = escapeRegularExpression(template.replaceAll("\\", "/"));
  let groupIndex = 0;
  for (const tag of referencedTags(tags, template)) {
    if (!tag.values.length) return () => null;
    const values = tag.values.map((item) => escapeRegularExpression(item.value.replaceAll("\\", "/")));
    const group = `tag${groupIndex++}`;
    let first = true;
    pattern = pattern.replaceAll(escapeRegularExpression(`{tag:${tag.id}}`), () => {
      if (!first) return `\\k<${group}>`;
      first = false;
      return `(?<${group}>${values.join("|")})`;
    });
  }
  if (/\\\{tag:/.test(pattern)) return () => null;
  if (requireImageExtension) pattern = pattern.replaceAll(escapeRegularExpression("{extension}"), `(?:${[...IMAGE_EXTENSIONS].map((extension) => extension.slice(1)).join("|")})`);
  const expression = new RegExp(`^${pattern}$`, "i");
  return (relativePath) => expression.exec((requireImageExtension ? relativePath : withoutExtension(relativePath)).replaceAll("\\", "/"));
}

function projectPathMatcher(project, { requireImageExtension = false } = {}) {
  if (!project?.tags?.length) return () => false;
  const matchers = projectPathRules(project).map((rule) => pathRuleValueReader(rule.tags, rule.template, requireImageExtension));
  return (relativePath) => matchers.some((match) => match(relativePath));
}

function censorshipAssets(project, assets) {
  if (!project?.tags?.length) return [];
  const readers = projectPathRules(project).map((rule, ruleIndex) => ({
    ruleIndex,
    read: pathRuleValueReader(rule.tags, rule.template, false),
    tags: rule.tags.map((tag) => ({
      id: tag.id,
      valueIds: new Map(tag.values.map(({ value, id }) => [value.replaceAll("\\", "/").toLowerCase(), id]))
    }))
  }));
  const result = [];
  for (const asset of assets) {
    for (const { ruleIndex, read, tags } of readers) {
      const match = read(asset.relativePath);
      if (!match) continue;
      const selections = Object.fromEntries(tags.map(({ id, valueIds }, index) => [
        id, valueIds.get(match.groups[`tag${index}`].toLowerCase())
      ]));
      result.push({ ...asset, ruleIndex, selections });
      break;
    }
  }
  return result;
}

function classificationCards(project, assets, selections) {
  const assetsByPath = new Map();
  for (const asset of assets) {
    const key = assetPathKey(asset.relativePath);
    if (!assetsByPath.has(key)) assetsByPath.set(key, asset);
  }
  const rules = projectPathRules(project);
  const rulesById = new Map(rules.map((rule) => [rule.id, rule]));
  return selections.map((entry) => {
    const hasRule = typeof entry?.ruleId === "string" && entry.selections && typeof entry.selections === "object";
    const values = (hasRule ? entry.selections : entry) || {};
    const rule = hasRule ? rulesById.get(entry.ruleId) : rules.find((item) => ruleMatchesSelections(item, values));
    if (!rule || !ruleMatchesSelections(rule, values)) return { asset: null, name: "" };
    const relativePath = renderPathRule(rule.template, rule.tags, values);
    const asset = assetsByPath.get(relativePath.toLowerCase()) || null;
    const displayPath = asset?.relativePath || relativePath;
    return { asset, name: displayPath.split(/[\\/]/).at(-1) };
  });
}

module.exports = {
  IMAGE_EXTENSIONS, PROJECT_EXTENSIONS, renderRelativePath, findPathRuleCollision, projectPathMatcher,
  classificationCards, censorshipAssets, assetPathKey, projectPathRules, referencedTags, renderPathRule, restorePathTemplate, censorshipOutputExtension, censoredOutputPath,
  findPathRuleCollisionAsync, pathRuleValueReader, renderTagValues, validateRelativeAssetPath
};
