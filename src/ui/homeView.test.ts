// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatClockTime } from "../core/format";
import type { TimerRowModel } from "../core/timerRow";
import { initHomeView, type HomeViewElements, type HomeViewOptions } from "./homeView";

function buildElements(): HomeViewElements {
  // A real track holding both boxes and two dots, so the carousel has
  // something to show/hide — mirrors index.html's structure.
  const heroEl = document.createElement("div");
  const pomodoroHeroEl = Object.assign(document.createElement("div"), { hidden: true });
  const heroTrackEl = document.createElement("div");
  heroTrackEl.append(heroEl, pomodoroHeroEl);
  const heroDotsEl = document.createElement("div");
  for (let i = 0; i < 2; i++) {
    const dot = document.createElement("button");
    dot.className = "hero-dot";
    heroDotsEl.append(dot);
  }
  return {
    containerEl: document.createElement("main"),
    heroEl,
    heroLabelEl: document.createElement("p"),
    heroCountdownEl: document.createElement("p"),
    pomodoroHeroEl,
    pomodoroHeroLabelEl: document.createElement("p"),
    pomodoroHeroCountdownEl: document.createElement("p"),
    heroCarouselEl: document.createElement("div"),
    heroTrackEl,
    heroDotsEl,
    chipsEl: document.createElement("div"),
    ringContainerEl: document.createElement("div"),
    barsContainerEl: document.createElement("div"),
    streakEl: document.createElement("p"),
    monthStatsEl: document.createElement("p"),
    yearStatsEl: document.createElement("p"),
    waterEntryContainerEl: document.createElement("div"),
    intervalSliderEl: document.createElement("input"),
    intervalSliderValueEl: document.createElement("span"),
    startTimerBtn: document.createElement("button"),
    pauseBtn: document.createElement("button"),
    menuEl: document.createElement("details"),
  };
}

function fixture() {
  const el = buildElements();
  const options: HomeViewOptions = {
    bottleOz: 24,
    onWaterLogged: vi.fn(),
    onIntervalChanged: vi.fn(),
    onStartTimer: vi.fn(),
    onPauseToggle: vi.fn(),
  };
  const view = initHomeView(el, options);
  return { el, options, view };
}

const NOW_MS = Date.UTC(2026, 0, 15, 19, 42);

function model(overrides: Partial<TimerRowModel> = {}): TimerRowModel {
  return { hero: { state: "idle", remainingMs: null }, secondary: [], ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("renderTimers — hero states", () => {
  it("shows a clock and 'Not started' when hydration is enabled but idle", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "idle", remainingMs: null } }), NOW_MS);
    expect(el.heroLabelEl.textContent).toBe("Not started");
    // homeView.ts calls formatClockTime(nowMs) with no explicit timeZone,
    // so it renders in the host's local zone — compute the same way here
    // rather than hardcoding a zone-specific string.
    expect(el.heroCountdownEl.textContent).toBe(formatClockTime(NOW_MS));
    expect(el.heroEl.classList.contains("hero-off")).toBe(false);
  });

  it("shows a clock and 'Hydration off' when hydration is disabled, and applies hero-off", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "off", remainingMs: null } }), NOW_MS);
    expect(el.heroLabelEl.textContent).toBe("Hydration off");
    // homeView.ts calls formatClockTime(nowMs) with no explicit timeZone,
    // so it renders in the host's local zone — compute the same way here
    // rather than hardcoding a zone-specific string.
    expect(el.heroCountdownEl.textContent).toBe(formatClockTime(NOW_MS));
    expect(el.heroEl.classList.contains("hero-off")).toBe(true);
  });

  it("shows the countdown and 'Hydration' when running", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }), NOW_MS);
    expect(el.heroLabelEl.textContent).toBe("Hydration");
    expect(el.heroCountdownEl.textContent).toBe("1:30");
  });

  it("keeps the countdown visible but swaps the label to 'Paused' while manually paused", () => {
    const { el, view } = fixture();
    view.setPause("manual");
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }), NOW_MS);
    expect(el.heroLabelEl.textContent).toBe("Paused");
    expect(el.heroCountdownEl.textContent).toBe("1:30");
  });

  it("reads 'System restart - Paused' for a system pause (sleep or restart)", () => {
    const { el, view } = fixture();
    view.setPause("system");
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }), NOW_MS);
    expect(el.heroLabelEl.textContent).toBe("System restart - Paused");
    expect(el.heroCountdownEl.textContent).toBe("1:30");
  });

  it("clicking Pause toggles the button label and the paused CSS class", () => {
    const { el, view } = fixture();
    view.setPause(null);
    expect(el.pauseBtn.textContent).toBe("Pause");
    expect(el.pauseBtn.classList.contains("pause-btn-active")).toBe(false);
    view.setPause("manual");
    expect(el.pauseBtn.textContent).toBe("Resume");
    expect(el.pauseBtn.classList.contains("pause-btn-active")).toBe(true);
    expect(el.heroEl.classList.contains("hero-paused")).toBe(true);
  });
});

