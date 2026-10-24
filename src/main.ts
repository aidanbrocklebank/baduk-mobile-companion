import "./style.css";
import { ArrowLeft, ArrowRight, Camera, ImageUp, RefreshCw, X, createIcons } from "lucide";
import { BLACK, EMPTY, WHITE, groupAt, scoreArea, type Board, type Stone } from "./board";
import { pointFromEvent, renderDiagram } from "./diagram";
import { applyH, type Pt } from "./geometry";
import { estimateOwnership, loadModel, suggestDead } from "./katago";
import { BOARD_SIZES, classify, detectGrid, gridCorners, gridFromCorners, type GridFit, type RGBAImage } from "./vision";

const MODEL_URL = "models/katago.onnx";
const MAX_PHOTO_SIDE = 1600;
const UNCERTAIN_BELOW = 0.25;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const photoCanvas = $<HTMLCanvasElement>("photo");
const diagram = document.getElementById("diagram") as unknown as SVGSVGElement;
const komiInput = $<HTMLInputElement>("komi");
const sizeSelect = $<HTMLSelectElement>("size");
const statusEl = $<HTMLParagraphElement>("status");

// ---------------------------------------------------------------------------------------------
// State

let photo: { bitmap: HTMLCanvasElement; img: RGBAImage } | null = null;
let grid: GridFit | null = null;
let corners: Pt[] = [];
let board: Board | null = null;
let uncertain: boolean[] = [];
let dead: boolean[] = [];
type Stage = 1 | 2 | 3;
/** 1: fix stones, 2: confirm dead stones, 3: score. */
let stage: Stage = 2;
/** Furthest step the user may jump to; confirming a step unlocks the next. */
let unlocked: Stage = 2;
/** Bumped by Clear and new photos so late KataGo results for an old board are ignored. */
let boardGeneration = 0;
let analysing = false;
let analysisPending = false;
/** Shown in the Refresh button while the model downloads, e.g. "45%". */
let katagoProgress = "";
let katagoFailed = false;
/** KataGo's latest suggestion and the stones it was computed for. */
let suggestion: { key: string; dead: boolean[] } | null = null;
/** Once the user edits dead marks or confirms them, KataGo results no longer overwrite them. */
let deadTouched = false;

function komi(): number {
  const v = parseFloat(komiInput.value);
  return Number.isFinite(v) ? v : 0;
}

try {
  const saved = localStorage.getItem("komi");
  if (saved) komiInput.value = saved;
} catch {
  // storage unavailable: keep the default
}

// ---------------------------------------------------------------------------------------------
// Photo loading and grid fitting

async function loadPhoto(file: File) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  // Phone photos are ~12 MP; the default low-quality downscale aliases the thin grid lines.
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  photo = { bitmap: c, img: ctx.getImageData(0, 0, c.width, c.height) };

  showStartMessage("Reading the board…");
  await nextFrame();
  showStartMessage("");
  // The stone read is usually right, so start at the dead stones. If the board wasn't found,
  // the user needs the photo step to drag the grid into place.
  stage = 2;
  unlocked = 2;
  boardGeneration++;
  if (!detectBoard(BOARD_SIZES)) stage = 1;
  refresh();
}

/**
 * Finds the grid in the photo, trying the given board sizes (all of them for a new photo; just
 * the dropdown's when the user overrides it), then reads the stones and shows the size found.
 * Returns false if the board wasn't found (a centred grid is used, for dragging into place).
 */
function detectBoard(sizes: number[]): boolean {
  if (!photo) return false;
  const n = parseInt(sizeSelect.value, 10);
  const det = detectGrid(photo.img, sizes);
  if (det) {
    grid = det.grid;
    sizeSelect.value = String(grid.size);
  } else {
    const { width: w, height: h } = photo.img;
    const m = Math.min(w, h) * 0.15;
    grid = gridFromCorners(n, [{ x: m, y: m }, { x: w - m, y: m }, { x: w - m, y: h - m }, { x: m, y: h - m }]);
  }
  corners = gridCorners(grid);
  readStones();
  return det !== null;
}

function clearBoard() {
  boardGeneration++; // results for the cleared board are dropped
  photo = null;
  grid = null;
  board = null;
  showStartMessage("");
  refresh();
}

