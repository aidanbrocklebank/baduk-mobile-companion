/**
 * Go clock timing: main time, then byo-yomi (a fixed allowance per move once main time is
 * used up, refilled after every move). There can be several byo-yomi periods: running out of
 * one starts the next, and running out of the last means the player is out of time. The game
 * ends then, or when the players agree it's over. DOM-free; times come from the caller's `now`
 * (ms).
 */

export type Player = 0 | 1;
export type Phase = "main" | "byo" | "flagged";

export interface PlayerView {
  phase: Phase;
  /** Time left in the current phase, ms (0 once flagged). */
  ms: number;
  /** Byo-yomi periods left after the current one (in main time, all of them but one). */
  periods: number;
  /** Total thinking time used over the game so far, ms. */
  used: number;
}

export class GoClock {
  private main: [number, number];
  private byo: [number, number];
  private periods: [number, number];
  private flagged: [boolean, boolean] = [false, false];
  private used: [number, number] = [0, 0];
  /** The players agreed the game is over (see `end`). */
  ended = false;
  /**
   * Byo-yomi periods started over the game, both players: main time running out, then each
   * new period. Watched by the UI to announce them. A move refilling the current period
   * isn't a new one, nor is the first period of a game with no main time.
   */
  periodStarts = 0;
  /** Whose clock is running (or would run, while paused); null before the first tap. */
  active: Player | null = null;
  paused = false;
  private last = 0;

  /** `byoPeriods` is the number of byo-yomi periods; 0 counts as 1. */
  constructor(readonly mainMs: number, readonly byoMs: number, readonly byoPeriods = 0) {
    this.main = [mainMs, mainMs];
    this.byo = [byoMs, byoMs];
    const later = Math.max(1, byoPeriods) - 1;
    this.periods = [later, later];
  }

  get started(): boolean {
    return this.active !== null;
  }

  /** Over: someone ran out of time, or the game was ended. */
  get finished(): boolean {
    return this.ended || this.flagged[0] || this.flagged[1];
  }

  get running(): boolean {
    return this.started && !this.paused && !this.finished;
  }

  /** Charges the running player for the time since the last update. */
  tick(now: number) {
    if (!this.running) return;
    const p = this.active!;
    let dt = now - this.last;
    this.last = now;
    this.used[p] += dt;
    const fromMain = Math.min(dt, this.main[p]);
    this.main[p] -= fromMain;
    dt -= fromMain;
    if (fromMain > 0 && this.main[p] <= 0 && this.byoMs > 0) this.periodStarts++;
    if (dt <= 0) return;
    this.byo[p] -= dt;
    // A frame can only overrun by milliseconds, but a long pause in the page (the phone
    // asleep) can use up several periods at once.
    while (this.byo[p] <= 0 && this.periods[p] > 0 && this.byoMs > 0) {
      this.periods[p]--;
      this.byo[p] += this.byoMs;
      this.periodStarts++;
    }
    if (this.byo[p] <= 0) {
      this.used[p] += this.byo[p]; // the overrun past zero wasn't time they had
      this.byo[p] = 0;
      this.flagged[p] = true;
    }
  }

  /**
   * A player tapped their side. Before the start, either tap starts the other player's clock
   * (like a chess clock: the player who moves second starts it). After that only the player
   * whose clock is running can end their turn.
   */
  press(p: Player, now: number): boolean {
    if (this.finished || this.paused) return false;
    const other = (1 - p) as Player;
    if (!this.started) {
      this.active = other;
      this.last = now;
      return true;
    }
    if (this.active !== p) return false;
    this.tick(now);
    if (this.finished) return false;
    if (this.main[p] <= 0) this.byo[p] = this.byoMs; // the byo-yomi period refills each move
    this.active = other;
    return true;
  }

  setPaused(paused: boolean, now: number) {
    if (!this.started || this.finished || paused === this.paused) return;
    if (paused) this.tick(now);
    else this.last = now;
    this.paused = paused;
  }

  /** The game is complete: stop both clocks for good. */
  end(now: number) {
    if (!this.started || this.finished) return;
    this.tick(now);
    this.ended = true;
    this.paused = false;
  }

  view(p: Player): PlayerView {
    const periods = this.periods[p], used = this.used[p];
    if (this.flagged[p]) return { phase: "flagged", ms: 0, periods, used };
    if (this.main[p] > 0) return { phase: "main", ms: this.main[p], periods, used };
    return { phase: "byo", ms: this.byo[p], periods, used };
  }
}

/** Total time as "12m 05s" (minutes keep counting past an hour), rounded down. */
export function formatTotal(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
}

/** m:ss, or h:mm:ss from an hour up. Rounds up, so 0:00 only shows once time has run out. */
export function formatClock(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
