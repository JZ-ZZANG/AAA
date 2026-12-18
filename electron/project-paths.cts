const path = require("node:path");
const CURRENT_ASSET_FOLDER_VERSION = 2;

function projectRoot(project) {
  if (!project?.savePath?.trim()) throw new Error("에셋 분류 탭에서 에셋 위치를 지정해 주세요.");
  return path.resolve(project.savePath);
}

function originAssetRoot(project) {
  return path.join(projectRoot(project), project.assetFolderVersion === 2 ? "asset_original" : "origin_asset");
}

function cleanedAssetRoot(project) {
  return path.join(projectRoot(project), project.assetFolderVersion === 2 ? "asset_censored" : "cleaned_asset");
}

module.exports = { CURRENT_ASSET_FOLDER_VERSION, projectRoot, originAssetRoot, cleanedAssetRoot };
