import { boxControls, type BoxState } from "../core/boxControls";
import { REMINDER_LABELS, type ReminderKind } from "../core/reminders";
import { formatCountdown } from "../core/format";
import type { TimerRowModel } from "../core/timerRow";
import { entryOn, goalStreak, lastNDays, monthToDate, yearToDate, type DailyLog } from "../core/waterLog";
import type { PauseReason } from "../ipc";
import { initHeroCarousel } from "./heroCarousel";
import { mountWaterEntry, type WaterEntryHandle } from "./waterEntry";

const RING_RADIUS = 54;
const RING_STROKE = 10;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const SVG_NS = "http://www.w3.org/2000/svg";
/** What a box reads whenever its timer isn't armed. */
const INACTIVE_COUNTDOWN = "00:00";
/** Same order as the carousel boxes. */
const ACCENTS = ["hydration", "pomodoro", "eye", "stand"] as const;
/** The reminder behind each box, same order. */
const BOX_KINDS: readonly ReminderKind[] = ["hydration", "pomodoro", "eyeBreak", "standUp"];

/** Only meaningful while hydration is actually running — the idle/off hero states use their own fixed labels regardless of pauseReason. */
function hydrationHeroLabel(pauseReason: PauseReason | null): string {
  if (pauseReason === "system") return "System restart - Paused";
  if (pauseReason === "manual") return "Paused";
  return REMINDER_LABELS.hydration;
}

export interface HomeViewElements {
  /** The whole home view — carries the `home-running` class that strips the page back to just the countdown. */
  containerEl: HTMLElement;
  heroEl: HTMLElement;
  heroLabelEl: HTMLElement;
  heroCountdownEl: HTMLElement;
  /** The other reminders' boxes beside the hydration hero — see renderTimers. */
  pomodoroHeroEl: HTMLElement;
  pomodoroHeroLabelEl: HTMLElement;
  pomodoroHeroCountdownEl: HTMLElement;
  /** The line above the Pomodoro label: focus cycles finished this session. */
  pomodoroSessionEl: HTMLElement;
  eyeHeroEl: HTMLElement;
  eyeHeroLabelEl: HTMLElement;
  eyeHeroCountdownEl: HTMLElement;
  standHeroEl: HTMLElement;
  standHeroLabelEl: HTMLElement;
  standHeroCountdownEl: HTMLElement;
  heroTrackEl: HTMLElement;
  heroDotsEl: HTMLElement;
  heroPrevBtn: HTMLButtonElement;
  heroNextBtn: HTMLButtonElement;
  /** The right-hand panel; its `.home-pane[data-pane]` children follow the box in view. */
  panelEl: HTMLElement;
  ringContainerEl: HTMLElement;
  barsContainerEl: HTMLElement;
  streakEl: HTMLElement;
  monthStatsEl: HTMLElement;
  yearStatsEl: HTMLElement;
  waterEntryContainerEl: HTMLElement;
  intervalSliderEl: HTMLInputElement;
  intervalSliderValueEl: HTMLElement;
  startTimerBtn: HTMLButtonElement;
  pauseBtn: HTMLButtonElement;
  /** The selected box's On/Off switch, shown in Pause's place while it isn't counting. */
  reminderToggleBtn: HTMLButtonElement;
  /** Ends the current Pomodoro phase early. */
  skipBtn: HTMLButtonElement;
}

export interface HomeViewOptions {
  bottleOz: number;
  onWaterLogged: (oz: number, nowMs: number) => void;
  /** Slider is bound to `change`, not `input` — firing per-pixel would spam settings writes. Only ever updates the stored value; never arms anything on its own. */
  onIntervalChanged: (minutes: number) => void;
  /**
   * The buttons under the box all act on that box's reminder only.
   * Start arms it (hydration at the slider's `minutes`); Reset disarms it.
   */
  onStart: (kind: ReminderKind, minutes: number) => void;
  onReset: (kind: ReminderKind) => void;
  /** `paused` is what the box is now: true asks to resume it. */
  onPauseToggle: (kind: ReminderKind, paused: boolean) => void;
  /** The On/Off switch: turns the reminder itself on or off (doesn't start it). */
  onToggleEnabled: (kind: ReminderKind) => void;
  onSkip: (kind: ReminderKind) => void;
}

