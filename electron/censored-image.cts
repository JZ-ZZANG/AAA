const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");

function imageFormat(file) {
  const format = path.extname(file).slice(1).toLowerCase();
  return format === "jpg" ? "jpeg" : format;
}

function compressionFor(format, compression) {
  const settings = compression?.[format];
  const quality = Number.isInteger(settings?.quality) ? Math.max(1, Math.min(100, settings.quality)) : 100;
  const lossless = (format === "webp" || format === "avif") && settings?.lossless !== false;
  return { quality, lossless };
}

async function withoutMetadata(image, format) {
  const metadata = await image.metadata();
  const preserve16Bit = format === "png" && metadata.depth === "ushort";
  if (preserve16Bit) image.toColourspace("rgb16");

  // 픽셀만 다시 인코딩하고, 완전 투명 픽셀을 제외한 알파의 최하위 비트를 1로 통일한다.
  const { data, info } = await image.raw({ depth: preserve16Bit ? "ushort" : "uchar" }).toBuffer({ resolveWithObject: true });
  const pixels = preserve16Bit ? new Uint16Array(data.buffer, data.byteOffset, data.length / 2) : data;
  const { width, height, channels, pageHeight } = info;
  if (channels === 4 || channels === 2) {
    for (let i = channels - 1; i < pixels.length; i += channels) {
      if (pixels[i] !== 0) pixels[i] |= 1;
    }
  }

  const output = sharp(pixels, { raw: { width, height, channels, pageHeight } });
  if (preserve16Bit) output.toColourspace("rgb16");
  return { output, animation: { delay: metadata.delay, loop: metadata.loop } };
}

async function saveCensoredImage(image, outputPath, removeMetadata = false, compression = {}) {
  const format = imageFormat(outputPath);
  const { quality, lossless } = compressionFor(format, compression);
  const { output, animation } = removeMetadata
    ? await withoutMetadata(image, format)
    : { output: image, animation: {} };

  if (format === "png") output.png({ palette: false });
  if (format === "jpeg") output.jpeg({ quality, chromaSubsampling: "4:2:0" });
  if (format === "webp") output.webp(lossless
    ? { ...animation, lossless: true }
    : { ...animation, quality, alphaQuality: 100, smartSubsample: true });
  if (format === "avif") output.avif(lossless
    ? { lossless: true, chromaSubsampling: "4:4:4" }
    : { quality, chromaSubsampling: "4:4:4" });
  if (format === "gif") output.gif({ ...animation, colours: 256, interPaletteMaxError: 0 });
  return output.toFile(outputPath);
}

async function copyCensoredImage(sourcePath, outputPath, removeMetadata = false, compression = {}, overwrite = true) {
  const format = imageFormat(outputPath);
  const { quality, lossless } = compressionFor(format, compression);
  const recompress = format === "jpeg" ? quality < 100 : (format === "webp" || format === "avif") && !lossless;
  if (imageFormat(sourcePath) === format && !removeMetadata && !recompress) {
    return fs.promises.copyFile(sourcePath, outputPath, overwrite ? 0 : fs.constants.COPYFILE_EXCL);
  }

  const input = await fs.promises.readFile(sourcePath);
  const image = sharp(input, { animated: true }).autoOrient();
  if (overwrite) return saveCensoredImage(image, outputPath, removeMetadata, compression);

  // 인코딩 도중 실패한 파일을 다음 작업에서 완성된 검열본으로 인식하지 않도록 한다.
  const tempDir = await fs.promises.mkdtemp(path.join(path.dirname(outputPath), ".censor-"));
  const temporary = path.join(tempDir, "image" + path.extname(outputPath));
  try {
    await saveCensoredImage(image, temporary, removeMetadata, compression);
    await fs.promises.copyFile(temporary, outputPath, fs.constants.COPYFILE_EXCL);
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
}

async function ensureCensoredFile(asset, outputPath, config, overwrite = false) {
  if (!overwrite) {
    for (const candidate of new Set([asset.cleanedPath, outputPath])) {
      if (!candidate) continue;
      try {
        const stats = await fs.promises.stat(candidate);
        if (!stats.isFile() || !stats.size) throw new Error("검열본 경로에 올바른 파일이 없습니다.");
        return { filePath: candidate, created: false };
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  const source = await fs.promises.stat(asset.savedPath).catch((error) => {
    if (error.code === "ENOENT") throw new Error("원본 이미지 파일을 찾을 수 없습니다.");
    throw error;
  });
  if (!source.isFile() || !source.size) throw new Error("원본 이미지 파일이 비어 있거나 올바르지 않습니다.");
  await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
  await copyCensoredImage(asset.savedPath, outputPath, config.removeMetadata === true, config.compression, overwrite);
  return { filePath: outputPath, created: true };
}

module.exports = { copyCensoredImage, saveCensoredImage, ensureCensoredFile };
