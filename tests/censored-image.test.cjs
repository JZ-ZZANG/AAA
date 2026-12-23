const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { registerHooks } = require("node:module");
const { crc32 } = require("node:zlib");
const sharp = require("sharp");
const { copyCensoredImage, saveCensoredImage, ensureCensoredFile } = require("../electron/censored-image.cts");

sharp.cache(false);

const hooks = registerHooks({
  resolve(name, context, nextResolve) {
    if (["./asset-path-rules.cjs", "./project-paths.cjs", "./censored-image.cjs"].includes(name)) name = name.replace(".cjs", ".cts");
    return nextResolve(name, context);
  }
});
const { renderCensoredAsset } = require("../electron/ai-censorship.cts");
hooks.deregister();

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(__dirname, "censored-image-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return (file) => path.join(root, file);
}

const width = 16;
const height = 16;
const raw = { width, height, channels: 4 };
const magic = Buffer.from("stealth_pngcomp");

function sample() {
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let i = 0; i < magic.length * 8; i++) {
    const pixel = (i % height) * width + Math.floor(i / height);
    pixels[pixel * 4 + 3] = 254 + ((magic[i >> 3] >> (7 - i % 8)) & 1);
  }
  [0, 1, 50, 127, 128, 254, 255].forEach((alpha, i) => { pixels[(9 + i) * 4 + 3] = alpha; });
  return pixels;
}

async function alphaValues(file) {
  return sharp(file).ensureAlpha().extractChannel("alpha").raw().toBuffer();
}

function colorSample() {
  return Buffer.from(Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 173) % 256));
}

test("일괄 수동완료는 기존 편집본을 보존하고 실패한 원본 다음의 누락된 복사본도 생성한다", async (t) => {
  const { completeManualSelection } = await import("../src/renderer/features/censorship/asset-list.ts");
  const file = await fixture(t);
  const source = file("source.png");
  await sharp(sample(), { raw }).png().toFile(source);
  const edited = await sharp(colorSample(), { raw }).png().toBuffer();
  await fs.writeFile(file("edited.png"), edited);
  const assets = {
    edited: { savedPath: source, cleanedPath: file("edited.png") },
    missing: { savedPath: file("missing.png") },
    deleted: { savedPath: source, cleanedPath: file("old.webp") },
    fresh: { savedPath: source }
  };
  const config = { removeMetadata: true, compression: { webp: { lossless: false, quality: 87 } } };
  const reviews = [];
  const progress = [];
  const failures = await completeManualSelection(Object.keys(assets), async (id) => {
    const result = await ensureCensoredFile(assets[id], file("copies/" + id + ".webp"), config);
    reviews.push(result);
    return true;
  }, (completed, failed) => progress.push([completed, failed]));
  assert.deepEqual(failures.map(({ id }) => id), ["missing"]);
  assert.deepEqual(progress, [[1, 0], [2, 1], [3, 1], [4, 1]]);
  assert.deepEqual(reviews, [
    { filePath: file("edited.png"), created: false },
    { filePath: file("copies/deleted.webp"), created: true },
    { filePath: file("copies/fresh.webp"), created: true }
  ]);
  assert.deepEqual(await fs.readFile(file("edited.png")), edited);
  await copyCensoredImage(source, file("expected.webp"), true, config.compression);
  const expected = await fs.readFile(file("expected.webp"));
  assert.deepEqual(await fs.readFile(file("copies/deleted.webp")), expected);
  assert.deepEqual(await fs.readFile(file("copies/fresh.webp")), expected);
  assert.deepEqual((await fs.readdir(file("copies"))).sort(), ["deleted.webp", "fresh.webp"]);
});

test("검열본 경로 기록이 없어도 실제 파일은 재사용하고 초기화만 덮어쓴다", async (t) => {
  const file = await fixture(t);
  const asset = { savedPath: file("source.png"), cleanedPath: file("stale.png") };
  const output = file("output.png");
  const original = await sharp(sample(), { raw }).png().toBuffer();
  const edited = await sharp(colorSample(), { raw }).png().toBuffer();
  await fs.writeFile(asset.savedPath, original);
  await fs.writeFile(output, edited);
  assert.deepEqual(await ensureCensoredFile(asset, output, {}), { filePath: output, created: false });
  assert.deepEqual(await fs.readFile(output), edited);
  await ensureCensoredFile(asset, output, {}, true);
  assert.deepEqual(await fs.readFile(output), original);
  await fs.unlink(output);
  assert.deepEqual(await ensureCensoredFile(asset, output, {}), { filePath: output, created: true });
  assert.deepEqual(await fs.readFile(output), original);
});

