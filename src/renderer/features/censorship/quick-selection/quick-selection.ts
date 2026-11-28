export type SelectionPoint = { x: number; y: number };
export type SelectionMode = "add" | "subtract";
export type SelectionShape = "circle" | "square";
export type SelectionStroke = { mode: SelectionMode; radius: number; shape?: SelectionShape; sensitivity?: number; points: SelectionPoint[] };
export type SelectionMask = { width: number; height: number; pixels: Uint8Array<ArrayBuffer> };
// Refined pixels store opacity (0 to 255), while the working mask remains binary.
export type RefinedSelection = SelectionMask & { left: number; top: number };

export const DEFAULT_SELECTION_SENSITIVITY = 50;
export const DEFAULT_SELECTION_ANTIALIASING = 0;
export const MAX_SELECTION_EXPANSION = 30;

type Color = [number, number, number];

const COLOR_BUCKET = 13;
const MINIMUM_OPPOSITE_DISTANCE = 9 ** 2;
const FREE = 0;
const INCLUDE = 1;
const EXCLUDE = 2;

export function forEachStrokePixel(
  { width, height }: Pick<SelectionMask, "width" | "height">, from: SelectionPoint, to: SelectionPoint,
  radius: number, shape: SelectionShape | undefined, visit: (index: number) => void
) {
  const left = Math.max(0, Math.ceil(Math.min(from.x, to.x) - radius));
  const right = Math.min(width - 1, Math.floor(Math.max(from.x, to.x) + radius));
  const top = Math.max(0, Math.ceil(Math.min(from.y, to.y) - radius));
  const bottom = Math.min(height - 1, Math.floor(Math.max(from.y, to.y) + radius));
  if (left > right || top > bottom) return null;

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthSquared = dx ** 2 + dy ** 2;
  const radiusSquared = radius ** 2;
  const maxCrossProduct = radius * (Math.abs(dx) + Math.abs(dy));
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const offsetX = x - from.x;
      const offsetY = y - from.y;
      if (shape === "square") {
        // The bounds and perpendicular distance describe the sweep of an axis-aligned square.
        if (Math.abs(offsetX * dy - offsetY * dx) > maxCrossProduct) continue;
      } else {
        const t = lengthSquared ? Math.max(0, Math.min(1, (offsetX * dx + offsetY * dy) / lengthSquared)) : 0;
        if ((offsetX - t * dx) ** 2 + (offsetY - t * dy) ** 2 > radiusSquared) continue;
      }
      visit(y * width + x);
    }
  }
  return { left, top, right, bottom };
}

export class MinimumCut {
  private readonly head: Int32Array;
  private readonly to: Int32Array;
  private readonly next: Int32Array;
  private readonly capacity: Float64Array;
  private edgeCount = 0;

  constructor(nodeCount: number, edgeCount: number) {
    this.head = new Int32Array(nodeCount).fill(-1);
    this.to = new Int32Array(edgeCount * 2);
    this.next = new Int32Array(edgeCount * 2);
    this.capacity = new Float64Array(edgeCount * 2);
  }

  add(from: number, to: number, capacity: number, reverse = 0) {
    const edge = this.edgeCount;
    this.to[edge] = to;
    this.to[edge + 1] = from;
    this.capacity[edge] = capacity;
    this.capacity[edge + 1] = reverse;
    this.next[edge] = this.head[from];
    this.next[edge + 1] = this.head[to];
    this.head[from] = edge;
    this.head[to] = edge + 1;
    this.edgeCount += 2;
  }

  sourceSide(source: number, sink: number) {
    const { head, to, next, capacity } = this;
    const levels = new Int32Array(head.length);
    const queue = new Int32Array(head.length);
    const current = new Int32Array(head.length);
    const path = new Int32Array(head.length);
    const flow = new Float64Array(head.length);
    const epsilon = 1e-7;

    // Dinic's algorithm. Walk paths iteratively so long image contours cannot exhaust the stack.
    for (;;) {
      levels.fill(-1);
      levels[source] = 0;
      queue[0] = source;
      let end = 1;
      for (let start = 0; start < end; start += 1) {
        const node = queue[start];
        for (let edge = head[node]; edge !== -1; edge = next[edge]) {
          const neighbor = to[edge];
          if (levels[neighbor] !== -1 || capacity[edge] <= epsilon) continue;
          levels[neighbor] = levels[node] + 1;
          queue[end++] = neighbor;
        }
      }
      if (levels[sink] === -1) return levels;

      current.set(head);
      let node = source;
      let depth = 0;
      flow[0] = Infinity;
      while (current[source] !== -1) {
        if (node === sink) {
          const amount = flow[depth];
          for (let index = 0; index < depth; index += 1) {
            const edge = path[index];
            capacity[edge] -= amount;
            capacity[edge ^ 1] += amount;
          }
          node = source;
          depth = 0;
          continue;
        }

        const edge = current[node];
        if (edge === -1) {
          const parentEdge = path[--depth];
          node = to[parentEdge ^ 1];
          current[node] = next[parentEdge];
        } else if (capacity[edge] > epsilon && levels[to[edge]] === levels[node] + 1) {
          path[depth] = edge;
          flow[depth + 1] = Math.min(flow[depth], capacity[edge]);
          depth += 1;
          node = to[edge];
        } else {
          current[node] = next[edge];
        }
      }
    }
  }
}

