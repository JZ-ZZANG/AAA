import { closestColor, forEachStrokePixel, MAX_SELECTION_EXPANSION, MinimumCut, representativeColors, selectionColors } from "./quick-selection";
import type { RefinedSelection, SelectionMask, SelectionPoint, SelectionStroke } from "./quick-selection";

export type SelectionSource = {
  width: number;
  height: number;
  readRows(left: number, top: number, width: number, height: number): Uint8ClampedArray;
};

type Bounds = { left: number; top: number; width: number; height: number };
type Palette = ReturnType<typeof representativeColors>;
export type SelectionGeometry = RefinedSelection & { paintable: Uint8Array };
export type SelectionPreview = { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> };

const UNCERTAIN = 0;
const INSIDE = 1;
const OUTSIDE = 2;
const TILE_SIZE = 320;
const REFINEMENT_MARGIN = 200;
const MAX_FEATHER_RADIUS = 120;

function solveBoundary(
  width: number, height: number, rgba: Uint8ClampedArray, labels: Uint8Array, prior: Uint8Array, candidateCount: number,
  fallbacks: [Palette, Palette]
) {
  const colors = selectionColors(rgba);
  const nodes = new Int32Array(labels.length);
  const source = candidateCount;
  const sink = source + 1;
  const cut = new MinimumCut(sink + 1, candidateCount * 5);
  const inside: number[] = [];
  const outside: number[] = [];
  let nodeCount = 0;
  for (let index = 0; index < labels.length; index += 1) {
    if (labels[index] === UNCERTAIN) {
      nodes[index] = nodeCount++;
    } else if (rgba[index * 4 + 3] && index % 7 === 0) {
      (labels[index] === INSIDE ? inside : outside).push(index);
    }
  }
  const foreground = inside.length ? representativeColors(colors, inside, 12) : fallbacks[0];
  const background = outside.length ? representativeColors(colors, outside, 12) : fallbacks[1];

  for (let index = 0; index < labels.length; index += 1) {
    if (labels[index] !== UNCERTAIN) continue;
    const node = nodes[index];
    const x = index % width;
    const y = Math.floor(index / width);
    const first = index * 3;
    const foregroundDistance = closestColor(colors, index, foreground);
    const backgroundDistance = closestColor(colors, index, background);
    const separation = foregroundDistance + backgroundDistance;
    const evidence = Number.isFinite(separation) ? (backgroundDistance - foregroundDistance) / (separation + 650) : 0;
    let preference = evidence * 6 + (prior[index] ? 0.5 : -0.5);

    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if ((!dx && !dy) || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        const neighbor = index + dy * width + dx;
        const label = labels[neighbor];
        if (label === UNCERTAIN && neighbor < index) continue;
        const second = neighbor * 3;
        const difference = (colors[first] - colors[second]) ** 2
          + (colors[first + 1] - colors[second + 1]) ** 2
          + (colors[first + 2] - colors[second + 2]) ** 2;
        const weight = (rgba[neighbor * 4 + 3] ? 0.03 + 3.2 / (1 + difference / 110) : 0.03) * (dx && dy ? Math.SQRT1_2 : 1);
        if (label === UNCERTAIN) cut.add(node, nodes[neighbor], weight, weight);
        else preference += label === INSIDE ? weight : -weight;
      }
    }
    if (preference > 0) cut.add(source, node, preference);
    else if (preference < 0) cut.add(node, sink, -preference);
  }

  const result = cut.sourceSide(source, sink);
  for (let index = 0; index < labels.length; index += 1) {
    if (labels[index] === UNCERTAIN) labels[index] = result[nodes[index]] !== -1 ? INSIDE : OUTSIDE;
  }
}

