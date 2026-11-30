// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TimerRowModel } from "../core/timerRow";
import { initHomeView, type HomeViewElements, type HomeViewOptions } from "./homeView";

function buildElements(): HomeViewElements {
  // A real track holding the four boxes and their dots — mirrors index.html.
  const heroEl = document.createElement("div");
  const pomodoroHeroEl = document.createElement("div");
  const eyeHeroEl = document.createElement("div");
  const standHeroEl = document.createElement("div");
  const heroTrackEl = document.createElement("div");
  heroTrackEl.append(heroEl, pomodoroHeroEl, eyeHeroEl, standHeroEl);
  const heroDotsEl = document.createElement("div");
  for (let i = 0; i < 4; i++) {
    const dot = document.createElement("button");
    dot.className = "hero-dot";
    heroDotsEl.append(dot);
  }
  const panelEl = document.createElement("div");
  for (let i = 0; i < 4; i++) {
    const pane = document.createElement("section");
    pane.className = "home-pane";
    pane.dataset["pane"] = String(i);
    panelEl.append(pane);
  }
  return {
    panelEl,
    containerEl: document.createElement("main"),
    heroEl,
    heroLabelEl: document.createElement("p"),
    heroCountdownEl: document.createElement("p"),
    pomodoroHeroEl,
    pomodoroHeroLabelEl: document.createElement("p"),
    pomodoroHeroCountdownEl: document.createElement("p"),
    eyeHeroEl,
    eyeHeroLabelEl: document.createElement("p"),
    eyeHeroCountdownEl: document.createElement("p"),
    standHeroEl,
    standHeroLabelEl: document.createElement("p"),
    standHeroCountdownEl: document.createElement("p"),
    heroTrackEl,
    heroDotsEl,
    heroPrevBtn: document.createElement("button"),
    heroNextBtn: document.createElement("button"),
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
    reminderToggleBtn: toggleButton(),
    pomodoroSessionEl: document.createElement("p"),
    skipBtn: document.createElement("button"),
  };
}

function toggleButton(): HTMLButtonElement {
  const btn = document.createElement("button");
  const text = document.createElement("span");
  text.className = "reminder-toggle-text";
  btn.append(text);
  return btn;
}

function fixture() {
  const el = buildElements();
  const options: HomeViewOptions = {
    bottleOz: 24,
    onWaterLogged: vi.fn(),
    onIntervalChanged: vi.fn(),
    onStart: vi.fn(),
    onReset: vi.fn(),
    onPauseToggle: vi.fn(),
    onToggleEnabled: vi.fn(),
    onSkip: vi.fn(),
  };
  const view = initHomeView(el, options);
  return { el, options, view };
}

function model(overrides: Partial<TimerRowModel> = {}): TimerRowModel {
  return { hero: { state: "idle", remainingMs: null }, secondary: [], ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("renderTimers — hero states", () => {
  it("shows 00:00 and 'Hydration' when hydration is enabled but idle", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "idle", remainingMs: null } }));
    expect(el.heroLabelEl.textContent).toBe("Hydration");
    expect(el.heroCountdownEl.textContent).toBe("00:00");
    expect(el.heroEl.classList.contains("hero-off")).toBe(false);
  });

  it("shows 00:00 and 'Hydration off' when hydration is disabled, and applies hero-off", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "off", remainingMs: null } }));
    expect(el.heroLabelEl.textContent).toBe("Hydration off");
    expect(el.heroCountdownEl.textContent).toBe("00:00");
    expect(el.heroEl.classList.contains("hero-off")).toBe(true);
  });

  it("shows the countdown and 'Hydration' when running", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }));
    expect(el.heroLabelEl.textContent).toBe("Hydration");
    expect(el.heroCountdownEl.textContent).toBe("1:30");
  });

  it("keeps the countdown visible but swaps the label to 'Paused' while manually paused", () => {
    const { el, view } = fixture();
    view.setPause("manual");
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }));
    expect(el.heroLabelEl.textContent).toBe("Paused");
    expect(el.heroCountdownEl.textContent).toBe("1:30");
  });

  it("reads 'System restart - Paused' for a system pause (sleep or restart)", () => {
    const { el, view } = fixture();
    view.setPause("system");
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }));
    expect(el.heroLabelEl.textContent).toBe("System restart - Paused");
    expect(el.heroCountdownEl.textContent).toBe("1:30");
  });

  it("clicking Pause toggles the button label and the paused CSS class", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }));
    view.setPause(null);
    expect(el.pauseBtn.textContent).toBe("Pause");
    expect(el.pauseBtn.classList.contains("pause-btn-active")).toBe(false);
    view.setPause("manual");
    expect(el.pauseBtn.textContent).toBe("Resume");
    expect(el.pauseBtn.classList.contains("pause-btn-active")).toBe(true);
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }));
    expect(el.heroEl.classList.contains("hero-paused")).toBe(true);
  });
});