function squaredColorDistance(colors: Float32Array, offset: number, color: Color) {
  return (colors[offset] - color[0]) ** 2 + (colors[offset + 1] - color[1]) ** 2 + (colors[offset + 2] - color[2]) ** 2;
}

export function closestColor(colors: Float32Array, index: number, palette: Color[]) {
  let distance = Infinity;
  for (const color of palette) distance = Math.min(distance, squaredColorDistance(colors, index * 3, color));
  return distance;
}

export function representativeColors(colors: Float32Array, samples: number[], limit: number) {
  const buckets = new Map<number, { total: Color; count: number }>();
  for (const index of samples) {
    const offset = index * 3;
    const light = colors[offset];
    const red = colors[offset + 1];
    const blue = colors[offset + 2];
    const key = (Math.floor(light / COLOR_BUCKET) * 64 + Math.floor(red / COLOR_BUCKET) + 32) * 64 + Math.floor(blue / COLOR_BUCKET) + 32;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.total[0] += light;
      bucket.total[1] += red;
      bucket.total[2] += blue;
      bucket.count += 1;
    } else {
      buckets.set(key, { total: [light, red, blue], count: 1 });
    }
  }
  return [...buckets.values()].sort((first, second) => second.count - first.count).slice(0, limit).map(({ total, count }): Color => [total[0] / count, total[1] / count, total[2] / count]);
}

export function selectionColors(rgba: Uint8ClampedArray) {
  const colors = new Float32Array(rgba.length / 4 * 3);
  for (let offset = 0, index = 0; offset < rgba.length; offset += 4, index += 3) {
    const red = rgba[offset];
    const blue = rgba[offset + 2];
    const light = 0.2126 * red + 0.7152 * rgba[offset + 1] + 0.0722 * blue;
    colors[index] = light * 0.62;
    colors[index + 1] = (red - light) * 0.85;
    colors[index + 2] = (blue - light) * 0.85;
  }
  return colors;
}

export class ProgressiveSelection {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array<ArrayBuffer>;
  private readonly labels: Uint8Array<ArrayBuffer>;
  private readonly colors: Float32Array<ArrayBuffer>;
  private readonly horizontal: Float32Array<ArrayBuffer>;
  private readonly vertical: Float32Array<ArrayBuffer>;
  private readonly visible: Uint8Array<ArrayBuffer>;
  private sensitivity = -1;
  private minimumCrossingWeight = 0;

  constructor(width: number, height: number, rgba: Uint8ClampedArray) {
    const count = width * height;
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(count);
    this.labels = new Uint8Array(count);
    this.colors = selectionColors(rgba);
    this.horizontal = new Float32Array(count);
    this.vertical = new Float32Array(count);
    this.visible = new Uint8Array(count);

    for (let index = 0; index < count; index += 1) this.visible[index] = rgba[index * 4 + 3];
  }

  private updateEdgeWeights(sensitivity: number) {
    if (sensitivity === this.sensitivity) return;
    this.sensitivity = sensitivity;
    const { width, height, colors } = this;
    const count = width * height;
    const contrastScale = 145 * 2 ** ((DEFAULT_SELECTION_SENSITIVITY - sensitivity) / 25);
    const linkWeight = (distance: number) => 0.08 + 4 / (1 + distance / contrastScale);
    const allowedContrast = 4 + 96 * (1 - sensitivity / 100) ** 1.5;
    this.minimumCrossingWeight = Math.fround(linkWeight(allowedContrast ** 2));
    const weight = (first: number, second: number) => {
      if (!this.visible[first] || !this.visible[second]) return 0.01;
      const a = first * 3;
      const b = second * 3;
      const distance = (colors[a] - colors[b]) ** 2 + (colors[a + 1] - colors[b + 1]) ** 2 + (colors[a + 2] - colors[b + 2]) ** 2;
      return linkWeight(distance);
    };
    for (let index = 0; index < count; index += 1) {
      if (index % width + 1 < width) this.horizontal[index] = weight(index, index + 1);
      if (index + width < count) this.vertical[index] = weight(index, index + width);
    }
  }

  clear() {
    this.pixels.fill(0);
    this.labels.fill(0);
  }