export function* refineSelectionTiles(
  selection: SelectionMask, preview: Uint8ClampedArray, original: SelectionSource, strokes: readonly SelectionStroke[] = []
): Generator<void, SelectionGeometry | null, void> {
  const { width, height, pixels } = selection;
  const scaleX = original.width / width;
  const scaleY = original.height / height;
  const downsampled = original.width !== width || original.height !== height;
  const band = new Uint8Array(pixels.length);
  const samples: [number[], number[]] = [[], []];
  let minX = original.width;
  let minY = original.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (pixels[index]) {
        minX = Math.min(minX, (x - 1) * scaleX);
        minY = Math.min(minY, (y - 1) * scaleY);
        maxX = Math.max(maxX, (x + 2) * scaleX);
        maxY = Math.max(maxY, (y + 2) * scaleY);
      }
      if (!downsampled) continue;
      if (preview[index * 4 + 3]) samples[pixels[index] ? 0 : 1].push(index);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1) && !band[index]; ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
          if (pixels[ny * width + nx] !== pixels[index]) { band[index] = 1; break; }
        }
      }
    }
  }
  for (const stroke of strokes) {
    if (stroke.mode !== "add") continue;
    const radius = Math.max(0.75, stroke.radius);
    for (const { x, y } of stroke.points) {
      minX = Math.min(minX, x - radius);
      minY = Math.min(minY, y - radius);
      maxX = Math.max(maxX, x + radius);
      maxY = Math.max(maxY, y + radius);
    }
  }
  if (minX >= maxX || minY >= maxY) return null;

  const left = Math.max(0, Math.floor(minX) - REFINEMENT_MARGIN);
  const top = Math.max(0, Math.floor(minY) - REFINEMENT_MARGIN);
  const right = Math.min(original.width, Math.ceil(maxX) + REFINEMENT_MARGIN);
  const bottom = Math.min(original.height, Math.ceil(maxY) + REFINEMENT_MARGIN);
  const outputWidth = right - left;
  const outputHeight = bottom - top;
  const output = new Uint8Array(outputWidth * outputHeight);
  const paintable = new Uint8Array(output.length);
  const halo = Math.max(16, Math.min(96, Math.ceil(2 * Math.max(scaleX, scaleY))));
  const previewColors = selectionColors(preview);
  const fallbacks: [Palette, Palette] = [representativeColors(previewColors, samples[0], 12), representativeColors(previewColors, samples[1], 12)];
  let hasSelection = false;

  // Solve overlapping windows and keep their cores, bounding the graph size on large assets.
  for (let row = top; row < bottom; row += TILE_SIZE) {
    for (let col = left; col < right; col += TILE_SIZE) {
      const coreRight = Math.min(right, col + TILE_SIZE);
      const coreBottom = Math.min(bottom, row + TILE_SIZE);
      const tileLeft = Math.max(left, col - halo);
      const tileTop = Math.max(top, row - halo);
      const tileRight = Math.min(right, coreRight + halo);
      const tileBottom = Math.min(bottom, coreBottom + halo);
      const tile: Bounds = { left: tileLeft, top: tileTop, width: tileRight - tileLeft, height: tileBottom - tileTop };
      const rgba = original.readRows(tile.left, tile.top, tile.width, tile.height);
      const brushLabels = new Uint8Array(tile.width * tile.height);
      for (const { mode, radius, shape, points } of strokes) {
        const label = mode === "add" ? INSIDE : OUTSIDE;
        const visit = (index: number) => { brushLabels[index] = label; };
        const brushRadius = Math.max(0.75, radius);
        let previous: SelectionPoint | undefined;
        for (const { x, y } of points) {
          const local = { x: x - tile.left - 0.5, y: y - tile.top - 0.5 };
          forEachStrokePixel(tile, previous ?? local, local, brushRadius, shape, visit);
          previous = local;
        }
      }
      const prior = new Uint8Array(brushLabels.length);
      const labels = new Uint8Array(prior.length);
      const coarseColumns = Uint16Array.from({ length: tile.width }, (_, x) => Math.min(width - 1, Math.floor((tile.left + x + 0.5) / scaleX)));
      let candidates = 0;
      for (let y = 0; y < tile.height; y += 1) {
        const coarseRow = Math.min(height - 1, Math.floor((tile.top + y + 0.5) / scaleY)) * width;
        for (let x = 0; x < tile.width; x += 1) {
          const index = y * tile.width + x;
          const coarse = coarseRow + coarseColumns[x];
          prior[index] = pixels[coarse];
          const atArtificialEdge = (x === 0 && tileLeft > 0) || (y === 0 && tileTop > 0)
            || (x === tile.width - 1 && tileRight < original.width) || (y === tile.height - 1 && tileBottom < original.height);
          if (!rgba[index * 4 + 3]) labels[index] = OUTSIDE;
          else if (brushLabels[index]) labels[index] = brushLabels[index];
          else if (band[coarse] && !atArtificialEdge) candidates += 1;
          else labels[index] = prior[index] ? INSIDE : OUTSIDE;
        }
      }
      if (candidates) solveBoundary(tile.width, tile.height, rgba, labels, prior, candidates, fallbacks);

      for (let y = row; y < coreBottom; y += 1) {
        const tileRow = (y - tile.top) * tile.width;
        const outputRow = (y - top) * outputWidth;
        for (let x = col; x < coreRight; x += 1) {
          const from = tileRow + x - tile.left;
          const to = outputRow + x - left;
          paintable[to] = Number(rgba[from * 4 + 3] > 0 && brushLabels[from] !== OUTSIDE);
          if (labels[from] === INSIDE) {
            output[to] = 255;
            hasSelection = true;
          }
        }
      }
      yield;
    }
  }
  return hasSelection ? { left, top, width: outputWidth, height: outputHeight, pixels: output, paintable } : null;
}