describe("renderTimers — secondary row", () => {
  it("renders an idle preview dimmed and a running entry normal", () => {
    const { el, view } = fixture();
    view.renderTimers(
      model({
        secondary: [
          { kind: "standUp", label: "Stand up", displayMs: 60 * 60_000, running: false },
          { kind: "eyeBreak", label: "Eye break", displayMs: 42_000, running: true },
        ],
      }),
      NOW_MS,
    );
    const chips = el.chipsEl.querySelectorAll("span");
    expect(chips).toHaveLength(2);
    expect(chips[0]?.textContent).toBe("Stand up 1:00:00");
    expect(chips[0]?.className).toContain("reminder-chip-idle");
    expect(chips[1]?.textContent).toBe("Eye break 0:42");
    expect(chips[1]?.className).not.toContain("reminder-chip-idle");
  });
});

describe("renderTimers — Start/Reset button", () => {
  it("reads 'Start timer' and is disabled when nothing is enabled", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "off", remainingMs: null }, secondary: [] }), NOW_MS);
    expect(el.startTimerBtn.textContent).toBe("Start timer");
    expect(el.startTimerBtn.disabled).toBe(true);
  });

  it("reads 'Start timer' and is enabled when idle but something is enabled", () => {
    const { el, view } = fixture();
    view.renderTimers(
      model({
        hero: { state: "off", remainingMs: null },
        secondary: [{ kind: "eyeBreak", label: "Eye break", displayMs: 1_200_000, running: false }],
      }),
      NOW_MS,
    );
    expect(el.startTimerBtn.textContent).toBe("Start timer");
    expect(el.startTimerBtn.disabled).toBe(false);
  });

  it("reads 'Reset timer' when hydration itself is running", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "running", remainingMs: 1_000 } }), NOW_MS);
    expect(el.startTimerBtn.textContent).toBe("Reset timer");
    expect(el.startTimerBtn.disabled).toBe(false);
  });

  it("reads 'Reset timer' when hydration is off but a secondary reminder is running", () => {
    const { el, view } = fixture();
    view.renderTimers(
      model({
        hero: { state: "off", remainingMs: null },
        secondary: [{ kind: "pomodoro", label: "Pomodoro · Focus", displayMs: 1_000, running: true }],
      }),
      NOW_MS,
    );
    expect(el.startTimerBtn.textContent).toBe("Reset timer");
  });
});

describe("renderTimers — Pause button visibility", () => {
  it("hides Pause when nothing is armed", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "idle", remainingMs: null }, secondary: [] }), NOW_MS);
    expect(el.pauseBtn.hidden).toBe(true);
  });

  it("shows Pause once hydration is armed", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }), NOW_MS);
    expect(el.pauseBtn.hidden).toBe(false);
  });

  it("shows Pause when only a secondary reminder is armed, even with hydration off", () => {
    const { el, view } = fixture();
    view.renderTimers(
      model({
        hero: { state: "off", remainingMs: null },
        secondary: [{ kind: "eyeBreak", label: "Eye break", displayMs: 1_000, running: true }],
      }),
      NOW_MS,
    );
    expect(el.pauseBtn.hidden).toBe(false);
  });
});