/** Called whenever the stones change wholesale; dead marks must be re-confirmed afterwards. */
function readStones() {
  if (!photo || !grid) return;
  unlocked = Math.min(unlocked, 2) as Stage;
  const cls = classify(photo.img, grid);
  board = { size: grid.size, stones: cls.stones };
  uncertain = cls.confidence.map((c) => c < UNCERTAIN_BELOW);
  dead = new Array<boolean>(cls.stones.length).fill(false);
  deadTouched = false;
  drawPhoto();
  refresh();
  analyse();
}

// ---------------------------------------------------------------------------------------------
// Photo canvas with draggable grid corners

function handleRadius() {
  return Math.max(photoCanvas.width, photoCanvas.height) * 0.018;
}

function drawPhoto() {
  if (!photo || !grid) return;
  photoCanvas.width = photo.bitmap.width;
  photoCanvas.height = photo.bitmap.height;
  const ctx = photoCanvas.getContext("2d")!;
  ctx.drawImage(photo.bitmap, 0, 0);
  const n = grid.size;
  const lw = Math.max(1.5, photoCanvas.width / 500);
  ctx.strokeStyle = "rgba(230, 30, 30, 0.85)";
  ctx.lineWidth = lw;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    for (const [a, b] of [[{ x: i, y: 0 }, { x: i, y: n - 1 }], [{ x: 0, y: i }, { x: n - 1, y: i }]]) {
      const p = applyH(grid.H, a), q = applyH(grid.H, b);
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
    }
  }
  ctx.stroke();
  // What was read at each point, as small dots, so misalignment is easy to spot.
  if (board) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const s = board.stones[y * n + x];
        if (s === EMPTY) continue;
        const p = applyH(grid.H, { x, y });
        ctx.beginPath();
        ctx.arc(p.x, p.y, lw * 2.5, 0, Math.PI * 2);
        ctx.fillStyle = s === BLACK ? "#16c60c" : "#e81ce8";
        ctx.fill();
      }
    }
  }
  for (const c of corners) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, handleRadius(), 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
    ctx.fill();
    ctx.lineWidth = lw * 1.5;
    ctx.strokeStyle = "#e61e1e";
    ctx.stroke();
  }
}

function canvasPoint(ev: PointerEvent): Pt {
  const r = photoCanvas.getBoundingClientRect();
  // object-fit: contain may letterbox the bitmap inside the element.
  const s = Math.min(r.width / photoCanvas.width, r.height / photoCanvas.height);
  const ox = (r.width - photoCanvas.width * s) / 2, oy = (r.height - photoCanvas.height * s) / 2;
  return { x: (ev.clientX - r.left - ox) / s, y: (ev.clientY - r.top - oy) / s };
}

let dragging = -1;
/** Corner minus finger at first touch, kept while dragging so the corner moves relative to the touch. */
let dragOffset: Pt = { x: 0, y: 0 };
photoCanvas.addEventListener("pointerdown", (ev) => {
  if (!grid) return;
  const p = canvasPoint(ev);
  let best = -1, bestD = handleRadius() * 3;
  corners.forEach((c, k) => {
    const d = Math.hypot(c.x - p.x, c.y - p.y);
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  });
  if (best >= 0) {
    dragging = best;
    dragOffset = { x: corners[best].x - p.x, y: corners[best].y - p.y };
    try {
      photoCanvas.setPointerCapture(ev.pointerId);
    } catch {
      // synthetic or already-released pointer: dragging still works without capture
    }
  }
});
photoCanvas.addEventListener("pointermove", (ev) => {
  if (dragging < 0 || !grid) return;
  const p = canvasPoint(ev);
  // Kept on the photo so a handle can never be dragged out of reach.
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
  corners[dragging] = { x: clamp(p.x + dragOffset.x, photoCanvas.width), y: clamp(p.y + dragOffset.y, photoCanvas.height) };
  grid = gridFromCorners(grid.size, corners);
  drawPhoto();
});
const endDrag = () => {
  if (dragging < 0) return;
  dragging = -1;
  readStones();
};
photoCanvas.addEventListener("pointerup", endDrag);
photoCanvas.addEventListener("pointercancel", endDrag);

// ---------------------------------------------------------------------------------------------
// Diagram editing

