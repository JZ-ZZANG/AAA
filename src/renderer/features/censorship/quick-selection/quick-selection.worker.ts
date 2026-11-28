import { ProgressiveSelection } from "./quick-selection";
import type { RefinedSelection, SelectionStroke } from "./quick-selection";
import { detailedSelectionPreview, expandSelection, refineSelectionGeometry, refineSelectionTiles, selectionForPainting, selectionPreviewOverlay } from "./quick-selection-refinement";
import type { SelectionGeometry, SelectionPreview, SelectionSource } from "./quick-selection-refinement";

export type SelectionRequest =
  | { type: "load"; bitmap: ImageBitmap }
  | { type: "stroke"; revision: number; stroke: SelectionStroke }
  | { type: "clear" }
  | { type: "detail"; revision: number; expansion: number }
  | { type: "cancel-detail" }
  | { type: "refine"; revision: number; antialiasing: number; expansion: number; featherRadius: number };

export type SelectionResponse =
  | { type: "ready" }
  | { type: "preview"; revision: number; overlay?: SelectionPreview | null }
  | { type: "detailed"; revision: number; expansion: number; overlay: SelectionPreview | null; hasMask: boolean }
  | { type: "detail-cancelled"; revision: number }
  | { type: "refined"; revision: number; mask: RefinedSelection | null }
  | { type: "error" };

const PREVIEW_MAX_SIDE = 240;
let original: ImageBitmap;
let preview: ImageData;
let selection: ProgressiveSelection;
let geometry: SelectionGeometry | null | undefined;
let expandedGeometry: { size: number; mask: SelectionGeometry } | undefined;
let detailTask = 0;
const strokes: SelectionStroke[] = [];

function invalidateRefinement() {
  detailTask += 1;
  geometry = undefined;
  expandedGeometry = undefined;
}

function load(bitmap: ImageBitmap) {
  original?.close();
  original = bitmap;
  const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, width, height);
  preview = context.getImageData(0, 0, width, height);
  selection = new ProgressiveSelection(width, height, preview.data);
  strokes.length = 0;
  invalidateRefinement();
}

function originalSource(): SelectionSource {
  const bitmap = original;
  const canvas = new OffscreenCanvas(1, 1);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  return {
    width: bitmap.width,
    height: bitmap.height,
    readRows(left, top, width, height) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.globalCompositeOperation = "copy";
      context.drawImage(bitmap, left, top, width, height, 0, 0, width, height);
      return context.getImageData(0, 0, width, height).data;
    }
  };
}

function geometryForExpansion(expansion: number) {
  if (!geometry || !expansion) return geometry;
  if (expandedGeometry?.size !== expansion) expandedGeometry = { size: expansion, mask: expandSelection(geometry, expansion) };
  return expandedGeometry.mask;
}

async function refinePreview(task: number, expansion: number): Promise<SelectionPreview | null | undefined> {
  if (geometry === undefined) {
    const tiles = refineSelectionTiles(selection, preview.data, originalSource(), strokes);
    let deadline = performance.now() + 10;
    let next = tiles.next();
    while (!next.done) {
      if (performance.now() >= deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (detailTask !== task) return undefined;
        deadline = performance.now() + 10;
      }
      next = tiles.next();
    }
    geometry = next.value;
  }
  const mask = geometryForExpansion(expansion);
  return mask ? selectionPreviewOverlay(detailedSelectionPreview(mask, original.width, original.height), 255) : null;
}

self.addEventListener("message", (event: MessageEvent<SelectionRequest>) => {
  const request = event.data;
  const send = (response: SelectionResponse, transfer: Transferable[] = []) => self.postMessage(response, { transfer });
  try {
    switch (request.type) {
      case "load":
        load(request.bitmap);
        send({ type: "ready" });
        break;
      case "clear":
        selection.clear();
        strokes.length = 0;
        invalidateRefinement();
        break;
      case "cancel-detail":
        detailTask += 1;
        break;
      case "stroke": {
        const { width, height } = preview;
        const { mode, radius, shape, sensitivity, points } = request.stroke;
        const replaceDetailedPreview = Boolean(geometry);
        strokes.push(request.stroke);
        invalidateRefinement();
        const changed = selection.update({
          mode,
          radius: Math.max(0.75, radius * width / original.width),
          shape,
          sensitivity,
          points: points.map(({ x, y }) => ({ x: x * width / original.width - 0.5, y: y * height / original.height - 0.5 }))
        });
        const overlay = changed || replaceDetailedPreview ? selectionPreviewOverlay(selection, 1, false) : undefined;
        send({ type: "preview", revision: request.revision, overlay }, overlay ? [overlay.rgba.buffer] : []);
        break;
      }
      case "detail": {
        const task = ++detailTask;
        void refinePreview(task, request.expansion).then((overlay) => {
          if (overlay === undefined || task !== detailTask) send({ type: "detail-cancelled", revision: request.revision });
          else send({ type: "detailed", revision: request.revision, expansion: request.expansion, overlay, hasMask: Boolean(geometry) }, overlay ? [overlay.rgba.buffer] : []);
        }).catch(() => {
          if (task === detailTask) send({ type: "error" });
          else send({ type: "detail-cancelled", revision: request.revision });
        });
        break;
      }
      case "refine": {
        if (geometry === undefined) geometry = refineSelectionGeometry(selection, preview.data, originalSource(), strokes);
        const expanded = geometryForExpansion(request.expansion);
        const mask = expanded ? selectionForPainting(expanded, request.antialiasing, request.featherRadius) : null;
        send({ type: "refined", revision: request.revision, mask }, mask ? [mask.pixels.buffer] : []);
        break;
      }
    }
  } catch {
    send({ type: "error" });
  }
});
