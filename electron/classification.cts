const fs = require("node:fs");
const path = require("node:path");
const { originAssetRoot } = require("./project-paths.cjs");
const { IMAGE_EXTENSIONS, PROJECT_EXTENSIONS, renderRelativePath } = require("./asset-path-rules.cjs");

function resolveDestination(saveRoot, relativePath) {
  const root = path.resolve(saveRoot);
  const destination = path.resolve(root, relativePath);
  const relation = path.relative(root, destination);
  if (!relation || relation.startsWith("..") || path.isAbsolute(relation)) throw new Error("저장 위치 밖의 경로는 사용할 수 없습니다.");
  return destination;
}

async function copyClassifiedAsset({ project, sourcePath, selections, ruleId = "", overwrite = false }) {
  const source = path.resolve(sourcePath);
  let sourceStats;
  try { sourceStats = await fs.promises.stat(source); }
  catch (error) { if (error.code === "ENOENT") throw new Error("원본 이미지 파일을 찾을 수 없습니다."); throw error; }
  if (!sourceStats.isFile()) throw new Error("원본 이미지 파일을 찾을 수 없습니다.");
  const relativePath = renderRelativePath(project, selections, source, ruleId);
  const destination = resolveDestination(originAssetRoot(project), relativePath);
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  try { await fs.promises.copyFile(source, destination, overwrite ? 0 : fs.constants.COPYFILE_EXCL); }
  catch (error) { if (error.code === "EEXIST" && !overwrite) return { collision: true, relativePath, destination }; throw error; }
  const stats = await fs.promises.stat(destination);
  return { collision: false, relativePath, destination, sourceName: path.basename(source), fileSize: stats.size, modifiedAt: stats.mtimeMs };
}

module.exports = { copyClassifiedAsset, renderRelativePath, IMAGE_EXTENSIONS, PROJECT_EXTENSIONS };