diagram.addEventListener("click", (ev) => {
  if (!board) return;
  const i = pointFromEvent(diagram, board.size, ev);
  if (i < 0) return;
  if (stage === 1) {
    const next: Record<Stone, Stone> = { [EMPTY]: BLACK, [BLACK]: WHITE, [WHITE]: EMPTY };
    board.stones[i] = next[board.stones[i]];
    uncertain[i] = false;
    dead = new Array<boolean>(board.stones.length).fill(false);
    deadTouched = false;
    unlocked = Math.min(unlocked, 2) as Stage;
    drawPhoto();
    refresh();
    analyse();
  } else if (stage === 2) {
    const g = groupAt(board, i);
    if (!g) return;
    const value = !dead[i];
    for (const p of g.points) dead[p] = value;
    deadTouched = true;
    refresh();
  }
});

function goTo(s: Stage) {
  stage = s;
  refresh();
  window.scrollTo({ top: 0 });
}
$("back").addEventListener("click", () => stage > 1 && goTo((stage - 1) as Stage));
$("next").addEventListener("click", () => {
  if (stage === 3) return;
  const next = (stage + 1) as Stage;
  if (stage === 2) deadTouched = true; // confirmed: keep these marks even if KataGo answers later
  unlocked = Math.max(unlocked, next) as Stage;
  goTo(next);
});
$("refresh").addEventListener("click", () => {
  if (!board) return;
  if (stage === 1) {
    // Stones step: find the grid again from scratch (drops corner drags and stone edits).
    detectBoard([parseInt(sizeSelect.value, 10)]);
  } else {
    deadTouched = false;
    if (suggestion && suggestion.key === stonesKey(board)) dead = suggestion.dead.slice();
    else analyse(); // its result will apply when it arrives
  }
  // Usually instant, so give the press visible feedback: one turn of the icon.
  const icon = $("refresh-icon");
  icon.classList.remove("spin-once");
  void icon.offsetWidth; // restart the animation on repeated taps
  icon.classList.add("spin-once");
  refresh();
});
$("refresh-icon").addEventListener("animationend", () => $("refresh-icon").classList.remove("spin-once"));
$("clear").addEventListener("click", clearBoard);
for (const b of document.querySelectorAll<HTMLButtonElement>("#steps button")) {
  b.addEventListener("click", () => goTo(parseInt(b.dataset.stage!, 10) as Stage));
}

// ---------------------------------------------------------------------------------------------
// KataGo dead-stone suggestions

/** True inside the Capacitor Android app, where the model ships in the APK's assets. */
function isNativeApp(): boolean {
  return Boolean((window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
}

async function fetchModel(url: string): Promise<Uint8Array> {
  let cache: Cache | null = null;
  try {
    if (isNativeApp()) throw new Error("bundled"); // already local; don't duplicate 115 MB in the cache
    cache = await caches.open("katago-models-v1");
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  } catch {
    cache = null; // Cache API needs a secure context; plain-http LAN testing falls back to HTTP caching
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`model download failed (${res.status})`);
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total) setKatagoProgress(`${Math.round((got / total) * 100)}%`);
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.length;
  }
  try {
    await cache?.put(url, new Response(buf));
  } catch {
    // quota or similar: just don't cache
  }
  return buf;
}

let modelBytes: Promise<Uint8Array> | null = null;

function stonesKey(b: Board): string {
  return b.stones.join("");
}

function getSession() {
  modelBytes ??= fetchModel(MODEL_URL);
  return modelBytes.then((bytes) => loadModel(bytes));
}

/**
 * Requests KataGo suggestions for the current board. Inference can't be cancelled, so at most
 * one run is in flight; requests made meanwhile collapse into a single follow-up run on the
 * latest stones instead of queueing behind each other.
 */
function analyse() {
  analysisPending = true;
  if (!analysing) void runAnalyses();
}

