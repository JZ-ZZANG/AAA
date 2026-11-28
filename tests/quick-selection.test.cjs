const test = require("node:test");
const assert = require("node:assert/strict");
const { importRendererModule } = require("./helpers/import-renderer.cjs");

const engine = importRendererModule("features/censorship/quick-selection/quick-selection.ts");
const refinement = importRendererModule("features/censorship/quick-selection/quick-selection-refinement.ts");

async function refineSelection(selection, preview, original, antialiasing = 0, strokes = []) {
  const { refineSelectionGeometry, selectionForPainting } = await refinement;
  return selectionForPainting(refineSelectionGeometry(selection, preview, original, strokes), antialiasing);
}

function image(width, height, colorAt) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) rgba.set(colorAt(x, y), (y * width + x) * 4);
  }
  return rgba;
}

function readImage(width, height, rgba) {
  return { width, height, readRows(left, top, tileWidth, rows) {
    const result = new Uint8ClampedArray(tileWidth * rows * 4);
    for (let y = 0; y < rows; y += 1) {
      const start = ((top + y) * width + left) * 4;
      result.set(rgba.subarray(start, start + tileWidth * 4), y * tileWidth * 4);
    }
    return result;
  } };
}

function coverageAt(mask, x, y) {
  if (x < mask.left || y < mask.top || x >= mask.left + mask.width || y >= mask.top + mask.height) return 0;
  return mask.pixels[(y - mask.top) * mask.width + x - mask.left];
}

test("quick selection adds shadow and highlight strokes without selecting disconnected colors", async () => {
  const { ProgressiveSelection } = await engine;
  const width = 100;
  const height = 65;
  const background = [211, 219, 203, 255];
  const midtone = [160, 103, 212, 255];
  const shadow = [32, 18, 56, 255];
  const highlight = [231, 200, 252, 255];
  const original = image(width, height, (x, y) => {
    if (y >= 10 && y < 55 && x >= 12 && x < 66) return x < 30 ? midtone : x < 48 ? shadow : highlight;
    if (y >= 25 && y < 38 && x >= 80 && x < 93) return midtone;
    return background;
  });
  const selection = new ProgressiveSelection(width, height, original);
  const at = (x, y) => selection.pixels[y * width + x];

  selection.update({ mode: "add", radius: 2, points: [{ x: 20, y: 30 }] });
  assert.equal(at(20, 11), 1);
  assert.equal(at(84, 30), 0);

  selection.update({ mode: "add", radius: 2, points: [{ x: 40, y: 30 }, { x: 56, y: 30 }] });
  assert.equal(at(20, 11), 1);
  assert.equal(at(40, 11), 1);
  assert.equal(at(56, 11), 1);
  assert.equal(at(72, 30), 0);

  selection.update({ mode: "add", radius: 2, points: [{ x: 84, y: 30 }] });
  assert.equal(at(84, 36), 1);
  selection.update({ mode: "subtract", radius: 2, points: [{ x: 84, y: 30 }] });
  assert.equal(at(84, 36), 0);
  assert.equal(at(20, 11), 1);

  selection.clear();
  assert.equal(selection.pixels.some(Boolean), false);
  selection.update({ mode: "add", radius: 2, points: [{ x: 84, y: 30 }] });
  assert.equal(at(84, 36), 1);
});

test("a stroke does not select transparent pixels", async () => {
  const { ProgressiveSelection } = await engine;
  const original = image(10, 8, (x) => [80, 100, 120, x >= 5 ? 0 : 255]);
  const selection = new ProgressiveSelection(10, 8, original);
  selection.update({ mode: "add", radius: 2, points: [{ x: 4, y: 3 }, { x: 9, y: 3 }] });
  assert.equal(selection.pixels[34], 1);
  assert.equal(selection.pixels[35], 0);
  assert.equal(selection.pixels[39], 0);
});

test("boundary sensitivity controls whether selection crosses a weak edge", async () => {
  const { ProgressiveSelection } = await engine;
  const width = 22;
  const height = 24;
  const original = image(width, height, (x, y) => {
    const tone = y < 4 || y >= 20 || x < 4 || x >= 18 ? 214 : x >= 11 && x < 14 ? 106 : 90;
    return [tone, tone, tone, 255];
  });
  const low = new ProgressiveSelection(width, height, original);
  const high = new ProgressiveSelection(width, height, original);
  const stroke = { mode: "add", radius: 2, points: [{ x: 8, y: 12 }] };
  low.update({ ...stroke, sensitivity: 0 });
  high.update({ ...stroke, sensitivity: 100 });

  const row = 12 * width;
  assert.equal(low.pixels[row + 12], 1);
  assert.equal(high.pixels[row + 12], 0);
  assert.equal(low.pixels[row + 18], 0);
  assert.equal(high.pixels[row + 8], 1);

  high.clear();
  high.update({ ...stroke, sensitivity: 0 });
  assert.deepEqual(high.pixels, low.pixels);
});