  update({ mode, radius, shape, sensitivity = DEFAULT_SELECTION_SENSITIVITY, points }: SelectionStroke) {
    const { width, height, pixels, labels, visible, colors } = this;
    const desired = mode === "add" ? 1 : 0;
    const touched = new Uint8Array(pixels.length);
    const seeds: number[] = [];
    const samples: number[] = [];
    let left = width;
    let top = height;
    let right = 0;
    let bottom = 0;

    const visit = (index: number) => {
      if (touched[index] || !visible[index]) return;
      touched[index] = 1;
      labels[index] = desired + 1;
      samples.push(index);
      if (pixels[index] !== desired) seeds.push(index);
    };
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index];
      const previous = points[index - 1] || current;
      const bounds = forEachStrokePixel(this, previous, current, radius, shape, visit);
      if (!bounds) continue;
      left = Math.min(left, bounds.left);
      top = Math.min(top, bounds.top);
      right = Math.max(right, bounds.right);
      bottom = Math.max(bottom, bounds.bottom);
    }
    if (!seeds.length) return false;

    const edgeSensitivity = Math.max(0, Math.min(100, sensitivity));
    this.updateEdgeWeights(edgeSensitivity);
    const expansionCost = 0.22 + 0.0036 * (edgeSensitivity - DEFAULT_SELECTION_SENSITIVITY);
    const padding = Math.max(12, radius * 3);
    const nearby: number[] = [];
    for (let y = Math.max(0, Math.floor(top - padding)); y <= Math.min(height - 1, bottom + padding); y += 3) {
      for (let x = Math.max(0, Math.floor(left - padding)); x <= Math.min(width - 1, right + padding); x += 3) {
        const index = y * width + x;
        if (visible[index] && pixels[index] === desired) nearby.push(index);
      }
    }

    const targetColors = [...representativeColors(colors, samples, 8), ...representativeColors(colors, nearby, 6)];
    const oppositeSamples: number[] = [];
    const oppositeLabels: number[] = [];
    const stride = Math.max(1, Math.floor(pixels.length / 1200));
    for (let index = 0; index < pixels.length; index += 1) {
      if (!visible[index] || touched[index] || pixels[index] === desired) continue;
      if (labels[index]) oppositeLabels.push(index);
      else if (index % stride === 0 && closestColor(colors, index, targetColors) >= MINIMUM_OPPOSITE_DISTANCE) oppositeSamples.push(index);
    }
    const oppositeColors = [...representativeColors(colors, oppositeLabels, 8), ...representativeColors(colors, oppositeSamples, 10)];

    const source = pixels.length;
    const sink = source + 1;
    // Subtract uses the same cut with the roles of the selection and background swapped.
    const fixed = new Uint8Array(pixels.length);
    let freeCount = 0;
    for (let index = 0; index < pixels.length; index += 1) {
      if (!visible[index]) fixed[index] = desired ? EXCLUDE : INCLUDE;
      else if (touched[index] || pixels[index] === desired) fixed[index] = INCLUDE;
      else if (labels[index] && labels[index] !== desired + 1) fixed[index] = EXCLUDE;
      else freeCount += 1;
    }

    const graph = new MinimumCut(sink + 1, freeCount * 3);
    const fixedPreference = (neighbor: number, weight: number) => {
      if (fixed[neighbor] === INCLUDE) return weight;
      if (fixed[neighbor] === EXCLUDE) return -weight;
      return 0;
    };
    for (let index = 0; index < pixels.length; index += 1) {
      if (fixed[index] !== FREE) continue;
      const horizontal = this.horizontal[index];
      const vertical = this.vertical[index];
      if (horizontal && fixed[index + 1] === FREE) graph.add(index, index + 1, horizontal, horizontal);
      if (vertical && fixed[index + width] === FREE) graph.add(index, index + width, vertical, vertical);

      const target = closestColor(colors, index, targetColors);
      const opposite = closestColor(colors, index, oppositeColors);
      const evidence = Number.isFinite(opposite) ? (opposite - target) / (opposite + target + 240) : 0;
      let preference = evidence * 2.4 - expansionCost;
      // A link to a fixed neighbor is equivalent to a direct cost for assigning this pixel.
      if (horizontal) preference += fixedPreference(index + 1, horizontal);
      if (vertical) preference += fixedPreference(index + width, vertical);
      if (index % width) preference += fixedPreference(index - 1, this.horizontal[index - 1]);
      if (index >= width) preference += fixedPreference(index - width, this.vertical[index - width]);
      if (preference > 0) graph.add(source, index, preference);
      else if (preference < 0) graph.add(index, sink, -preference);
    }

    const cut = graph.sourceSide(source, sink);
    const queue = new Int32Array(pixels.length);
    let end = 0;
    const enqueue = (index: number) => {
      if (pixels[index] !== desired && (fixed[index] === INCLUDE || cut[index] !== -1)) {
        pixels[index] = desired;
        queue[end++] = index;
      }
    };
    for (const index of seeds) enqueue(index);
    const minimumCrossingWeight = this.minimumCrossingWeight;
    for (let start = 0; start < end; start += 1) {
      const index = queue[start];
      // The graph cut proposes pixels. Commit only those reachable without crossing a stronger edge.
      if (index % width > 0 && this.horizontal[index - 1] >= minimumCrossingWeight) enqueue(index - 1);
      if (this.horizontal[index] >= minimumCrossingWeight) enqueue(index + 1);
      if (index >= width && this.vertical[index - width] >= minimumCrossingWeight) enqueue(index - width);
      if (this.vertical[index] >= minimumCrossingWeight) enqueue(index + width);
    }
    return end > 0;
  }
}