test("변환 실패 시 불완전한 검열본이나 임시 폴더를 남기지 않는다", async (t) => {
  const file = await fixture(t);
  const asset = { savedPath: file("bad.png") };
  await fs.writeFile(asset.savedPath, "invalid image");
  await assert.rejects(ensureCensoredFile(asset, file("copies/output.webp"), {}));
  assert.deepEqual(await fs.readdir(file("copies")), []);
});

test("기본 저장과 무손실 설정은 PNG, WebP, AVIF의 픽셀을 그대로 유지한다", async (t) => {
  const file = await fixture(t);
  const pixels = colorSample();
  await sharp(pixels, { raw }).png().toFile(file("source.png"));
  for (const format of ["png", "webp", "avif"]) {
    const output = file("result." + format);
    await copyCensoredImage(file("source.png"), output);
    assert.deepEqual(await sharp(output).ensureAlpha().raw().toBuffer(), pixels);
    const compression = { [format]: { lossless: format !== "png", quality: 1 } };
    await saveCensoredImage(sharp(file("source.png")), output, true, compression);
    assert.deepEqual(await sharp(output).ensureAlpha().raw().toBuffer(), pixels);
  }
});

test("메타데이터를 제거해도 16비트 PNG의 색상 정밀도를 유지한다", async (t) => {
  const file = await fixture(t);
  const pixels = Uint16Array.from(colorSample(), (v, i) => i % 4 === 3 ? 65535 : v * 251);
  await sharp(pixels, { raw }).toColourspace("rgb16").png().toFile(file("input.png"));
  await copyCensoredImage(file("input.png"), file("output.png"), true);
  const output = sharp(file("output.png"));
  assert.equal((await output.metadata()).depth, "ushort");
  assert.deepEqual(await output.toColourspace("rgb16").raw({ depth: "ushort" }).toBuffer(), Buffer.from(pixels.buffer));
});

test("JPG와 JPEG는 품질 기본값 100과 지정한 품질 모두 4:2:0으로 인코딩한다", async (t) => {
  const file = await fixture(t);
  const pixels = colorSample();
  await sharp(pixels, { raw }).png().toFile(file("input.png"));
  for (const [format, quality] of [["jpg", 100], ["jpeg", 63]]) {
    const output = file("output." + format);
    await copyCensoredImage(file("input.png"), output, false, quality === 100 ? {} : { jpeg: { quality } });
    assert.equal((await sharp(output).metadata()).chromaSubsampling, "4:2:0");
    const expected = await sharp(pixels, { raw }).jpeg({ quality, chromaSubsampling: "4:2:0" }).toBuffer();
    assert.deepEqual(await fs.readFile(output), expected);
  }
});

test("WebP와 AVIF는 무손실만 해제하면 품질 100으로 인코딩한다", async (t) => {
  const file = await fixture(t);
  const pixels = colorSample();
  for (const format of ["webp", "avif"]) {
    const output = file("output." + format);
    await saveCensoredImage(sharp(pixels, { raw }), output, false, { [format]: { lossless: false } });
    const options = format === "webp"
      ? { quality: 100, alphaQuality: 100, smartSubsample: true }
      : { quality: 100, chromaSubsampling: "4:4:4" };
    assert.deepEqual(await fs.readFile(output), await sharp(pixels, { raw }).toFormat(format, options).toBuffer());
  }
});

test("손실 압축은 같은 형식 복사와 AI 검열에서도 형식별 품질을 적용한다", async (t) => {
  const file = await fixture(t);
  const pixels = colorSample();
  const compression = { webp: { lossless: false, quality: 82 }, avif: { lossless: false, quality: 67 }, jpeg: { quality: 56 } };
  for (const format of ["webp", "avif", "jpeg"]) {
    const input = file("source." + format);
    const output = file("copy." + format);
    const ai = file("ai." + format);
    const image = sharp(pixels, { raw });
    if (format === "jpeg") await image.jpeg({ quality: 100 }).toFile(input);
    else await image.toFormat(format, { lossless: true }).toFile(input);
    await copyCensoredImage(input, output, false, compression);
    const { quality } = compression[format];
    const options = format === "webp" ? { quality, alphaQuality: 100, smartSubsample: true }
      : { quality, chromaSubsampling: format === "jpeg" ? "4:2:0" : "4:4:4" };
    const expected = await sharp(input).toFormat(format, options).toBuffer();
    assert.deepEqual(await fs.readFile(output), expected);
    await renderCensoredAsset(input, ai, [], { compression, removeMetadata: true });
    assert.deepEqual(await sharp(ai).raw().toBuffer(), await sharp(expected).raw().toBuffer());
  }
});