test("changing sensitivity constrains the next stroke across a subtle tone change", async () => {
  const { ProgressiveSelection } = await engine;
  const width = 50;
  const height = 24;
  const original = image(width, height, (x, y) => {
    const objectX = x >= 30 ? x - 26 : x;
    const tone = y >= 4 && y < 20 && objectX >= 4 && objectX < 18 ? (objectX < 11 ? 90 : 101) : 214;
    return [tone, tone, tone, 255];
  });
  const selection = new ProgressiveSelection(width, height, original);
  const at = (x) => selection.pixels[12 * width + x];
  const stroke = { mode: "add", radius: 2, points: [{ x: 8, y: 12 }], sensitivity: 0 };
  selection.update(stroke);
  assert.equal(at(12), 1);

  selection.update({ ...stroke, sensitivity: 100, points: [{ x: 34, y: 12 }] });
  assert.equal(at(12), 1);
  assert.equal(at(35), 1);
  assert.equal(at(38), 0);
});

test("refinement locates the edge in the original pixels and preserves transparency", async () => {
  const foreground = [25, 55, 120, 255];
  const background = [234, 212, 130, 255];
  const preview = image(2, 1, (x) => x === 0 ? foreground : background);
  const mask = await refineSelection({ width: 2, height: 1, pixels: Uint8Array.of(1, 0) }, preview, {
    width: 8,
    height: 1,
    readRows(left, top, width, height) {
      return image(width, height, (x) => left + x === 1 ? [0, 0, 0, 0] : left + x < 5 ? foreground : background);
    }
  });

  assert.deepEqual([...mask.pixels], [255, 0, 255, 255, 255, 0, 0, 0]);
});

test("antialiasing smooths a stair-step corner without weakening selected pixels", async () => {
  const width = 12;
  const height = 10;
  const original = image(width, height, (x, y) => [90, 90, 90, x === 8 && y === 5 ? 0 : 255]);
  const pixels = Uint8Array.from({ length: width * height }, (_, index) => {
    const x = index % width;
    const y = Math.floor(index / width);
    return Number(x >= 2 && x <= y + 2 && y >= 2 && y <= 7);
  });
  const source = readImage(width, height, original);
  const at = coverageAt;
  const sharp = await refineSelection({ width, height, pixels }, original, source, 0);
  const smooth = await refineSelection({ width, height, pixels }, original, source, 100);
  for (let y = 2; y <= 7; y += 1) {
    for (let x = 2; x <= y + 2; x += 1) {
      assert.equal(at(sharp, x, y), 255);
      assert.equal(at(smooth, x, y), at(sharp, x, y));
    }
  }
  assert.equal(at(sharp, 7, 4), 0);
  assert.equal(at(smooth, 7, 4), 32);
  assert.equal(at(smooth, 8, 4), 0);
  assert.equal(at(smooth, 8, 5), 0);
});

test("antialiasing never spreads a straight edge into the background", async () => {
  const width = 18;
  const height = 12;
  const original = image(width, height, () => [90, 90, 90, 255]);
  const pixels = Uint8Array.from({ length: width * height }, (_, index) => Number(index % width < 7));
  const source = readImage(width, height, original);
  const hard = await refineSelection({ width, height, pixels }, original, source, 0);
  const smooth = await refineSelection({ width, height, pixels }, original, source, 100);
  assert.deepEqual(smooth.pixels, hard.pixels);
});

test("narrow-band refinement follows a diagonal across tile boundaries", async () => {
  const width = 648;
  const height = 432;
  const scale = 12;
  const previewWidth = width / scale;
  const previewHeight = height / scale;
  const inside = (x, y) => x <= 48 + y * 1.23;
  const foreground = [48, 81, 168, 255];
  const background = [212, 198, 102, 255];
  const original = image(width, height, (x, y) => inside(x, y) ? foreground : background);
  const coarseInside = (x, y) => inside(scale * x + scale / 2, scale * y + scale / 2);
  const preview = image(previewWidth, previewHeight, (x, y) => coarseInside(x, y) ? foreground : background);
  const pixels = Uint8Array.from({ length: previewWidth * previewHeight }, (_, i) => Number(coarseInside(i % previewWidth, Math.floor(i / previewWidth))));
  const mask = await refineSelection({ width: previewWidth, height: previewHeight, pixels }, preview, readImage(width, height, original));

  for (let y = 16; y < height - 16; y += 1) {
    const edge = Math.floor(48 + y * 1.23);
    assert.equal(coverageAt(mask, edge, y), 255, `inside at row ${y}`);
    assert.equal(coverageAt(mask, edge + 1, y), 0, `outside at row ${y}`);
  }
});