describe("renderTimers — Timer & Stats menu", () => {
  const running = model({ hero: { state: "running", remainingMs: 90_000 } });
  const idle = model({ hero: { state: "idle", remainingMs: null } });

  it("opens on the first render when nothing is running", () => {
    const { el, view } = fixture();
    view.renderTimers(idle, NOW_MS);
    expect(el.menuEl.open).toBe(true);
  });

  it("comes up already collapsed when the very first render is a running timer (e.g. a restored budget after restart)", () => {
    const { el, view } = fixture();
    view.renderTimers(running, NOW_MS);
    expect(el.menuEl.open).toBe(false);
  });

  it("collapses when a timer starts and reopens once it stops", () => {
    const { el, view } = fixture();

    view.renderTimers(idle, NOW_MS);
    expect(el.menuEl.open).toBe(true);

    view.renderTimers(running, NOW_MS); // Start
    expect(el.menuEl.open).toBe(false);

    view.renderTimers(idle, NOW_MS); // Reset
    expect(el.menuEl.open).toBe(true);
  });

  it("leaves a manually-opened menu alone while the timer keeps running", () => {
    // renderTimers runs ~1/sec off the tick — re-asserting `open` on every
    // render would slam the menu shut a second after the user opened it.
    const { el, view } = fixture();
    view.renderTimers(running, NOW_MS);
    expect(el.menuEl.open).toBe(false);

    el.menuEl.open = true; // user clicks the summary mid-run
    for (let i = 0; i < 5; i++) view.renderTimers(running, NOW_MS);

    expect(el.menuEl.open).toBe(true);
  });

  it("marks the view as running so the CSS can strip it back to the countdown, and unmarks it when it stops", () => {
    const { el, view } = fixture();

    view.renderTimers(idle, NOW_MS);
    expect(el.containerEl.classList.contains("home-running")).toBe(false);

    view.renderTimers(running, NOW_MS);
    expect(el.containerEl.classList.contains("home-running")).toBe(true);

    view.renderTimers(idle, NOW_MS);
    expect(el.containerEl.classList.contains("home-running")).toBe(false);
  });

  it("does not reopen on an idle->off transition, since neither is running", () => {
    const { el, view } = fixture();
    view.renderTimers(idle, NOW_MS);
    el.menuEl.open = false; // user collapsed it themselves while idle

    view.renderTimers(model({ hero: { state: "off", remainingMs: null } }), NOW_MS);

    expect(el.menuEl.open).toBe(false);
  });
});

describe("initHomeView — Pomodoro hero box", () => {
  const pomodoroEntry = { kind: "pomodoro", label: "Pomodoro · Focus", displayMs: 24 * 60_000 + 13_000, running: true } as const;
  const eyeEntry = { kind: "eyeBreak", label: "Eye break", displayMs: 20 * 60_000, running: true } as const;

  it("shows a big Pomodoro box with its label and countdown when Pomodoro is enabled", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ secondary: [pomodoroEntry] }), NOW_MS);

    expect(el.pomodoroHeroEl.hidden).toBe(false);
    expect(el.pomodoroHeroLabelEl.textContent).toBe("Pomodoro · Focus");
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("24:13");
    expect(el.heroDotsEl.hidden).toBe(false);
    expect(el.heroCarouselEl.classList.contains("hero-single")).toBe(false);
  });

  it("keeps Pomodoro out of the chip row but leaves other kinds there", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ secondary: [pomodoroEntry, eyeEntry] }), NOW_MS);

    expect(el.chipsEl.textContent).toContain("Eye break");
    expect(el.chipsEl.textContent).not.toContain("Pomodoro");
  });

  it("hides the box and returns to a single hero when Pomodoro isn't enabled", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ secondary: [pomodoroEntry] }), NOW_MS);
    view.renderTimers(model({ secondary: [] }), NOW_MS);

    expect(el.pomodoroHeroEl.hidden).toBe(true);
    expect(el.heroDotsEl.hidden).toBe(true);
    expect(el.heroCarouselEl.classList.contains("hero-single")).toBe(true);
  });

  it("tints the box yellow during a break and not during focus", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ secondary: [{ ...pomodoroEntry, phase: "break" }] }), NOW_MS);
    expect(el.pomodoroHeroEl.classList.contains("hero-pomodoro-break")).toBe(true);
    view.renderTimers(model({ secondary: [{ ...pomodoroEntry, phase: "focus" }] }), NOW_MS);
    expect(el.pomodoroHeroEl.classList.contains("hero-pomodoro-break")).toBe(false);
  });

  it("dims an idle (not started) Pomodoro box", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ secondary: [{ ...pomodoroEntry, running: false }] }), NOW_MS);
    expect(el.pomodoroHeroEl.classList.contains("hero-off")).toBe(true);
  });
});

describe("initHomeView — off-screen countdown", () => {
  const pomodoro = (displayMs: number, running = true) =>
    model({
      hero: { state: "running", remainingMs: 100_000 },
      secondary: [{ kind: "pomodoro", label: "Pomodoro · Focus", displayMs, running, phase: "focus" }],
    });

  it("holds the faded box's number, then shows the true count when it comes forward", () => {
    const { el, view } = fixture();
    view.renderTimers(pomodoro(60_000), NOW_MS);
    view.renderTimers(pomodoro(55_000), NOW_MS);
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("1:00");

    (el.heroDotsEl.children[1] as HTMLButtonElement).click();
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("0:55");
    view.renderTimers(pomodoro(54_000), NOW_MS);
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("0:54");
  });

  it("still repaints the faded box when its state changes, e.g. a reset", () => {
    const { el, view } = fixture();
    view.renderTimers(pomodoro(60_000), NOW_MS);
    view.renderTimers(pomodoro(25 * 60_000, false), NOW_MS);
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("25:00");
  });
});
