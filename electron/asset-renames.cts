const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { originAssetRoot, cleanedAssetRoot } = require("./project-paths.cjs");
const {
  assetPathKey, censoredOutputPath, pathRuleValueReader, projectPathRules, renderTagValues, validateRelativeAssetPath
} = require("./asset-path-rules.cjs");

function fileKey(file) {
  const resolved = path.resolve(file);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function managedPath(root, file) {
  const relative = path.relative(root, file);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`에셋 폴더 밖의 경로입니다. ${file}`);
  }
  return path.resolve(file);
}

function ruleSignature(rules) {
  return JSON.stringify(rules.map((rule) => [rule.id, rule.tags.map((tag) => [
    tag.id, tag.values.map(({ label, value }) => JSON.stringify([label || value, value])).sort()
  ]).sort()]).sort());
}

async function planAssetRenames(previous, next, assets) {
  const previousRules = projectPathRules(previous);
  const nextRules = projectPathRules(next);
  const rootChanged = Boolean(previous.savePath && fileKey(previous.savePath) !== fileKey(next.savePath));
  const changes = [];
  let unmatched = 0;
  if (previous.savePath && next.savePath && !rootChanged && ruleSignature(previousRules) !== ruleSignature(nextRules)) {
    const readers = previousRules.map((rule) => ({
      id: rule.id,
      read: pathRuleValueReader(rule.tags, rule.template, true),
      labels: rule.tags.map((tag) => [tag.id, new Map(tag.values.map(({ label, value }) => [
        value.replaceAll("\\", "/").toLowerCase(), label || value
      ]))])
    }));
    const writers = nextRules.map((rule) => ({
      ...rule,
      values: rule.tags.map((tag) => [tag.id, new Map(tag.values.map(({ label, value }) => [label || value, value]))])
    }));
    const nextLabels = new Map<string, Set<string>>(
      next.tags.map((tag) => [tag.id, new Set(tag.values.map(({ label, value }) => label || value))])
    );
    for (const [index, asset] of assets.entries()) {
      if (index && index % 128 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const matches = readers.flatMap((reader) => {
        const match = reader.read(asset.relativePath);
        if (!match) return [];
        const labels = new Map(reader.labels.map(([id, values], group) => [
          id, values.get(match.groups?.[`tag${group}`]?.toLowerCase())
        ]));
        return [{ id: reader.id, labels }];
      });
      if (!matches.length) continue;
      if (matches.length !== 1) {
        unmatched++;
        continue;
      }
      const { id, labels } = matches[0];
      if ([...labels].some(([tagId, label]) => !nextLabels.get(tagId)?.has(label))) {
        unmatched++;
        continue;
      }
      const candidates = writers.filter((writer) => writer.values.every(([tagId, values]) => values.has(labels.get(tagId))));
      const writer = candidates.find((candidate) => candidate.id === id) || (candidates.length === 1 ? candidates[0] : null);
      if (!writer) {
        unmatched++;
        continue;
      }
      const extension = path.extname(asset.relativePath).slice(1);
      const values = new Map(writer.values.map(([tagId, options]) => [tagId, options.get(labels.get(tagId))]));
      const relativePath = validateRelativeAssetPath(renderTagValues(writer.template, values, extension));
      if (relativePath !== asset.relativePath.replace(/[\\/]/g, path.sep)) changes.push({ asset, relativePath });
    }
  }
  const summary = { count: changes.length, unmatched, rootChanged: rootChanged && assets.length > 0 };
  return { changes, summary };
}

async function entryAt(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return null; throw error; }
}

async function inspectAssetRenamePlan(previous, next, assets) {
  const plan = await planAssetRenames(previous, next, assets);
  const changes = [];
  let missing = 0;
  const originals = new Set<string>();
  const cleaned = new Set<string>();
  if (plan.changes.length) {
    const originalRoot = originAssetRoot(previous);
    const censoredRoot = cleanedAssetRoot(previous);
    for (const { asset, relativePath } of plan.changes) {
      const source = managedPath(originalRoot, path.resolve(originalRoot, asset.relativePath));
      if (!asset.savedPath || fileKey(source) !== fileKey(asset.savedPath) || !(await entryAt(asset.savedPath))?.isFile()) {
        missing++;
        continue;
      }
      const savedPath = managedPath(originalRoot, path.resolve(originalRoot, relativePath));
      let cleanedSource = "";
      let cleanedPath = "";
      const previousCleaned = asset.cleanedPath || (previous.censorshipConfig?.enabled ? censoredOutputPath(previous, asset) : "");
      if (previousCleaned) {
        const candidate = managedPath(censoredRoot, previousCleaned);
        const entry = await entryAt(candidate);
        if (entry?.isFile()) {
          cleanedSource = candidate;
          const cleanedRelative = relativePath.slice(0, -path.extname(relativePath).length) + path.extname(cleanedSource);
          cleanedPath = managedPath(censoredRoot, path.resolve(censoredRoot, cleanedRelative));
        } else if (entry || (asset.cleanedPath && ["auto", "manual"].includes(asset.reviewStatus))) {
          missing++;
          continue;
        }
      }
      if (path.resolve(asset.savedPath) !== savedPath) originals.add(fileKey(asset.savedPath));
      if (cleanedSource && cleanedSource !== cleanedPath) cleaned.add(fileKey(cleanedSource));
      changes.push({ asset, relativePath, savedPath, cleanedSource, cleanedPath });
    }
  }
  const summary = { ...plan.summary, count: changes.length, missing, originals: originals.size, cleaned: cleaned.size };
  const key = createHash("sha256").update(JSON.stringify([summary, changes])).digest("hex");
  return { changes, summary: { ...summary, key } };
}