test("original brush marks survive refinement and antialiasing", async () => {
  const { refineSelectionGeometry, selectionForPainting, detailedSelectionPreview } = await refinement;
  const foreground = [25, 55, 120, 255];
  const background = [234, 212, 130, 255];
  const width = 32;
  const height = 24;
  const preview = image(4, 3, (x) => x < 2 ? foreground : background);
  const original = readImage(width, height, image(width, height, (x) => x < 16 ? foreground : background));
  const pixels = Uint8Array.of(1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0);
  const strokes = [
    { mode: "add", points: [{ x: 20.5, y: 9.5 }, { x: 22.5, y: 9.5 }], radius: 1 },
    { mode: "subtract", points: [{ x: 13.5, y: 9.5 }], radius: 1 },
    { mode: "subtract", points: [{ x: 22.5, y: 9.5 }], radius: 0.75 }
  ];
  const geometry = refineSelectionGeometry({ width: 4, height: 3, pixels }, preview, original, strokes);
  const painted = selectionForPainting(geometry, 100);
  const paintedPreview = detailedSelectionPreview(geometry, width, height);
  assert.equal(coverageAt(painted, 20, 9), 255);
  assert.equal(coverageAt(painted, 13, 9), 0);
  assert.equal(coverageAt(painted, 22, 9), 0);
  assert.equal(paintedPreview.pixels[9 * width + 20], 255);
  assert.equal(paintedPreview.pixels[9 * width + 13], 0);
  assert.deepEqual(paintedPreview.pixels, geometry.pixels);
});

test("square quick selection strokes cover diagonal corners in the preview and original mask", async () => {
  const { ProgressiveSelection } = await engine;
  const { refineSelectionGeometry } = await refinement;
  const width = 13;
  const height = 13;
  const witnesses = [[3, 3], [8, 4], [10, 10]];
  const rgba = image(width, height, (x, y) => [100, 40, 150, witnesses.some(([col, row]) => col === x && row === y) ? 255 : 0]);
  const original = readImage(width, height, rgba);
  const stroke = { mode: "add", radius: 2, points: [{ x: 3, y: 3 }, { x: 8, y: 8 }] };
  for (const shape of ["circle", "square"]) {
    const selection = new ProgressiveSelection(width, height, rgba);
    selection.update({ ...stroke, shape });
    const centers = stroke.points.map(({ x, y }) => ({ x: x + 0.5, y: y + 0.5 }));
    const empty = { width, height, pixels: new Uint8Array(width * height) };
    const refined = refineSelectionGeometry(empty, rgba, original, [{ ...stroke, shape, points: centers }]);
    const expected = shape === "square" ? [1, 1, 1] : [1, 0, 0];
    assert.deepEqual(witnesses.map(([x, y]) => selection.pixels[y * width + x]), expected);
    assert.deepEqual(witnesses.map(([x, y]) => coverageAt(refined, x, y)), expected.map((value) => value * 255));
  }
});

test("antialiasing strength affects painting only and leaves the exact selection preview unchanged", async () => {
  const { detailedSelectionPreview, selectionForPainting } = await refinement;
  const pixels = Uint8Array.of(255, 255, 0, 255, 0, 0, 0, 0, 0);
  const geometry = { width: 3, height: 3, left: 0, top: 0, pixels, paintable: new Uint8Array(9).fill(1) };
  const before = detailedSelectionPreview(geometry, 3, 3);
  const halfStrength = selectionForPainting(geometry, 50);
  const fullStrength = selectionForPainting(geometry, 100);

  assert.equal(halfStrength.pixels[4], 16);
  assert.equal(fullStrength.pixels[4], 32);
  assert.equal(fullStrength.pixels[5], 0);
  assert.deepEqual(pixels, Uint8Array.of(255, 255, 0, 255, 0, 0, 0, 0, 0));
  assert.deepEqual(detailedSelectionPreview(geometry, 3, 3), before);
});

