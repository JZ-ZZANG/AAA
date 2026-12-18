const fs = require("node:fs/promises");
const path = require("node:path");

function titleImageFolder(project, userData) {
  return project.savePath
    ? path.join(project.savePath, "title")
    : path.join(userData, "projects", project.id, "title_images");
}

function sameFile(first, second) {
  return first.dev === second.dev && first.ino === second.ino &&
    first.size === second.size && first.mtimeMs === second.mtimeMs;
}

async function removeUnchanged(filePath, original) {
  try {
    if (!sameFile(await fs.lstat(filePath), original)) return false;
    await fs.unlink(filePath);
    return true;
  } catch (error) {
    return error.code === "ENOENT";
  }
}

async function saveWithTitleImages(directory, images, save) {
  const moves = [];
  let saved;
  try {
    for (const image of images) {
      const source = image.savedPath;
      if (!source || !path.relative(directory, path.dirname(source))) continue;
      const destination = path.join(directory, path.basename(source));
      const original = await fs.lstat(source);
      if (!original.isFile()) throw new Error(`타이틀 이미지 파일을 확인해 주세요. ${source}`);
      if (!moves.length) await fs.mkdir(directory, { recursive: true });
      try {
        await fs.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      } catch (error) {
        if (error.code === "EEXIST") throw new Error(`같은 이름의 타이틀 이미지가 이미 있습니다. ${destination}`);
        throw error;
      }
      const copy = await fs.lstat(destination);
      moves.push({ id: image.id, source, destination, original, copy });
      if (copy.size !== original.size || !sameFile(await fs.lstat(source), original)) {
        throw new Error(`복사 중 타이틀 이미지가 변경되었습니다. ${source}`);
      }
    }
    saved = await save(moves);
  } catch (error) {
    await Promise.all(moves.map((move) => removeUnchanged(move.destination, move.copy)));
    throw error;
  }

  // 설정과 타이틀 경로가 함께 저장된 뒤에만 이전 파일을 정리한다.
  const removed = await Promise.all(moves.map(async (move) => {
    const copy = await fs.lstat(move.destination).catch(() => null);
    return copy && sameFile(copy, move.copy) ? removeUnchanged(move.source, move.original) : false;
  }));
  if (removed.includes(false)) {
    return { ...saved, titleMoveWarning: "설정은 저장됐지만 일부 타이틀 이미지가 이전 폴더에도 남아 있습니다." };
  }
  return saved;
}

module.exports = { titleImageFolder, saveWithTitleImages };