export function refineSelectionGeometry(selection: SelectionMask, preview: Uint8ClampedArray, original: SelectionSource, strokes: readonly SelectionStroke[] = []) {
  const tiles = refineSelectionTiles(selection, preview, original, strokes);
  let next = tiles.next();
  while (!next.done) next = tiles.next();
  return next.value;
}

function forEachOutsideDistance(geometry: SelectionGeometry, radius: number, visit: (index: number, squaredDistance: number) => void) {
  const { width, height, pixels, paintable } = geometry;
  const limit = radius ** 2;
  const distances = new Uint16Array(pixels.length);

  // Find the nearest selected pixel horizontally, keeping only distances within the requested radius.
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let nearest = -Infinity;
    for (let x = 0; x < width; x += 1) {
      if (pixels[row + x]) nearest = x;
      distances[row + x] = Math.min(limit + 1, (x - nearest) ** 2);
    }
    nearest = Infinity;
    for (let x = width - 1; x >= 0; x -= 1) {
      if (pixels[row + x]) nearest = x;
      distances[row + x] = Math.min(distances[row + x], (nearest - x) ** 2);
    }
  }

  // Each candidate row owns an interval where its selected pixel is closest in two dimensions.
  const rows = new Int32Array(height);
  const boundaries = new Float64Array(height);
  for (let x = 0; x < width; x += 1) {
    let count = 0;
    for (let y = 0; y < height; y += 1) {
      const distance = distances[y * width + x];
      if (distance > limit) continue;
      let boundary = -Infinity;
      while (count) {
        const previous = rows[count - 1];
        boundary = (y + previous) / 2 + (distance - distances[previous * width + x]) / (2 * (y - previous));
        if (boundary > boundaries[count - 1]) break;
        count -= 1;
      }
      boundaries[count] = count ? boundary : -Infinity;
      rows[count++] = y;
    }
    if (!count) continue;
    let nearest = 0;
    for (let y = 0; y < height; y += 1) {
      while (nearest + 1 < count && boundaries[nearest + 1] < y) nearest += 1;
      const index = y * width + x;
      if (pixels[index] || !paintable[index]) continue;
      const row = rows[nearest];
      const distance = distances[row * width + x] + (y - row) ** 2;
      if (distance <= limit) visit(index, distance);
    }
  }
}

export function expandSelection(geometry: SelectionGeometry, expansion: number): SelectionGeometry {
  const radius = Math.max(0, Math.min(MAX_SELECTION_EXPANSION, Math.round(expansion)));
  if (!radius) return geometry;

  const expanded = geometry.pixels.slice();
  forEachOutsideDistance(geometry, radius, (index) => { expanded[index] = 255; });
  return { ...geometry, pixels: expanded };
}

