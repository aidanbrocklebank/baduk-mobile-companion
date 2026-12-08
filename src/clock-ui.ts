import { registerPlugin } from "@capacitor/core";
import { GoClock, formatClock, formatTotal, type Player } from "./clock";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The bottom half is player 0, the top half (shown upside down) player 1. */
const halves: [HTMLButtonElement, HTMLButtonElement] = [$("clock-bottom"), $("clock-top")];

let clock: GoClock | null = null;
let frame = 0;
let onExit: () => void = () => {};
let wakeLock: { release(): Promise<void> } | null = null;
/** `clock.periodStarts` already announced. */
let announced = 0;

/** Opens the full-screen clock with fresh times; `exit` runs when the user leaves it. */
export function openClock(mainMs: number, byoMs: number, byoPeriods: number, exit: () => void) {
  clock = new GoClock(mainMs, byoMs, byoPeriods);
  announced = 0;
  onExit = exit;
  $("clock").hidden = false;
  void keepAwake();
  loop();
}

function closeClock() {
  clock = null;
  cancelAnimationFrame(frame);
  $("clock").hidden = true;
  void wakeLock?.release().catch(() => {});
  wakeLock = null;
  void setFullscreen(false);
  onExit();
}

/** Keeps the screen on while the clock is open (the lock drops whenever the page is hidden). */
async function keepAwake() {
  const wl = (navigator as { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock;
  if (!wl || !clock || wakeLock) return;
  try {
    wakeLock = await wl.request("screen");
    (wakeLock as unknown as EventTarget).addEventListener("release", () => (wakeLock = null));
  } catch (e) {
    console.info("Screen wake lock unavailable", e);
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void keepAwake();
});

function loop() {
  render();
  frame = requestAnimationFrame(loop);
}

function render() {
  if (!clock) return;
  clock.tick(performance.now());
  if (clock.periodStarts > announced) {
    announced = clock.periodStarts;
    void announceByoyomi();
  }
  for (const p of [0, 1] as Player[]) {
    const half = halves[p];
    const v = clock.view(p);
    setText(half.querySelector(".clock-time")!, formatClock(v.ms));
    // Period counts only appear when a number of periods was set.
    const periods = clock.byoPeriods > 0;
    let sub = "";
    if (v.phase === "flagged") sub = "out of time";
    else if (!clock.started) sub = "tap to start the other clock";
    else if (v.phase === "byo") sub = periods ? `in byo-yomi (${v.periods} left)` : "in byo-yomi";
    else if (clock.byoMs > 0) {
      sub = `with ${byoLabel(clock.byoMs)} byo-yomi`;
      if (periods) sub += ` (${clock.byoPeriods})`;
    }
    setText(half.querySelector(".clock-sub")!, sub);
    // Once the game is over, each player's total thinking time.
    setText(half.querySelector(".clock-total")!, clock.finished ? `total time: ${formatTotal(v.used)}` : "");
    half.classList.toggle("active", clock.active === p && !clock.finished);
    half.classList.toggle("flagged", v.phase === "flagged");
  }
  $("clock").classList.toggle("paused", clock.paused);
  $<HTMLButtonElement>("clock-pause").disabled = !clock.started || clock.finished;
  // While the clock runs, End game takes the place of Exit and Reset, so neither is hit by
  // accident mid-game; they come back when it's paused or over.
  $("clock-end").hidden = !clock.running;
  $("clock-exit").hidden = clock.running;
  $("clock-reset").hidden = clock.running;
  $<HTMLButtonElement>("clock-reset").disabled = !clock.started;
  $("clock-pause-icon").hidden = clock.paused;
  $("clock-play-icon").hidden = !clock.paused;
  $("clock-pause").setAttribute("aria-label", clock.paused ? "Resume" : "Pause");
  $("clock-full-icon").hidden = fullscreen;
  $("clock-unfull-icon").hidden = !fullscreen;
  $("clock-fullscreen").setAttribute("aria-label", fullscreen ? "Exit fullscreen" : "Fullscreen");
}

// ---------------------------------------------------------------------------------------------
// Spoken "byo-yomi" when a player enters a new period. Japanese "秒読み" is the real word, so a
// Japanese voice is tried first, then an English one spelt to come out close. The Android app
// uses the phone's text-to-speech (SpeechPlugin.java), since its WebView has no
// speechSynthesis; a browser uses speechSynthesis.

const Speech = registerPlugin<{ speak(opts: { text: string; lang: string }): Promise<void> }>("Speech");
const SAY = [
  { text: "秒読み", lang: "ja-JP" },
  { text: "byo yomi", lang: "en-GB" },
];

async function announceByoyomi() {
  if (isNativeApp()) {
    for (const s of SAY) {
      try {
        await Speech.speak(s);
        return;
      } catch {
        // no voice for that language (or the engine isn't up yet): try the next
      }
    }
    console.info("Couldn't announce byo-yomi: no text-to-speech voice");
  } else if ("speechSynthesis" in window) {
    const voices = speechSynthesis.getVoices();
    const s = SAY.find((x) => voices.some((v) => v.lang.replace("_", "-").startsWith(x.lang.slice(0, 2)))) ?? SAY[1];
    const u = new SpeechSynthesisUtterance(s.text);
    u.lang = s.lang;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  }
}

// ---------------------------------------------------------------------------------------------
// Fullscreen: hides the status and navigation bars. The Android app does it natively (see
// ImmersivePlugin.java), since the WebView's Fullscreen API is only for video; a browser uses
// the Fullscreen API.

const Immersive = registerPlugin<{ set(opts: { on: boolean }): Promise<void> }>("Immersive");
let fullscreen = false;

function isNativeApp(): boolean {
  return Boolean((window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
}

async function setFullscreen(on: boolean) {
  if (on === fullscreen) return;
  try {
    if (isNativeApp()) await Immersive.set({ on });
    else if (on) await document.documentElement.requestFullscreen();
    else if (document.fullscreenElement) await document.exitFullscreen();
    fullscreen = on;
  } catch (e) {
    console.error("Couldn't change fullscreen", e);
  }
  render();
}

// The browser leaves fullscreen on its own when Back or Esc is pressed.
document.addEventListener("fullscreenchange", () => {
  if (!isNativeApp() && !document.fullscreenElement && fullscreen) {
    fullscreen = false;
    render();
  }
});

$("clock-fullscreen").addEventListener("click", () => void setFullscreen(!fullscreen));

/** "30s" under a minute, else m:ss. */
function byoLabel(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)}s` : formatClock(ms);
}

/** Avoids touching the DOM 60 times a second when nothing changed. */
function setText(el: Element, text: string) {
  if (el.textContent !== text) el.textContent = text;
}

/**
 * Shows the shared confirmation modal; resolves true if the user confirms. The confirm button
 * is red for destructive actions, else the accent colour.
 */
function askConfirm(title: string, desc: string, ok: string, opts: { cancel?: string; danger?: boolean } = {}): Promise<boolean> {
  const dialog = $<HTMLDialogElement>("confirm-dialog");
  $("confirm-title").textContent = title;
  $("confirm-desc").textContent = desc;
  $("confirm-desc").hidden = !desc;
  $("confirm-ok").textContent = ok;
  $("confirm-ok").className = `btn ${opts.danger === false ? "primary" : "danger"}`;
  $("confirm-cancel").textContent = opts.cancel ?? "Cancel";
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(dialog.returnValue === "ok");
  });
}

halves.forEach((half, p) => {
  // pointerdown rather than click: a turn ends the instant the side is touched.
  half.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    if (clock?.press(p as Player, performance.now())) render();
  });
  half.addEventListener("contextmenu", (ev) => ev.preventDefault());
});

$("clock-pause").addEventListener("click", () => {
  if (!clock) return;
  clock.setPaused(!clock.paused, performance.now());
  render();
});

$("clock-reset").addEventListener("click", async () => {
  if (!clock?.started) return;
  if (!(await askConfirm("Reset the clock?", "Both clocks go back to their starting times.", "Reset"))) return;
  if (clock) clock = new GoClock(clock.mainMs, clock.byoMs, clock.byoPeriods);
  announced = 0;
  render();
});

// End game pauses at once, then asks; "No" leaves the clock paused.
$("clock-end").addEventListener("click", async () => {
  if (!clock?.running) return;
  clock.setPaused(true, performance.now());
  render();
  if (!(await askConfirm("Is the game complete?", "", "Yes", { cancel: "No", danger: false }))) return;
  clock?.end(performance.now());
  render();
});

$("clock-exit").addEventListener("click", async () => {
  if (clock?.started && !clock.finished && !(await askConfirm("Leave the clock?", "The current times will be lost.", "Leave"))) return;
  closeClock();
});
