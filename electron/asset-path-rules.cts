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
  for (const [id, value] of values) result = result.replaceAll(`{tag:${id}}`, value);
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

function renderRelativePath(project, selections, sourcePath) {
  const extension = path.extname(sourcePath).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(extension)) throw new Error("지원하지 않는 이미지 형식입니다.");
  const template = project.pathTemplate;
  if (!template.trim()) throw new Error("저장 경로 규칙을 먼저 설정해 주세요.");

  const relativePath = renderPathRule(template, referencedTags(project.tags, template), selections, extension.slice(1));
  if (/\{tag:[^}]+\}/.test(relativePath)) throw new Error("경로 규칙에 존재하지 않는 분류 기준이 포함되어 있습니다.");
  if (relativePath.startsWith("/") || /^[a-zA-Z]:/.test(relativePath)) throw new Error("상대 경로만 사용할 수 있습니다.");
  const parts = relativePath.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || INVALID_PART.test(part) || RESERVED_PART.test(part) || /[. ]$/.test(part))) {
    throw new Error("경로에 사용할 수 없는 폴더명 또는 파일명이 있습니다.");
  }
  if (!path.extname(parts.at(-1))) throw new Error("경로 규칙의 파일명에 {extension}을 포함해 주세요.");
  return parts.join(path.sep);
}

function findPathRuleCollision(tags, pathTemplate) {
  const tagIds = [...new Set([...pathTemplate.matchAll(/\{tag:([^}]+)\}/g)].map((match) => match[1]))];
  const referenced = tagIds.map((id) => tags.find((tag) => tag.id === id)).filter(Boolean);
  const values = new Map(referencedTags(tags, pathTemplate).map((tag) => [tag.id, ""]));
  const seen = new Map();
  let collision = null;
  const visit = (index, labels) => {
    if (index >= referenced.length) {
      const finalPath = renderTagValues(pathTemplate, values, "png").replace(/\/+/g, "/");
      const key = finalPath.toLowerCase();
      const previous = seen.get(key);
      if (previous) collision = { path: finalPath, first: previous, second: labels };
      else seen.set(key, labels);
      return;
    }
    const tag = referenced[index];
    for (const option of tag.values) {
      values.set(tag.id, option.value);
      visit(index + 1, [...labels, `${tag.name}=${option.label}`]);
      if (collision) return;
    }
  };
  visit(0, []);
  return collision;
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

function projectPathMatcher(project, { requireImageExtension = false } = {}) {
  if (!project?.pathTemplate || !project.tags?.length) return () => false;
  const template = requireImageExtension ? project.pathTemplate : project.pathTemplate.replaceAll(".{extension}", "").replaceAll("{extension}", "");
  let pattern = escapeRegularExpression(template.replaceAll("\\", "/"));
  for (const tag of referencedTags(project.tags, template)) {
    if (!tag.values.length) return () => false;
    const values = tag.values.map((item) => escapeRegularExpression(item.value.replaceAll("\\", "/")));
    pattern = pattern.replaceAll(escapeRegularExpression(`{tag:${tag.id}}`), () => `(?:${values.join("|")})`);
  }
  if (/\\\{tag:/.test(pattern)) return () => false;
  if (requireImageExtension) pattern = pattern.replaceAll(escapeRegularExpression("{extension}"), `(?:${[...IMAGE_EXTENSIONS].map((extension) => extension.slice(1)).join("|")})`);
  const expression = new RegExp(`^${pattern}$`, "i");
  return (relativePath) => expression.test((requireImageExtension ? relativePath : withoutExtension(relativePath)).replaceAll("\\", "/"));
}

function classificationCards(project, assets, selections) {
  const assetsByPath = new Map();
  for (const asset of assets) {
    const key = assetPathKey(asset.relativePath);
    if (!assetsByPath.has(key)) assetsByPath.set(key, asset);
  }
  const template = project.pathTemplate;
  const tags = referencedTags(project.tags, template);
  return selections.map((values) => {
    const relativePath = renderPathRule(template, tags, values || {});
    const asset = assetsByPath.get(relativePath.toLowerCase()) || null;
    const displayPath = asset?.relativePath || relativePath;
    return { asset, name: displayPath.split(/[\\/]/).at(-1) };
  });
}

module.exports = {
  IMAGE_EXTENSIONS, PROJECT_EXTENSIONS, renderRelativePath, findPathRuleCollision, projectPathMatcher,
  classificationCards, assetPathKey, referencedTags, renderPathRule, censorshipOutputExtension, censoredOutputPath
};
