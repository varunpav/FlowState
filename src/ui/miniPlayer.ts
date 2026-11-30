import { formatCountdown } from "../core/format";
import { REMINDER_LABELS, type ReminderKind } from "../core/reminders";
import type { TimerRowModel } from "../core/timerRow";

export interface MiniPlayerElements {
  rootEl: HTMLElement;
  /** The button beside full screen that opens the mini player. */
  openBtn: HTMLButtonElement;
  expandBtn: HTMLButtonElement;
  labelEl: HTMLElement;
  countdownEl: HTMLElement;
  playBtn: HTMLButtonElement;
  /** The media buttons' row; each press there gets tap feedback. */
  mediaEl: HTMLElement;
}

export interface MiniPlayerOptions {
  /** Shrinks the window to the corner card, or restores it. */
  setMiniPlayer: (enabled: boolean) => Promise<void>;
  /** Runs before shrinking — leaves full screen. */
  beforeEnable: () => Promise<void>;
  /** The home box in view; the mini player shows that timer. */
  getSelectedKind: () => ReminderKind;
  /** Start, Pause or Resume — whichever fits the timer's current state. */
  onPlayPause: (kind: ReminderKind) => void;
  onChange: (enabled: boolean) => void;
  /** Runs once the full window is back, with the timer the card was showing. */
  onRestored: (kind: ReminderKind) => void;
  onError: (context: string, error: unknown) => void;
}

export interface MiniPlayer {
  isOn(): boolean;
  set(enabled: boolean): Promise<void>;
  /** `globalPause` is the tray's "Pause all" or a restart, which holds every counting timer. */
  render(model: TimerRowModel, globalPause: boolean): void;
}

interface MiniTimer {
  label: string;
  state: "off" | "idle" | "running";
  paused: boolean;
  remainingMs: number | null;
}

function miniTimer(model: TimerRowModel, kind: ReminderKind): MiniTimer {
  if (kind === "hydration") {
    const { state, remainingMs, paused } = model.hero;
    return { label: REMINDER_LABELS.hydration, state, paused: paused === true, remainingMs };
  }
  const entry = model.secondary.find((candidate) => candidate.kind === kind);
  if (!entry) return { label: REMINDER_LABELS[kind], state: "off", paused: false, remainingMs: null };
  return {
    label: entry.label,
    state: entry.running ? "running" : "idle",
    paused: entry.paused === true,
    remainingMs: entry.running ? entry.displayMs : null,
  };
}

export function initMiniPlayer(el: MiniPlayerElements, options: MiniPlayerOptions): MiniPlayer {
  let on = false;
  let busy = false;
  let kind: ReminderKind = "hydration";
  let latest: { model: TimerRowModel; globalPause: boolean } | null = null;

  function paintTimer() {
    if (!latest) return;
    const timer = miniTimer(latest.model, kind);
    const held = timer.state === "running" && (timer.paused || latest.globalPause);
    const status = timer.state === "off" ? " off" : held ? " · Paused" : "";
    el.labelEl.textContent = `${timer.label}${status}`;
    el.countdownEl.textContent = timer.remainingMs === null ? "00:00" : formatCountdown(timer.remainingMs);
    el.playBtn.textContent = timer.state !== "running" ? "Start" : held ? "Resume" : "Pause";
    el.playBtn.disabled = timer.state === "off";
  }

  function paintMode() {
    document.body.classList.toggle("app-mini", on);
    el.rootEl.hidden = !on;
  }

  async function set(enabled: boolean) {
    if (busy || enabled === on) return;
    busy = true;
    try {
      if (enabled) {
        kind = options.getSelectedKind();
        await options.beforeEnable();
      }
      on = enabled;
      paintTimer();
      paintMode();
      options.onChange(on);
      try {
        await options.setMiniPlayer(enabled);
        if (!enabled) options.onRestored(kind);
      } catch (error) {
        // Keep the page and the window in agreement.
        on = !enabled;
        paintMode();
        options.onChange(on);
        options.onError(enabled ? "Opening mini player" : "Closing mini player", error);
      }
    } finally {
      busy = false;
    }
  }

  el.openBtn.addEventListener("click", () => void set(true));
  el.expandBtn.addEventListener("click", () => void set(false));
  el.playBtn.addEventListener("click", () => options.onPlayPause(kind));

  // A desktop has nothing to vibrate, so the "haptic" is visual: the pressed
  // button springs and rings. A class, since :active is gone too fast to see
  // on a quick click. Disabled buttons send no click, so they stay still.
  el.mediaEl.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    if (!button) return;
    button.classList.remove("media-tap");
    void button.offsetWidth; // restarts the animation on a rapid second press
    button.classList.add("media-tap");
  });
  el.mediaEl.addEventListener("animationend", (event) => (event.target as Element).classList.remove("media-tap"));

  paintMode();
  return {
    isOn: () => on,
    set,
    render(model: TimerRowModel, globalPause: boolean) {
      latest = { model, globalPause };
      paintTimer();
    },
  };
}