export interface HomeView {
  /**
   * Hero is always Hydration; `model.secondary` is pre-filtered to enabled
   * kinds, so a kind missing from it reads as switched off.
   */
  renderTimers(model: TimerRowModel): void;
  renderWater(log: DailyLog, todayKey: string, goalOz: number): void;
  setBottleOz(oz: number): void;
  setIntervalMinutes(minutes: number): void;
  /** What the slider currently reads, in minutes — lets callers avoid clobbering an in-progress edit. */
  getIntervalMinutes(): number;
  /** Brings that reminder's box forward in the carousel. */
  showBox(kind: ReminderKind): void;
  /** The reminder whose box is in view. */
  selectedKind(): ReminderKind;
  /** `null` = running. `"system"` gets its own hero wording (see renderTimers) — a sleep/restart pause reads differently from one the user asked for. */
  setPause(reason: PauseReason | null): void;
}

function buildRing(
  container: HTMLElement,
): { setProgress(fraction: number): void; setLabel(ozText: string, goalText: string): void } {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 120 120");
  svg.setAttribute("class", "ring-svg");

  const track = document.createElementNS(SVG_NS, "circle");
  track.setAttribute("cx", "60");
  track.setAttribute("cy", "60");
  track.setAttribute("r", String(RING_RADIUS));
  track.setAttribute("stroke-width", String(RING_STROKE));
  track.setAttribute("class", "ring-track");

  const progress = document.createElementNS(SVG_NS, "circle");
  progress.setAttribute("cx", "60");
  progress.setAttribute("cy", "60");
  progress.setAttribute("r", String(RING_RADIUS));
  progress.setAttribute("stroke-width", String(RING_STROKE));
  progress.setAttribute("stroke-linecap", "round");
  progress.setAttribute("class", "ring-progress");
  progress.setAttribute("stroke-dasharray", String(RING_CIRCUMFERENCE));
  progress.setAttribute("transform", "rotate(-90 60 60)");

  svg.append(track, progress);

  const label = document.createElement("div");
  label.className = "ring-label";

  const ozEl = document.createElement("span");
  ozEl.className = "ring-label-oz";
  const goalEl = document.createElement("span");
  goalEl.className = "ring-label-goal";
  label.append(ozEl, goalEl);

  container.replaceChildren(svg, label);

  return {
    setProgress(fraction: number) {
      const clamped = Math.min(1, Math.max(0, fraction));
      progress.setAttribute("stroke-dashoffset", String(RING_CIRCUMFERENCE * (1 - clamped)));
    },
    setLabel(ozText: string, goalText: string) {
      ozEl.textContent = ozText;
      goalEl.textContent = goalText;
    },
  };
}

// Two letters, not one — "T" alone doesn't say Tuesday or Thursday, "S"
// doesn't say Saturday or Sunday. Indexed by Date.getUTCDay() (0 = Sunday).
const DAY_LETTERS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

const DAYS_IN_BAR_ROW = 7;

function buildBars(container: HTMLElement): { render(log: DailyLog, todayKey: string, goalOz: number): void } {
  const barEls: { fill: HTMLElement; letter: HTMLElement }[] = [];

  const goalLine = document.createElement("div");
  goalLine.className = "bars-goal-line";

  const row = document.createElement("div");
  row.className = "bars-row";

  for (let i = 0; i < DAYS_IN_BAR_ROW; i++) {
    const col = document.createElement("div");
    col.className = "bars-col";

    const fill = document.createElement("div");
    fill.className = "bars-fill";

    const letter = document.createElement("div");
    letter.className = "bars-letter";

    col.append(fill, letter);
    row.append(col);
    barEls.push({ fill, letter });
  }

  const wrap = document.createElement("div");
  wrap.className = "bars-wrap";
  wrap.append(goalLine, row);
  container.replaceChildren(wrap);

  return {
    render(log: DailyLog, todayKey: string, goalOz: number) {
      const entries = lastNDays(log, todayKey, DAYS_IN_BAR_ROW);
      const maxOz = Math.max(goalOz, ...entries.map((d) => d.entry.oz));
      const goalFraction = maxOz > 0 ? goalOz / maxOz : 0;
      goalLine.style.bottom = `${goalFraction * 100}%`;

      entries.forEach((d, i) => {
        const bar = barEls[i];
        if (!bar) return;
        const fraction = maxOz > 0 ? d.entry.oz / maxOz : 0;
        bar.fill.style.height = `${Math.max(2, fraction * 100)}%`;
        bar.fill.classList.toggle("bars-fill-goal-hit", d.entry.oz >= goalOz);
        bar.fill.classList.toggle("bars-fill-today", d.dayKey === todayKey);
        const dayOfWeek = new Date(`${d.dayKey}T00:00:00Z`).getUTCDay();
        bar.letter.textContent = DAY_LETTERS[dayOfWeek] ?? "";
        bar.letter.classList.toggle("bars-letter-today", d.dayKey === todayKey);
      });
    },
  };
}