async function checkParent(root, file) {
  const rootPath = await fs.realpath(root);
  let parent = path.dirname(file);
  let entry = await entryAt(parent);
  while (!entry) {
    const ancestor = path.dirname(parent);
    if (ancestor === parent) throw new Error(`저장 폴더를 확인할 수 없습니다. ${root}`);
    parent = ancestor;
    entry = await entryAt(parent);
  }
  const parentPath = await fs.realpath(parent);
  if (!entry.isDirectory() && !(await fs.stat(parentPath)).isDirectory()) {
    throw new Error(`저장 경로에 같은 이름의 파일이 있습니다. ${parent}`);
  }
  if (fileKey(rootPath) !== fileKey(parentPath)) managedPath(rootPath, parentPath);
}

async function prepareMoves(project, assets, changes, report) {
  const originalRoot = originAssetRoot(project);
  const censoredRoot = cleanedAssetRoot(project);
  const pendingIds = new Set(changes.map(({ asset }) => asset.id));
  const occupied = new Set(assets.filter((asset) => !pendingIds.has(asset.id)).map((asset) => assetPathKey(asset.relativePath)));
  const moves = [];
  const updates = [];
  const checkedParents = new Set();

  async function verifyParent(root, file) {
    const parent = path.dirname(file);
    if (checkedParents.has(parent)) return;
    await checkParent(root, file);
    checkedParents.add(parent);
  }

  function addMove(source, destination) {
    if (source !== destination) {
      const temporary = path.join(path.dirname(source), `.aaa-rename-${randomUUID()}.tmp`);
      moves.push({ source, destination, temporary });
    }
  }

  report("checking", 0, changes.length);
  for (const [index, { asset, relativePath, savedPath, cleanedSource, cleanedPath }] of changes.entries()) {
    const key = assetPathKey(relativePath);
    if (occupied.has(key)) throw new Error(`다른 에셋이 이미 이 저장 경로를 사용합니다. ${relativePath}`);
    occupied.add(key);

    const source = managedPath(originalRoot, asset.savedPath);
    await verifyParent(originalRoot, source);
    await verifyParent(originalRoot, savedPath);
    addMove(source, savedPath);

    if (cleanedSource) {
      await verifyParent(censoredRoot, cleanedSource);
      await verifyParent(censoredRoot, cleanedPath);
      addMove(cleanedSource, cleanedPath);
    }
    updates.push({ id: asset.id, relativePath, savedPath, cleanedPath });
    report("checking", index + 1, changes.length);
  }

  const sources = new Set(moves.map(({ source }) => fileKey(source)));
  const destinations = new Set();
  if (sources.size !== moves.length) throw new Error("여러 에셋이 같은 파일을 사용하고 있습니다.");
  for (const { destination } of moves) {
    const key = fileKey(destination);
    if (destinations.has(key) || (!sources.has(key) && await entryAt(destination))) {
      throw new Error(`이미 사용 중인 파일 경로입니다. ${destination}`);
    }
    destinations.add(key);
  }
  return { moves, updates };
}

async function moveFile(source, destination) {
  if (!(await entryAt(source))?.isFile()) throw new Error(`이동할 파일을 확인할 수 없습니다. ${source}`);
  if (await entryAt(destination)) throw new Error(`이미 사용 중인 파일 경로입니다. ${destination}`);
  await fs.rename(source, destination);
}

async function recoverAssetRenames(store, job, report = (_phase, _completed, _total) => {}) {
  const { projectId, moves } = job;
  if (job.phase === "placing") {
    report("recoveringFinalPaths", 0, moves.length);
    for (const [index, { temporary, destination }] of moves.entries()) {
      if (!(await entryAt(temporary))) await moveFile(destination, temporary);
      report("recoveringFinalPaths", index + 1, moves.length);
    }
    store.setAssetRenamePhase(projectId, "staging");
  }
  report("recovering", 0, moves.length);
  for (const [index, { source, temporary }] of moves.entries()) {
    if (await entryAt(temporary)) await moveFile(temporary, source);
    else if (!(await entryAt(source))?.isFile()) throw new Error(`복구할 파일을 확인할 수 없습니다. ${source}`);
    report("recovering", index + 1, moves.length);
  }
  store.clearAssetRenameJob(projectId);
}

async function applyAssetRenames(store, previous, next, assets, changes, report, titleMoves = []) {
  const { moves, updates } = await prepareMoves(previous, assets, changes, report);
  const job = { projectId: previous.id, phase: "staging", moves };
  store.recordAssetRenameJob(job);
  try {
    report("staging", 0, moves.length);
    for (const [index, { source, temporary }] of moves.entries()) {
      await moveFile(source, temporary);
      report("staging", index + 1, moves.length);
    }
    store.setAssetRenamePhase(job.projectId, "placing");
    job.phase = "placing";
    const directories = new Set();
    report("placing", 0, moves.length);
    for (const [index, { temporary, destination }] of moves.entries()) {
      const directory = path.dirname(destination);
      if (!directories.has(directory)) {
        await fs.mkdir(directory, { recursive: true });
        directories.add(directory);
      }
      await moveFile(temporary, destination);
      report("placing", index + 1, moves.length);
    }
    return store.saveProject(next, updates, titleMoves);
  } catch (error) {
    try { await recoverAssetRenames(store, job, report); }
    catch (recoveryError) {
      throw new Error(`파일 변경을 복구하지 못했습니다. 파일 상태를 확인한 후 앱을 다시 열면 복구를 다시 시도합니다. ${recoveryError.message}`);
    }
    throw error;
  }
}

module.exports = { planAssetRenames, inspectAssetRenamePlan, applyAssetRenames, recoverAssetRenames };