describe("renderTimers — eye break and stand up boxes", () => {
  it("shows 00:00 and dims an idle box, and counts down a running one", () => {
    const { el, view } = fixture();
    view.renderTimers(
      model({
        secondary: [
          { kind: "eyeBreak", label: "Eye break", displayMs: 42_000, running: true },
          { kind: "standUp", label: "Stand up", displayMs: 60 * 60_000, running: false },
        ],
      }),
    );
    expect(el.eyeHeroLabelEl.textContent).toBe("Eye break");
    expect(el.eyeHeroCountdownEl.textContent).toBe("0:42");
    expect(el.eyeHeroEl.classList.contains("hero-off")).toBe(false);
    expect(el.standHeroLabelEl.textContent).toBe("Stand up");
    expect(el.standHeroCountdownEl.textContent).toBe("00:00");
    expect(el.standHeroEl.classList.contains("hero-off")).toBe(true);
  });

  it("keeps a disabled reminder's box, reading off at 00:00", () => {
    const { el, view } = fixture();
    view.renderTimers(model());
    expect(el.eyeHeroEl.hidden).toBe(false);
    expect(el.eyeHeroLabelEl.textContent).toBe("Eye break off");
    expect(el.eyeHeroCountdownEl.textContent).toBe("00:00");
    expect(el.standHeroLabelEl.textContent).toBe("Stand up off");
    expect(el.pomodoroHeroLabelEl.textContent).toBe("Pomodoro off");
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("00:00");
  });
});

describe("per-box buttons", () => {
  const eyeIdle = { kind: "eyeBreak", label: "Eye break", displayMs: 1_200_000, running: false } as const;
  const eyeRunning = { kind: "eyeBreak", label: "Eye break", displayMs: 42_000, running: true } as const;
  const showEye = (el: HomeViewElements) => (el.heroDotsEl.children[2] as HTMLButtonElement).click();
  const toggleText = (el: HomeViewElements) => el.reminderToggleBtn.querySelector(".reminder-toggle-text")?.textContent;

  it("off: a greyed-out Start and the button reading Inactive", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "off", remainingMs: null } }));
    expect(el.startTimerBtn.textContent).toBe("Start");
    expect(el.startTimerBtn.disabled).toBe(true);
    expect(el.pauseBtn.hidden).toBe(true);
    expect(el.reminderToggleBtn.hidden).toBe(false);
    expect(toggleText(el)).toBe("Inactive");
  });

  it("on but not started: Start and the button reading Active", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "idle", remainingMs: null } }));
    expect(el.startTimerBtn.textContent).toBe("Start");
    expect(el.startTimerBtn.disabled).toBe(false);
    expect(toggleText(el)).toBe("Active");
    expect(el.reminderToggleBtn.getAttribute("aria-pressed")).toBe("true");
  });

  it("counting: Reset and Pause, with the switch hidden", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 } }));
    expect(el.startTimerBtn.textContent).toBe("Reset");
    expect(el.pauseBtn.hidden).toBe(false);
    expect(el.pauseBtn.textContent).toBe("Pause");
    expect(el.reminderToggleBtn.hidden).toBe(true);
  });

  it("follows the box in view, not whatever else is running", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 }, secondary: [eyeIdle] }));
    showEye(el);
    expect(el.startTimerBtn.textContent).toBe("Start");
    expect(el.reminderToggleBtn.hidden).toBe(false);
  });

  it("acts on the selected box's reminder only", () => {
    const { el, view, options } = fixture();
    view.renderTimers(model({ hero: { state: "running", remainingMs: 90_000 }, secondary: [eyeIdle] }));
    el.startTimerBtn.click();
    expect(options.onReset).toHaveBeenCalledWith("hydration");
    el.pauseBtn.click();
    expect(options.onPauseToggle).toHaveBeenCalledWith("hydration", false);
    showEye(el);
    el.startTimerBtn.click();
    expect(options.onStart).toHaveBeenCalledWith("eyeBreak", expect.any(Number));
    el.reminderToggleBtn.click();
    expect(options.onToggleEnabled).toHaveBeenCalledWith("eyeBreak");
  });

  it("a box's own pause marks only that box", () => {
    const { el, view } = fixture();
    view.renderTimers(
      model({
        hero: { state: "running", remainingMs: 90_000 },
        secondary: [{ ...eyeRunning, paused: true }],
      }),
    );
    expect(el.eyeHeroLabelEl.textContent).toBe("Paused");
    expect(el.eyeHeroEl.classList.contains("hero-paused")).toBe(true);
    expect(el.heroEl.classList.contains("hero-paused")).toBe(false);
    expect(el.pauseBtn.textContent).toBe("Pause");
    showEye(el);
    expect(el.pauseBtn.textContent).toBe("Resume");
  });
});

describe("renderTimers — running layout", () => {
  const running = model({ hero: { state: "running", remainingMs: 90_000 } });
  const idle = model({ hero: { state: "idle", remainingMs: null } });

  it("marks the view as running so the CSS can strip it back to the countdown, and unmarks it when it stops", () => {
    const { el, view } = fixture();

    view.renderTimers(idle);
    expect(el.containerEl.classList.contains("home-running")).toBe(false);

    view.renderTimers(running);
    expect(el.containerEl.classList.contains("home-running")).toBe(true);

    view.renderTimers(idle);
    expect(el.containerEl.classList.contains("home-running")).toBe(false);
  });

});