async function runAnalyses() {
  analysing = true;
  katagoFailed = false;
  refresh();
  while (analysisPending && board) {
    analysisPending = false;
    const generation = boardGeneration;
    const snapshot: Board = { size: board.size, stones: board.stones.slice() };
    const key = stonesKey(snapshot);
    try {
      const session = await getSession();
      setKatagoProgress("");
      const t0 = performance.now();
      const own = await estimateOwnership(session, snapshot, komi());
      const lead = own.blackLead;
      console.info(`KataGo: ${Math.round(performance.now() - t0)} ms, expects ${lead >= 0 ? "B" : "W"}+${Math.abs(lead).toFixed(1)}`);
      if (generation !== boardGeneration || !board || stonesKey(board) !== key) continue; // stale
      suggestion = { key, dead: suggestDead(snapshot, own.ownership) };
      if (!deadTouched) dead = suggestion.dead.slice();
    } catch (e) {
      katagoFailed = true;
      modelBytes = null;
      console.error("KataGo failed", e);
      break;
    }
  }
  analysing = false;
  refresh();
}

// ---------------------------------------------------------------------------------------------
// Rendering

function setKatagoProgress(text: string) {
  katagoProgress = text;
  refresh();
}

function showStartMessage(text: string) {
  $("start-msg").textContent = text;
  $("start-msg").hidden = !text;
}

function instructions(): string {
  if (stage === 1) return "Tap a point to cycle the stone colour.";
  if (stage === 2) return katagoFailed ? "KataGo couldn't run. Tap a group to mark it dead or alive." : "Tap a group to mark it dead or alive.";
  return "";
}

function refresh() {
  const loaded = board !== null;
  $("start").hidden = loaded;
  $("clear").hidden = !loaded;
  for (const id of ["steps", "board-section"]) $(id).hidden = !loaded;
  $("photo-section").hidden = !loaded || stage !== 1;
  $("score-section").hidden = !loaded || stage !== 3;
  if (!board) return;

  document.querySelectorAll<HTMLButtonElement>("#steps button").forEach((b) => {
    const s = parseInt(b.dataset.stage!, 10);
    b.setAttribute("aria-current", String(s === stage));
    b.disabled = s > unlocked;
  });
  $("back").hidden = stage === 1;
  $("refresh").hidden = stage === 3;
  $("refresh").title = stage === 1
    ? "Find the grid in the photo again, discarding your changes"
    : "Discard your changes and use KataGo's suggestions again";
  $("next").hidden = stage === 3;
  // KataGo never blocks anything: the Refresh icon spins while it works.
  $("refresh-icon").classList.toggle("spin", analysing);
  $("refresh-label").textContent = analysing && katagoProgress ? katagoProgress : "Refresh";
  $("next-label").textContent = stage === 1 ? "Confirm stones" : "Confirm groups";
  statusEl.textContent = instructions();
  statusEl.hidden = !statusEl.textContent;

  const score = scoreArea(board, dead, komi());
  const noDead = new Array<boolean>(board.stones.length).fill(false);
  renderDiagram(diagram, {
    board,
    dead: stage === 1 ? noDead : dead,
    area: stage === 3 ? score.area : null,
    uncertain: stage === 1 ? uncertain : noDead,
  });
  const k = score.komi;
  $("score-black").textContent = `${score.black}`;
  $("score-white").textContent = `${score.white - k} + ${k} komi = ${score.white}`;
  const m = score.margin;
  $("result").textContent = m === 0 ? "Jigo (draw)" : `${m > 0 ? "Black" : "White"} wins by ${Math.abs(m)}`;
}

function nextFrame() {
  return new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
}

// ---------------------------------------------------------------------------------------------
// Wiring

for (const id of ["camera-input", "file-input"]) {
  $<HTMLInputElement>(id).addEventListener("change", (ev) => {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) loadPhoto(file).catch((e) => showStartMessage(`Couldn't load that photo: ${(e as Error).message}`));
  });
}

komiInput.addEventListener("input", () => {
  try {
    localStorage.setItem("komi", komiInput.value);
  } catch {
    // ignore
  }
  refresh();
});

// Overrides the detected size for this photo. A different line count needs a fresh fit, since
// the old grid's corners may be wrong.
sizeSelect.addEventListener("change", () => detectBoard([parseInt(sizeSelect.value, 10)]));

createIcons({ icons: { ArrowLeft, ArrowRight, Camera, ImageUp, RefreshCw, X } });

// Warm KataGo up in the background so the first photo doesn't wait for the model.
getSession().catch(() => {
  modelBytes = null; // retried on the first analysis
});