test("boundary expansion uses an exact pixel radius and respects excluded pixels", async () => {
  const { detailedSelectionPreview, expandSelection, selectionForPainting } = await refinement;
  const width = 9;
  const height = 9;
  const pixels = new Uint8Array(width * height);
  pixels[4 * width + 4] = 255;
  const paintable = new Uint8Array(pixels.length).fill(1);
  paintable[4 * width + 5] = 0;
  const geometry = { left: 0, top: 0, width, height, pixels, paintable };
  const expanded = expandSelection(geometry, 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const expected = (x - 4) ** 2 + (y - 4) ** 2 <= 4 && paintable[y * width + x] ? 255 : 0;
      assert.equal(expanded.pixels[y * width + x], expected);
    }
  }
  assert.equal(geometry.pixels.filter(Boolean).length, 1);
  assert.deepEqual(expandSelection(geometry, 0).pixels, geometry.pixels);
  const preview = detailedSelectionPreview(expanded, width, height);
  assert.deepEqual(selectionForPainting(expanded, 0).pixels, preview.pixels);
});

test("boundary expansion reaches 30 original pixels and clamps larger requests", async () => {
  const { expandSelection } = await refinement;
  const width = 80;
  const pixels = new Uint8Array(width);
  pixels[10] = 255;
  const geometry = { left: 0, top: 0, width, height: 1, pixels, paintable: new Uint8Array(width).fill(1) };
  const atLimit = expandSelection(geometry, 30);
  assert.equal(atLimit.pixels[40], 255);
  assert.equal(atLimit.pixels[41], 0);
  assert.deepEqual(expandSelection(geometry, 200).pixels, atLimit.pixels);
});

test("quick selection hardness fades outside the expanded mask and preserves antialiased corners", async () => {
  const { expandSelection, selectionForPainting } = await refinement;
  const width = 11;
  const height = 9;
  const pixels = new Uint8Array(width * height);
  pixels[4 * width + 4] = 255;
  const paintable = new Uint8Array(pixels.length).fill(1);
  paintable[4 * width + 9] = 0;
  const expanded = expandSelection({ left: 0, top: 0, width, height, pixels, paintable }, 2);
  const hard = selectionForPainting(expanded, 0, 0);
  const antialiased = selectionForPainting(expanded, 100, 0);
  const soft = selectionForPainting(expanded, 0, 3);
  const softAntialiased = selectionForPainting(expanded, 100, 3);

  assert.deepEqual(hard.pixels, expanded.pixels);
  assert.equal(coverageAt(soft, 6, 4), 255);
  assert.equal(coverageAt(soft, 7, 4), 213);
  assert.equal(coverageAt(soft, 8, 4), 128);
  assert.equal(coverageAt(soft, 9, 4), 0);
  assert.equal(coverageAt(soft, 10, 4), 0);
  assert.equal(coverageAt(antialiased, 6, 5), 32);
  assert.ok(coverageAt(softAntialiased, 6, 5) > coverageAt(soft, 6, 5));
  assert.equal(coverageAt(expanded, 7, 4), 0);
});

test("static selection preview tints the interior and marks the contour with dashed strokes", async () => {
  const { selectionPreviewOverlay } = await refinement;
  const width = 8;
  const height = 6;
  const pixels = Uint8Array.from({ length: width * height }, (_, index) => {
    const x = index % width;
    const y = Math.floor(index / width);
    return Number(x >= 1 && x <= 6 && y >= 1 && y <= 4);
  });
  const before = pixels.slice();
  const overlay = selectionPreviewOverlay({ width, height, pixels }, 1);
  const at = (x, y) => [...overlay.rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
  assert.deepEqual(at(0, 0), [0, 0, 0, 0]);
  assert.deepEqual(at(3, 2), [235, 46, 52, 64]);
  assert.deepEqual(at(4, 1), [255, 255, 255, 255]);
  assert.deepEqual(at(2, 1), [20, 20, 20, 255]);
  assert.deepEqual(at(3, 1), [235, 46, 52, 64]);
  const live = selectionPreviewOverlay({ width, height, pixels }, 1, false);
  for (let index = 0; index < pixels.length; index += 1) {
    const offset = index * 4;
    assert.deepEqual([...live.rgba.subarray(offset, offset + 4)], pixels[index] ? [235, 46, 52, 64] : [0, 0, 0, 0]);
  }
  assert.deepEqual(pixels, before);
  assert.equal(selectionPreviewOverlay({ width, height, pixels: new Uint8Array(width * height) }, 1), null);
});

test("strokes within the current selection report when the preview is unchanged", async () => {
  const { ProgressiveSelection } = await engine;
  const width = 16;
  const height = 16;
  const original = image(width, height, (x, y) => x > 2 && x < 13 && y > 2 && y < 13 ? [90, 90, 90, 255] : [240, 240, 240, 255]);
  const selection = new ProgressiveSelection(width, height, original);
  const stroke = { mode: "add", radius: 2, points: [{ x: 8, y: 8 }] };
  assert.equal(selection.update(stroke), true);
  assert.equal(selection.update(stroke), false);
});