describe("initHomeView — Pomodoro hero box", () => {
  const pomodoroEntry = { kind: "pomodoro", label: "Pomodoro · Focus", displayMs: 24 * 60_000 + 13_000, running: true } as const;

  it("shows a big Pomodoro box with its label and countdown when Pomodoro is enabled", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ secondary: [pomodoroEntry] }));

    expect(el.pomodoroHeroEl.hidden).toBe(false);
    expect(el.pomodoroHeroLabelEl.textContent).toBe("Pomodoro · Focus");
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("24:13");
  });

  it("tints the box yellow during a break and not during focus", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ secondary: [{ ...pomodoroEntry, phase: "break" }] }));
    expect(el.pomodoroHeroEl.classList.contains("hero-pomodoro-break")).toBe(true);
    view.renderTimers(model({ secondary: [{ ...pomodoroEntry, phase: "focus" }] }));
    expect(el.pomodoroHeroEl.classList.contains("hero-pomodoro-break")).toBe(false);
  });

  it("dims an idle (not started) Pomodoro box", () => {
    const { el, view } = fixture();
    view.renderTimers(model({ secondary: [{ ...pomodoroEntry, running: false }] }));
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
    view.renderTimers(pomodoro(60_000));
    view.renderTimers(pomodoro(55_000));
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("1:00");

    (el.heroDotsEl.children[1] as HTMLButtonElement).click();
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("0:55");
    view.renderTimers(pomodoro(54_000));
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("0:54");
  });

  it("still repaints the faded box when its state changes, e.g. a reset", () => {
    const { el, view } = fixture();
    view.renderTimers(pomodoro(60_000));
    view.renderTimers(pomodoro(25 * 60_000, false));
    expect(el.pomodoroHeroCountdownEl.textContent).toBe("00:00");
  });
});

describe("initHomeView — right panel follows the box in view", () => {
  const visiblePanes = (el: HomeViewElements) =>
    Array.from(el.panelEl.querySelectorAll<HTMLElement>(".home-pane"))
      .filter((p) => !p.hidden)
      .map((p) => p.dataset["pane"]);

  it("opens on the hydration pane and tint", () => {
    const { el } = fixture();
    expect(visiblePanes(el)).toEqual(["0"]);
    expect(el.containerEl.dataset["accent"]).toBe("hydration");
  });

  it("swaps the pane and tint when another box comes forward", () => {
    const { el } = fixture();
    const dots = el.heroDotsEl.children;
    (dots[1] as HTMLButtonElement).click();
    expect(visiblePanes(el)).toEqual(["1"]);
    expect(el.containerEl.dataset["accent"]).toBe("pomodoro");
    (dots[2] as HTMLButtonElement).click();
    expect(el.containerEl.dataset["accent"]).toBe("eye");
    el.heroNextBtn.click();
    expect(visiblePanes(el)).toEqual(["3"]);
    expect(el.containerEl.dataset["accent"]).toBe("stand");
  });
});

describe("homeView — Pomodoro session and Skip", () => {
  const pomodoro = (running: boolean, cycles: number, elapsedMs: number): TimerRowModel =>
    model({
      secondary: [
        {
          kind: "pomodoro",
          label: "Pomodoro · Focus",
          displayMs: 60_000,
          running,
          phase: "focus",
          session: { cycles, elapsedMs },
        },
      ],
    });

  it("shows the cycle count as soon as it counts, without the session time, and hides once reset", () => {
    const { el, view } = fixture();
    view.renderTimers(pomodoro(true, 0, 0));
    expect(el.pomodoroSessionEl.hidden).toBe(false);
    expect(el.pomodoroSessionEl.textContent).toBe("0 cycles");
    view.renderTimers(pomodoro(true, 1, 3_725_000));
    expect(el.pomodoroSessionEl.hidden).toBe(false);
    expect(el.pomodoroSessionEl.textContent).toBe("1 cycle");
    view.renderTimers(pomodoro(true, 2, 5_000));
    expect(el.pomodoroSessionEl.textContent).toBe("2 cycles");
    view.renderTimers(pomodoro(false, 0, 0));
    expect(el.pomodoroSessionEl.hidden).toBe(true);
  });

  it("keeps Skip on the Pomodoro box, usable only while it counts", () => {
    const { el, view, options } = fixture();
    view.renderTimers(pomodoro(true, 0, 0));
    expect(el.skipBtn.hidden).toBe(true);
    view.showBox("pomodoro");
    view.renderTimers(pomodoro(true, 0, 0));
    expect(view.selectedKind()).toBe("pomodoro");
    expect(el.skipBtn.hidden).toBe(false);
    expect(el.skipBtn.disabled).toBe(false);
    el.skipBtn.click();
    expect(options.onSkip).toHaveBeenCalledWith("pomodoro");
    view.renderTimers(pomodoro(false, 0, 0));
    expect(el.skipBtn.hidden).toBe(false);
    expect(el.skipBtn.disabled).toBe(true);
    view.showBox("hydration");
    expect(el.skipBtn.hidden).toBe(true);
  });
});