export function selectionForPainting(geometry: SelectionGeometry, antialiasing: number, featherRadius = 0): RefinedSelection {
  const { left, top, width, height, pixels, paintable } = geometry;
  const coverage = pixels.slice();
  const strength = Math.max(0, Math.min(100, antialiasing)) / 100;
  if (strength > 0) {
    // A half-pixel contour cuts a triangle of area 1/8 into an unselected concave corner.
    // Read the original mask throughout so the new coverage cannot extend into a second row of pixels.
    const cornerAlpha = 255 * strength / 8;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        if (pixels[index] || !paintable[index]) continue;
        const selectedLeft = x > 0 && pixels[index - 1] > 0;
        const selectedRight = x + 1 < width && pixels[index + 1] > 0;
        if (!selectedLeft && !selectedRight) continue;
        let corners = 0;
        if (y > 0 && pixels[index - width]) {
          if (selectedLeft && pixels[index - width - 1]) corners += 1;
          if (selectedRight && pixels[index - width + 1]) corners += 1;
        }
        if (y + 1 < height && pixels[index + width]) {
          if (selectedLeft && pixels[index + width - 1]) corners += 1;
          if (selectedRight && pixels[index + width + 1]) corners += 1;
        }
        coverage[index] = Math.round(corners * cornerAlpha);
      }
    }
  }
  const feather = Math.min(featherRadius, MAX_FEATHER_RADIUS);
  if (feather > 0.5) {
    forEachOutsideDistance(geometry, Math.ceil(feather + 0.5), (index, squaredDistance) => {
      // Approximate the boundary halfway between the selected and unselected pixel centers.
      const distance = Math.sqrt(squaredDistance) - 0.5;
      if (distance >= feather) return;
      const alpha = 1 - distance / feather;
      coverage[index] += Math.round((255 - coverage[index]) * alpha);
    });
  }
  return { left, top, width, height, pixels: coverage };
}

export function detailedSelectionPreview(mask: RefinedSelection, originalWidth: number, originalHeight: number): SelectionMask {
  const scale = Math.min(1, 1280 / Math.max(originalWidth, originalHeight));
  const width = Math.max(1, Math.round(originalWidth * scale));
  const height = Math.max(1, Math.round(originalHeight * scale));
  const totals = new Uint32Array(width * height);
  const pixels = new Uint8Array(totals.length);
  const columns = Uint32Array.from({ length: mask.width }, (_, x) => Math.floor((mask.left + x) * width / originalWidth));
  for (let y = 0; y < mask.height; y += 1) {
    const row = Math.floor((mask.top + y) * height / originalHeight) * width;
    for (let x = 0; x < mask.width; x += 1) totals[row + columns[x]] += mask.pixels[y * mask.width + x];
  }
  const columnSamples = Uint32Array.from({ length: width }, (_, x) => Math.ceil((x + 1) * originalWidth / width) - Math.ceil(x * originalWidth / width));
  for (let y = 0; y < height; y += 1) {
    const samples = Math.ceil((y + 1) * originalHeight / height) - Math.ceil(y * originalHeight / height);
    for (let x = 0; x < width; x += 1) pixels[y * width + x] = Math.round(totals[y * width + x] / (samples * columnSamples[x]));
  }
  return { width, height, pixels };
}

export function selectionPreviewOverlay({ width, height, pixels }: SelectionMask, maxCoverage: number, showBoundary = true): SelectionPreview | null {
  const rgba = new Uint8ClampedArray(pixels.length * 4);
  const threshold = maxCoverage / 2;
  const dashLength = Math.max(1, Math.round(Math.max(width, height) / 320));
  let selected = false;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const coverage = pixels[index] / maxCoverage;
      if (!coverage) continue;
      selected = true;
      const offset = index * 4;
      rgba[offset] = 235;
      rgba[offset + 1] = 46;
      rgba[offset + 2] = 52;
      rgba[offset + 3] = 64 * coverage;
      if (!showBoundary || coverage < 0.5) continue;

      const horizontal = y === 0 || y === height - 1 || pixels[index - width] < threshold || pixels[index + width] < threshold;
      const vertical = x === 0 || x === width - 1 || pixels[index - 1] < threshold || pixels[index + 1] < threshold;
      if (!horizontal && !vertical) continue;
      const phase = Math.floor((horizontal ? x : y) / dashLength) % 4;
      if (phase % 2) continue;
      rgba[offset] = rgba[offset + 1] = rgba[offset + 2] = phase === 0 ? 255 : 20;
      rgba[offset + 3] = 255 * coverage;
    }
  }
  return selected ? { width, height, rgba } : null;
}