test("메타데이터 제거는 기본적으로 꺼져 있고 같은 형식의 복사는 파일을 그대로 유지한다", async (t) => {
  const file = await fixture(t);
  const source = file("original.png");
  await sharp(sample(), { raw }).withExif({ IFD0: { ImageDescription: "prompt" } }).png().toFile(source);
  await copyCensoredImage(source, file("copy.png"));
  assert.deepEqual(await fs.readFile(file("copy.png")), await fs.readFile(source));
  await copyCensoredImage(source, file("converted.webp"), false);
  assert.deepEqual(await alphaValues(file("converted.webp")), await alphaValues(source));
});

test("PNG와 WebP의 복사 및 변환에서 원본을 보존하고 EXIF와 알파 숨김 정보를 제거한다", async (t) => {
  const file = await fixture(t);
  for (const format of ["png", "webp"]) {
    const source = file("original." + format);
    await sharp(sample(), { raw }).withExif({ IFD0: { ImageDescription: "prompt" } }).toFile(source);
    const original = await fs.readFile(source);
    assert.ok((await sharp(source).metadata()).exif);
    for (const target of ["png", "webp"]) {
      const output = file("copy." + target);
      await copyCensoredImage(source, output, true);
      const metadata = await sharp(output).metadata();
      assert.equal(metadata.format, target);
      assert.equal(metadata.exif, undefined);
      const alpha = await alphaValues(output);
      assert.deepEqual([...alpha.subarray(9, 16)], [0, 1, 51, 127, 129, 255, 255]);
      assert.ok(alpha.every((value, index) => (index >= 9 && index < 16) || value === 255));
    }
    assert.deepEqual(await fs.readFile(source), original);
  }
});

test("PNG의 Description 텍스트를 제거한다", async (t) => {
  const file = await fixture(t);
  const png = await sharp(sample(), { raw }).png().toBuffer();
  const text = Buffer.from("tEXtDescription\0dummy-prompt");
  const chunk = Buffer.alloc(text.length + 8);
  chunk.writeUInt32BE(text.length - 4);
  text.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(text), 4 + text.length);
  const original = Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
  assert.equal((await sharp(original).metadata()).comments[0].text, "dummy-prompt");
  await fs.writeFile(file("source.png"), original);
  await copyCensoredImage(file("source.png"), file("copy.png"), true);
  assert.equal((await sharp(file("copy.png")).metadata()).comments, undefined);
});

test("같은 형식의 WebP 복사에서 불투명 픽셀의 RGB 값은 유지한다", async (t) => {
  const file = await fixture(t);
  const pixels = colorSample();
  await sharp(pixels, { raw }).webp({ lossless: true }).toFile(file("source.webp"));
  await copyCensoredImage(file("source.webp"), file("copy.webp"), true);
  assert.deepEqual(await sharp(file("copy.webp")).ensureAlpha().raw().toBuffer(), pixels);
});

test("수동 저장과 AI 검열은 합성 결과에 같은 알파 정리를 적용한다", async (t) => {
  const file = await fixture(t);
  const source = file("source.png");
  await sharp(sample(), { raw }).png().toFile(source);
  await saveCensoredImage(sharp(await fs.readFile(source)), file("manual.png"), true);
  const expected = await alphaValues(file("manual.png"));
  await renderCensoredAsset(source, file("empty.webp"), [], { removeMetadata: true });
  assert.deepEqual(await alphaValues(file("empty.webp")), expected);
  const detection = { polygon: [[10, 10], [15, 10], [15, 15], [10, 15]] };
  await renderCensoredAsset(source, file("ai.png"), [detection], { method: "solid", color: "#0000ff", hardness: 100, opacity: 100, removeMetadata: true });
  assert.deepEqual(await alphaValues(file("ai.png")), expected);
  const pixels = await sharp(file("ai.png")).raw().toBuffer();
  const center = (12 * width + 12) * 4;
  assert.deepEqual([...pixels.subarray(center, center + 4)], [0, 0, 255, 255]);
});

test("움직이는 WebP와 GIF 복사 시 프레임 수와 재생 시간을 유지한다", async (t) => {
  const file = await fixture(t);
  const pixels = Buffer.concat([sample(), sample()]);
  pixels.fill(0, 0, width * 4);
  for (const format of ["webp", "gif"]) {
    const source = file("original." + format);
    const output = file("copy." + format);
    await sharp(pixels, { raw: { ...raw, height: height * 2, pageHeight: height } }).toFormat(format, { delay: [100, 240], loop: 3 }).toFile(source);
    await copyCensoredImage(source, output, true);
    const metadata = await sharp(output, { animated: true }).metadata();
    assert.equal(metadata.pages, 2);
    assert.deepEqual(metadata.delay, [100, 240]);
    assert.equal(metadata.loop, 3);
  }
});