export function initHomeView(el: HomeViewElements, options: HomeViewOptions): HomeView {
  const ring = buildRing(el.ringContainerEl);
  const bars = buildBars(el.barsContainerEl);

  // A proper flame silhouette (Heroicons "fire", MIT-licensed) rather than
  // the old hand-drawn blob — an inner highlight cutout via the evenodd fill
  // rule instead of one flat solid shape, so it actually reads as fire at
  // the small size this renders at next to the streak count.
  const streakIcon = document.createElementNS(SVG_NS, "svg");
  streakIcon.setAttribute("viewBox", "0 0 24 24");
  streakIcon.setAttribute("fill", "currentColor");
  const streakPath = document.createElementNS(SVG_NS, "path");
  streakPath.setAttribute("fill-rule", "evenodd");
  streakPath.setAttribute("clip-rule", "evenodd");
  streakPath.setAttribute(
    "d",
    "M12.963 2.286a.75.75 0 0 0-1.071-.136 9.742 9.742 0 0 0-3.539 6.176 7.547 7.547 0 0 1-1.705-1.715.75.75 0 0 0-1.152-.082A9 9 0 1 0 15.68 4.534a7.46 7.46 0 0 1-2.717-2.248ZM15.75 14.25a3.75 3.75 0 1 1-7.313-1.172c.628.465 1.35.81 2.133 1a5.99 5.99 0 0 1 1.925-3.545 3.75 3.75 0 0 1 3.255 3.717Z",
  );
  streakIcon.append(streakPath);
  const streakTextEl = document.createElement("span");
  el.streakEl.replaceChildren(streakIcon, streakTextEl);

  const waterEntry: WaterEntryHandle = mountWaterEntry(el.waterEntryContainerEl, options.bottleOz, (oz) =>
    options.onWaterLogged(oz, Date.now()),
  );
  // A running countdown only ticks on screen for the box in view; the others
  // hold their last number. Only the display freezes — every render still
  // records the true value, which is painted the moment its box comes forward.
  // Same order as the boxes in the track and the dots under it.
  const countdownEls = [
    el.heroCountdownEl,
    el.pomodoroHeroCountdownEl,
    el.eyeHeroCountdownEl,
    el.standHeroCountdownEl,
  ];
  const secondaryBoxes: { kind: Exclude<ReminderKind, "hydration">; boxEl: HTMLElement; labelEl: HTMLElement }[] = [
    { kind: "pomodoro", boxEl: el.pomodoroHeroEl, labelEl: el.pomodoroHeroLabelEl },
    { kind: "eyeBreak", boxEl: el.eyeHeroEl, labelEl: el.eyeHeroLabelEl },
    { kind: "standUp", boxEl: el.standHeroEl, labelEl: el.standHeroLabelEl },
  ];
  const latestCountdown: string[] = [];
  const paintedStateKey: string[] = [];
  const carousel = initHeroCarousel(
    {
      trackEl: el.heroTrackEl,
      dotsEl: el.heroDotsEl,
      prevBtn: el.heroPrevBtn,
      nextBtn: el.heroNextBtn,
    },
    (index) => {
      showPane(index);
      paintControls();
      const text = latestCountdown[index];
      const target = countdownEls[index];
      if (target && text !== undefined) target.textContent = text;
    },
  );

  // The right panel and the page tint follow whichever box is in view:
  // hydration stats, the Pomodoro to-do list, then the eye break and stand up notes.
  const panes = Array.from(el.panelEl.querySelectorAll<HTMLElement>(".home-pane"));
  /** A Pomodoro break gets its own (maroon) colour, on the box and everywhere the accent goes. */
  let pomodoroOnBreak = false;
  let shownIndex = 0;
  function showPane(index: number) {
    shownIndex = index;
    for (const pane of panes) pane.hidden = Number(pane.dataset["pane"]) !== index;
    const base = ACCENTS[index] ?? ACCENTS[0];
    const accent = base === "pomodoro" && pomodoroOnBreak ? "pomodoro-break" : base;
    el.containerEl.dataset["accent"] = accent;
    // On <body> too, so the sidebar (outside the home view) picks up the colour.
    el.containerEl.ownerDocument.body.dataset["accent"] = accent;
  }
  showPane(carousel.activeIndex());

  /** `stateKey` changing (start, reset, pause, focus/break) repaints even an off-screen box, so it never sits on a number from a previous state. */
  function paintCountdown(index: number, text: string, running: boolean, stateKey: string) {
    latestCountdown[index] = text;
    if (running && index !== carousel.activeIndex() && paintedStateKey[index] === stateKey) return;
    paintedStateKey[index] = stateKey;
    countdownEls[index]!.textContent = text;
  }
  let pauseReason: PauseReason | null = null;
  /** Each box's own state, refreshed every render; the buttons follow the one in view. */
  const boxes: { state: BoxState; paused: boolean }[] = BOX_KINDS.map(() => ({ state: "off", paused: false }));

  function selectedKind(): ReminderKind {
    return BOX_KINDS[carousel.activeIndex()] ?? "hydration";
  }

  function paintControls() {
    const box = boxes[carousel.activeIndex()] ?? boxes[0]!;
    const controls = boxControls(box.state, box.paused, pauseReason !== null, selectedKind() === "pomodoro");
    el.skipBtn.hidden = controls.skip === "hidden";
    el.skipBtn.disabled = controls.skip === "disabled";
    const label = REMINDER_LABELS[selectedKind()];
    el.startTimerBtn.textContent = controls.primary === "start" ? "Start" : "Reset";
    el.startTimerBtn.disabled = controls.primaryDisabled;
    el.startTimerBtn.title = controls.primaryDisabled ? `Turn ${label} on first` : "";
    el.pauseBtn.hidden = controls.secondary !== "pause";
    el.pauseBtn.textContent = controls.pauseLabel;
    el.pauseBtn.classList.toggle("pause-btn-active", controls.pauseLabel === "Resume");
    el.reminderToggleBtn.hidden = controls.secondary !== "toggle";
    el.reminderToggleBtn.setAttribute("aria-pressed", String(controls.on));
    el.reminderToggleBtn.title = controls.on ? `Click to make ${label} inactive` : `Click to make ${label} active`;
    const text = el.reminderToggleBtn.querySelector(".reminder-toggle-text");
    if (text) text.textContent = controls.on ? "Active" : "Inactive";
    // The page styling for "counting" (quiet buttons) follows the box in view.
    el.containerEl.classList.toggle("home-running", box.state === "running");
  }

  el.intervalSliderEl.addEventListener("change", () => {
    const minutes = Number(el.intervalSliderEl.value);
    el.intervalSliderValueEl.textContent = `${minutes} min`;
    options.onIntervalChanged(minutes);
  });
  el.intervalSliderEl.addEventListener("input", () => {
    // Live label while dragging, without restarting the countdown per pixel.
    el.intervalSliderValueEl.textContent = `${el.intervalSliderEl.value} min`;
  });

  el.startTimerBtn.addEventListener("click", () => {
    const box = boxes[carousel.activeIndex()];
    if (box?.state === "running") options.onReset(selectedKind());
    else options.onStart(selectedKind(), Number(el.intervalSliderEl.value));
  });
  el.pauseBtn.addEventListener("click", () => {
    const box = boxes[carousel.activeIndex()];
    options.onPauseToggle(selectedKind(), (box?.paused ?? false) || pauseReason !== null);
  });
  el.reminderToggleBtn.addEventListener("click", () => options.onToggleEnabled(selectedKind()));
  el.skipBtn.addEventListener("click", () => options.onSkip(selectedKind()));

  return {
    renderTimers(model: TimerRowModel) {
      const { hero, secondary } = model;

      // "off" (hydration disabled) and "idle" (enabled, not yet armed) both
      // read 00:00 — the hero shouldn't imply a timer is running until the
      // user explicitly starts one. Paused keeps the countdown on screen while
      // running (only the label changes) — blanking it reads as a hang.
      const heroRunning = hero.state === "running";
      const heroPaused = heroRunning && hero.paused === true;
      boxes[0] = { state: hero.state, paused: heroPaused };
      el.heroEl.classList.toggle("hero-off", hero.state === "off");
      el.heroEl.classList.toggle("hero-paused", heroRunning && (heroPaused || pauseReason !== null));
      if (hero.state === "off") {
        el.heroLabelEl.textContent = "Hydration off";
      } else if (hero.state === "idle") {
        el.heroLabelEl.textContent = REMINDER_LABELS.hydration;
      } else {
        el.heroLabelEl.textContent = heroPaused && pauseReason === null ? "Paused" : hydrationHeroLabel(pauseReason);
      }
      paintCountdown(
        0,
        heroRunning ? formatCountdown(hero.remainingMs as number) : INACTIVE_COUNTDOWN,
        heroRunning,
        `${hero.state}|${pauseReason}|${heroPaused}`,
      );

      // Every other reminder gets its own always-present box too, so any timer
      // is readable at a glance.
      secondaryBoxes.forEach(({ kind, boxEl, labelEl }, i) => {
        const entry = secondary.find((candidate) => candidate.kind === kind);
        const running = entry?.running ?? false;
        const paused = running && entry?.paused === true;
        const phase = entry?.phase;
        boxes[i + 1] = { state: !entry ? "off" : running ? "running" : "idle", paused };
        boxEl.classList.toggle("hero-off", !running);
        boxEl.classList.toggle("hero-paused", running && (paused || pauseReason !== null));
        if (kind === "pomodoro") {
          const session = running ? entry?.session : undefined;
          el.pomodoroSessionEl.hidden = session === undefined;
          el.pomodoroSessionEl.textContent = session
            ? `${session.cycles} cycle${session.cycles === 1 ? "" : "s"}`
            : "";
          boxEl.classList.toggle("hero-pomodoro-break", phase === "break");
          if (pomodoroOnBreak !== (phase === "break")) {
            pomodoroOnBreak = phase === "break";
            showPane(shownIndex);
          }
        }
        if (!entry) labelEl.textContent = `${REMINDER_LABELS[kind]} off`;
        else if (running && pauseReason !== null) labelEl.textContent = hydrationHeroLabel(pauseReason);
        else if (paused) labelEl.textContent = "Paused";
        else labelEl.textContent = entry.label;
        paintCountdown(
          i + 1,
          entry && running ? formatCountdown(entry.displayMs) : INACTIVE_COUNTDOWN,
          running,
          `${running}|${phase}|${pauseReason}|${paused}`,
        );
      });

      paintControls();
    },

    renderWater(log: DailyLog, todayKey: string, goalOz: number) {
      const today = entryOn(log, todayKey);
      ring.setProgress(goalOz > 0 ? today.oz / goalOz : 0);
      ring.setLabel(`${today.oz} oz`, `of ${goalOz}`);

      bars.render(log, todayKey, goalOz);

      const streak = goalStreak(log, todayKey, goalOz);
      streakTextEl.textContent = `Streak ${streak} day${streak === 1 ? "" : "s"}`;

      const month = monthToDate(log, todayKey, goalOz);
      el.monthStatsEl.textContent =
        month.daysCounted === 0
          ? "This month · no water logged yet"
          : `This month · avg ${Math.round(month.avgOzPerDay)} oz/day · ${month.daysAtGoal} of ${month.daysCounted} at goal`;

      const year = yearToDate(log, todayKey, goalOz);
      el.yearStatsEl.textContent =
        year.daysCounted === 0
          ? "This year · no water logged yet"
          : `This year · avg ${Math.round(year.avgOzPerDay)} oz/day · ${year.daysAtGoal} of ${year.daysCounted} at goal`;
    },

    setBottleOz(oz: number) {
      waterEntry.setBottleOz(oz);
    },

    setIntervalMinutes(minutes: number) {
      el.intervalSliderEl.value = String(minutes);
      el.intervalSliderValueEl.textContent = `${minutes} min`;
    },

    getIntervalMinutes() {
      return Number(el.intervalSliderEl.value);
    },

    setPause(reason: PauseReason | null) {
      pauseReason = reason;
      paintControls();
    },

    selectedKind,

    showBox(kind: ReminderKind) {
      const index = BOX_KINDS.indexOf(kind);
      if (index >= 0) carousel.showSlide(index);
    },
  };
}
