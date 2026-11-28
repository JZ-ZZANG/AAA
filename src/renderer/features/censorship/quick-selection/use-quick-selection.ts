import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { RefinedSelection, SelectionPoint, SelectionStroke } from "./quick-selection";
import type { SelectionPreview } from "./quick-selection-refinement";
import type { SelectionRequest, SelectionResponse } from "./quick-selection.worker";
import SelectionWorker from "./quick-selection.worker?worker&inline";

type SelectionBrush = Omit<SelectionStroke, "points"> & { id: number };
type PendingStroke = SelectionBrush & Pick<SelectionStroke, "points">;
type Session = {
  worker: Worker;
  ready: boolean;
  running: "stroke" | "detail" | "refine" | null;
  revision: number;
  queued: PendingStroke[];
  drawing: boolean;
  detailPending: boolean;
  resolve: ((mask: RefinedSelection | null) => void) | null;
};

export function useQuickSelection(active: boolean, original: RefObject<HTMLCanvasElement | null>, editor: RefObject<HTMLCanvasElement | null>, expansion: number) {
  const previewRef = useRef<HTMLCanvasElement>(null);
  const sessionRef = useRef<Session>(null);
  const expansionRef = useRef(expansion);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hasMask, setHasMask] = useState(false);
  const [error, setError] = useState("");

  function showPreview(overlay: SelectionPreview | null) {
    const canvas = previewRef.current;
    if (!canvas) return;
    if (!overlay) { canvas.style.display = "none"; return; }
    const { width, height, rgba } = overlay;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    canvas.getContext("2d")?.putImageData(new ImageData(rgba, width, height), 0, 0);
    canvas.style.display = "block";
  }

  function sendNextRequest(session: Session) {
    if (!session.ready || session.running) return;
    const stroke = session.queued.shift();
    let request: SelectionRequest;
    if (stroke) request = { type: "stroke", revision: session.revision, stroke };
    else if (session.detailPending && !session.drawing) {
      session.detailPending = false;
      request = { type: "detail", revision: session.revision, expansion: expansionRef.current };
    } else return;
    session.worker.postMessage(request);
    session.running = request.type;
    setBusy(true);
  }

  useEffect(() => {
    if (expansionRef.current === expansion) return;
    expansionRef.current = expansion;
    const session = sessionRef.current;
    if (!session?.ready || session.drawing || (!hasMask && session.running !== "detail")) return;
    session.detailPending = true;
    sendNextRequest(session);
  }, [expansion, hasMask]);

  useEffect(() => {
    setReady(false);
    setBusy(false);
    setHasMask(false);
    setError("");
    showPreview(null);
    if (!active || !original.current || !editor.current) return;

    let worker: Worker;
    try { worker = new SelectionWorker(); }
    catch { setError("빠른 선택을 시작하지 못했습니다."); return; }
    const session: Session = {
      worker, ready: false, running: null, revision: 0, queued: [], drawing: false, detailPending: false, resolve: null
    };
    sessionRef.current = session;

    function stop() {
      if (sessionRef.current !== session) return;
      sessionRef.current = null;
      showPreview(null);
      session.resolve?.(null);
      worker.terminate();
    }

    function fail() {
      if (sessionRef.current !== session) return;
      stop();
      setReady(false);
      setBusy(false);
      setHasMask(false);
      setError("빠른 선택을 계산하지 못했습니다. 도구를 다시 열어 주세요.");
    }

    worker.addEventListener("error", fail);
    worker.addEventListener("messageerror", fail);
    worker.addEventListener("message", ({ data }: MessageEvent<SelectionResponse>) => {
      if (sessionRef.current !== session) return;
      if (data.type === "error") { fail(); return; }
      if (data.type === "ready") {
        session.ready = true;
        setReady(true);
        return;
      }
      if (data.revision !== session.revision) return;

      session.running = null;
      setBusy(false);
      if (data.type === "detail-cancelled") { sendNextRequest(session); return; }
      if (data.type === "refined") {
        session.resolve?.(data.mask);
        session.resolve = null;
        sendNextRequest(session);
        return;
      }
      if (data.type === "detailed") {
        if (!session.drawing && !session.queued.length && data.expansion === expansionRef.current) {
          showPreview(data.overlay);
          setHasMask(data.hasMask);
        }
        sendNextRequest(session);
        return;
      }

      if (data.overlay !== undefined) {
        showPreview(data.overlay);
        setHasMask(Boolean(data.overlay));
      }
      sendNextRequest(session);
    });

    const { width, height } = editor.current;
    createImageBitmap(original.current, { resizeWidth: width, resizeHeight: height }).then((bitmap) => {
      if (sessionRef.current !== session) { bitmap.close(); return; }
      const request: SelectionRequest = { type: "load", bitmap };
      worker.postMessage(request, [bitmap]);
    }).catch(fail);
    return stop;
  }, [active, original, editor]);

  function queueStroke({ id, mode, radius, shape, sensitivity }: SelectionBrush, from: SelectionPoint, to: SelectionPoint) {
    const session = sessionRef.current;
    if (!session?.ready || session.resolve) return false;
    if (!session.drawing && session.running === "detail") session.worker.postMessage({ type: "cancel-detail" } satisfies SelectionRequest);
    session.drawing = true;
    session.detailPending = false;
    const pending = session.queued.at(-1);
    if (pending?.id === id) pending.points.push(to);
    else session.queued.push({ id, mode, radius, shape, sensitivity, points: from === to ? [to] : [from, to] });
    sendNextRequest(session);
    return true;
  }

  function finishStroke() {
    const session = sessionRef.current;
    if (!session?.drawing) return;
    session.drawing = false;
    session.detailPending = true;
    sendNextRequest(session);
  }

  function clear() {
    const session = sessionRef.current;
    if (session?.ready) {
      session.revision += 1;
      session.queued.length = 0;
      session.running = null;
      session.drawing = false;
      session.detailPending = false;
      session.resolve?.(null);
      session.resolve = null;
      session.worker.postMessage({ type: "clear" } satisfies SelectionRequest);
    }
    showPreview(null);
    setHasMask(false);
    setBusy(false);
  }

  function refine(antialiasing: number, featherRadius: number) {
    const session = sessionRef.current;
    if (!session?.ready || session.running || !hasMask) return Promise.resolve(null);
    return new Promise<RefinedSelection | null>((resolve) => {
      session.resolve = resolve;
      session.running = "refine";
      setBusy(true);
      session.worker.postMessage({ type: "refine", revision: session.revision, antialiasing, expansion, featherRadius } satisfies SelectionRequest);
    });
  }

  return { previewRef, ready, busy, hasMask, error, queueStroke, finishStroke, clear, refine };
}
