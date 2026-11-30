import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createChime } from "./audio/chime";
import { formatCountdown } from "./core/format";
import { isIdle } from "./core/idlePolicy";
import {
  accumulateSessionTime,
  advancePomodoro,
  revertPomodoro,
  type BudgetSample,
  type PomodoroPhase,
  type PomodoroState,
} from "./core/pomodoro";
import {
  nextDue,
  reconcileReminders,
  REMINDER_LABELS,
  type ArmedReminder,
  type ReminderKind,
} from "./core/reminders";
import type { Settings } from "./core/settings";
import { isStaleTick } from "./core/tickPolicy";
import { timerRowModel } from "./core/timerRow";
import { dayKeyOf, entryOn, logWater, removeWater } from "./core/waterLog";
import {
  clearStartupApprovalBlock,
  getNowPlaying,
  setAppFullscreen,
  setMiniPlayer,
  getState,
  mediaControl,
  onReminderDue,
  onTick,
  setPause,
  setReminderPaused,
  setPauseMediaDuringTakeover,
  setPauseThresholdSeconds,
  setReminderConfigs,
  setRemainingMs,
  type PauseReason,
  type ReminderConfig,
  type ReminderSnapshot,
} from "./ipc";
import { loadLog, localTzOffsetMinutes, saveLog } from "./logStore";
import { loadPomodoroState, loadSettings, savePomodoroState, saveSettings } from "./settingsStore";
import { initErrorBanner, reportError } from "./ui/errorBanner";
import { initHistoryView } from "./ui/historyView";
import { initHomeView } from "./ui/homeView";
import { initFullscreenToggle } from "./ui/fullscreen";
import { initMediaBar, type MediaBar } from "./ui/mediaBar";
import { initMiniPlayer } from "./ui/miniPlayer";
import { initTodoList } from "./ui/todoList";
import { loadTodos, saveTodos } from "./todoStore";
import { initSettingsPanel } from "./ui/settingsPanel";
import { initTakeover } from "./ui/takeover";
import { initTapFeedback } from "./ui/tapFeedback";

let inactiveOverlayEl: HTMLElement | null;

/** How far ahead of an imminent hydration takeover to start the camera, so it has a frame ready instead of showing blank when the takeover actually appears. */
const CV_PREWARM_MS = 3_000;

/**
 * If no `tick` event has landed in this long, the watchdog below re-syncs
 * from `getState()` directly rather than waiting on a stream that may be
 * dead — comfortably above the normal 1Hz cadence so a single skipped or
 * stale tick doesn't trigger a needless re-sync.
 */
const TICK_WATCHDOG_TIMEOUT_MS = 10_000;
const TICK_WATCHDOG_CHECK_INTERVAL_MS = 5_000;

/** Buttons that spring when pressed. */
const TAP_FEEDBACK_BUTTONS = ".home-controls button, .media-btn, #home-water-entry button, #todo-add";
/** How long the page takes to lay out again after the window is resized. */
const RESIZE_SETTLE_MS = 250;
/** How often the running session time is written to disk (phase changes save at once). */
const SESSION_SAVE_INTERVAL_MS = 30_000;
/** A phase that ends naturally still had up to about this much left at its last tick. */
const FINAL_TICK_MAX_MS = 2_000;

function buildReminderConfigs(settings: Settings, pomodoroState: PomodoroState): ReminderConfig[] {
  const pauseWhenIdle = settings.idlePause.enabled;
  return [
    { kind: "hydration", alertStyle: settings.reminders.hydration.alertStyle, pauseWhenIdle },
    // No full-screen alert for these two — always a notification.
    { kind: "eyeBreak", alertStyle: "notify", pauseWhenIdle },
    { kind: "standUp", alertStyle: "notify", pauseWhenIdle },
    // The one exception to "everything pauses when idle" — walking away IS
    // the Pomodoro break. The idle-pause switch can only ever make things
    // LESS pause-y (turn it off, nothing ever pauses); it must never
    // resurrect pausing on a break by dropping this half of the condition.
    {
      kind: "pomodoro",
      alertStyle: settings.pomodoro.alertStyle,
      pauseWhenIdle: pauseWhenIdle && pomodoroState.phase !== "break",
    },
  ];
}

/**
 * Reconcile's only job now is clearing a budget the user just disabled —
 * arming is always an explicit act (the Start button), never a side effect
 * of a settings change. See core/reminders.ts's reconcileReminders docstring.
 */
async function applyReconcile(settings: Settings, snapshot: ReminderSnapshot[]) {
  const actions = reconcileReminders([
    {
      kind: "hydration",
      enabled: settings.reminders.hydration.enabled,
      currentRemainingMs: remainingOf(snapshot, "hydration"),
    },
    {
      kind: "eyeBreak",
      enabled: settings.reminders.eyeBreak.enabled,
      currentRemainingMs: remainingOf(snapshot, "eyeBreak"),
    },
    {
      kind: "standUp",
      enabled: settings.reminders.standUp.enabled,
      currentRemainingMs: remainingOf(snapshot, "standUp"),
    },
    {
      kind: "pomodoro",
      enabled: settings.pomodoro.enabled,
      currentRemainingMs: remainingOf(snapshot, "pomodoro"),
    },
  ]);
  for (const action of actions) {
    await setRemainingMs(action.kind, action.ms).catch((e) => reportError("Updating reminder", e));
  }
  return actions.length > 0;
}

function remainingOf(snapshot: readonly ReminderSnapshot[], kind: ReminderSnapshot["kind"]): number | null {
  return snapshot.find((r) => r.kind === kind)?.remainingMs ?? null;
}

function armedFrom(snapshot: ReminderSnapshot[]): ArmedReminder[] {
  return snapshot
    .filter((r) => r.remainingMs !== null)
    .map((r) => ({ kind: r.kind, remainingMs: r.remainingMs as number }));
}

window.addEventListener("DOMContentLoaded", () => {
  // Uncaught, this silently skips everything after the first failing await —
  // including onTick/onReminderDue registration — leaving a half-wired
  // window with no countdown and no banner explaining why. Same shape as the
  // v2.3 autostart bug errorBanner.ts's docstring describes.
  void boot().catch((e) => reportError("Starting up", e));
});

async function boot() {
  inactiveOverlayEl = document.querySelector("#inactive-overlay");
  initTapFeedback(document.body, TAP_FEEDBACK_BUTTONS);

  const homeViewEl = document.querySelector<HTMLElement>("#home-view")!;
  const historyViewEl = document.querySelector<HTMLElement>("#history-view")!;
  const settingsViewEl = document.querySelector<HTMLElement>("#settings-view")!;
  const tabHomeBtn = document.querySelector<HTMLButtonElement>("#tab-home")!;
  const tabHistoryBtn = document.querySelector<HTMLButtonElement>("#tab-history")!;
  const tabSettingsBtn = document.querySelector<HTMLButtonElement>("#tab-settings")!;

  function showTab(tab: "home" | "history" | "settings") {
    homeViewEl.hidden = tab !== "home";
    historyViewEl.hidden = tab !== "history";
    settingsViewEl.hidden = tab !== "settings";
    tabHomeBtn.classList.toggle("tab-btn-active", tab === "home");
    tabHistoryBtn.classList.toggle("tab-btn-active", tab === "history");
    tabSettingsBtn.classList.toggle("tab-btn-active", tab === "settings");
  }

  const fullscreen = initFullscreenToggle(
    { buttonEl: document.querySelector("#fullscreen-toggle")! },
    {
      setFullscreen: setAppFullscreen,
      // A takeover owns the keyboard (and the screen) while it's up, and the
      // mini player is too small to go full screen from.
      isBlocked: () =>
        !document.querySelector<HTMLElement>("#takeover-overlay")!.hidden ||
        document.body.classList.contains("app-mini"),
      onError: reportError,
    },
  );

  const settings = await loadSettings();

  // Self-heals an install already wedged by the Windows autostart bug (see
  // ipc.ts's clearStartupApprovalBlock docstring) without requiring the user
  // to ever revisit Settings — if they've asked for autostart, every launch
  // re-confirms Windows isn't silently blocking it. Best-effort: a failure
  // here doesn't affect anything else about startup.
  if (settings.startWithWindows) {
    void clearStartupApprovalBlock().catch((e) => reportError("Confirming Windows startup approval", e));
  }

  let pomodoroState = await loadPomodoroState();
  let dailyLog = await loadLog();
  let todayKey = dayKeyOf(Date.now(), localTzOffsetMinutes());
  const todoList = initTodoList(
    {
      paneEl: document.querySelector(".todo-pane")!,
      inputEl: document.querySelector("#todo-input")!,
      addDueBtn: document.querySelector("#todo-add-due")!,
      addDueLabelEl: document.querySelector("#todo-add-due-label")!,
      addBtn: document.querySelector("#todo-add")!,
      dueMenuEl: document.querySelector("#todo-due-menu")!,
      listEl: document.querySelector("#todo-list")!,
      emptyEl: document.querySelector("#todo-empty")!,
      clearBtn: document.querySelector("#todo-clear")!,
    },
    {
      initial: await loadTodos().catch((e) => {
        reportError("Loading to-do list", e);
        return [];
      }),
      todayKey,
      onChange: (todos) => void saveTodos(todos).catch((e) => reportError("Saving to-do list", e)),
    },
  );
  let lastArmed: ArmedReminder[] = [];
  /**
   * Reminders armed by Settings' test buttons, so their alert is handled as a
   * test. For Pomodoro, the value is which phase the test pretends just ended.
   */
  const pendingTestAlerts = new Map<ReminderKind, PomodoroPhase | undefined>();

  let lastSnapshot: ReminderSnapshot[] = [];
  let pauseReason: PauseReason | null = null;
  let lastTitle = "";
  // Wall-clock time this side last received a `tick` event, live or stale —
  // the watchdog below uses a real gap here (not the payload's own nowMs) to
  // detect a dead event stream regardless of why it went quiet.
  let lastTickAtMs = Date.now();

  const errorBannerEl = document.querySelector<HTMLElement>("#error-banner");
  if (errorBannerEl) initErrorBanner(errorBannerEl);

  const chime = createChime(settings.volume);
  // reminder-due arrives via an IPC event, not a user gesture, so the shared
  // AudioContext needs unlocking from a real click before that, or Chromium's
  // autoplay policy can silently block playback the first time it's needed.
  document.addEventListener("pointerdown", () => chime.unlock(), { once: true });

  let miniMediaBar: MediaBar | null = null;

  function renderTimerRow() {
    const model = timerRowModel(settings, pomodoroState, lastSnapshot);
    homeView.renderTimers(model);
    miniPlayer.render(model, pauseReason !== null);
  }

  /** The last Pomodoro budget seen, for adding up session time. */
  let pomodoroSample: BudgetSample | null = null;
  let sessionSavedAtMs = Date.now();
  /** False after a test alert, which moves the phase without counting a cycle. */
  let lastAdvanceCounted = true;

  function trackSessionTime(snapshot: readonly ReminderSnapshot[], nowMs: number) {
    const remainingMs = remainingOf(snapshot, "pomodoro");
    // Unarmed readings are skipped, not cleared: a phase that just fired reads
    // unarmed until the next one is armed, and its last second still counts.
    if (remainingMs === null) return;
    const sample = { remainingMs, nowMs };
    const added = accumulateSessionTime(pomodoroSample, sample);
    pomodoroSample = sample;
    if (added === 0) return;
    pomodoroState = { ...pomodoroState, sessionElapsedMs: pomodoroState.sessionElapsedMs + added };
    if (nowMs - sessionSavedAtMs >= SESSION_SAVE_INTERVAL_MS) {
      sessionSavedAtMs = nowMs;
      void savePomodoroState(pomodoroState).catch((e) => reportError("Saving Pomodoro session", e));
    }
  }

  /** Moves to the next phase and arms it — a phase running out and Skip both land here. */
  async function advancePomodoroPhase() {
    const advance = advancePomodoro(pomodoroState, {
      focusMs: settings.pomodoro.focusMs,
      breakMs: settings.pomodoro.breakMs,
    });
    pomodoroState = advance.state;
    lastAdvanceCounted = true;
    pomodoroSample = null;
    await savePomodoroState(pomodoroState);
    await setReminderConfigs(buildReminderConfigs(settings, pomodoroState));
    await setRemainingMs("pomodoro", advance.nextBudgetMs);
  }

  function handleWaterLogged(oz: number, nowMs: number) {
    const key = dayKeyOf(nowMs, localTzOffsetMinutes());
    dailyLog = logWater(dailyLog, key, oz);
    void saveLog(dailyLog).catch((e) => reportError("Saving water log", e));
    if (key === todayKey) {
      homeView.renderWater(dailyLog, todayKey, settings.water.dailyGoalOz);
    }
  }

  // Day-aware — the Settings water-history editor can add/remove ounces on
  // any of the last 7 days, not just today. Re-rendering unconditionally is
  // correct even for a day outside today: the 7-day bars and month/year
  // stats both depend on days other than today, so any edit within their
  // range needs to show up immediately.
  function handleWaterAdded(dayKey: string, oz: number) {
    dailyLog = logWater(dailyLog, dayKey, oz);
    void saveLog(dailyLog).catch((e) => reportError("Saving water log", e));
    homeView.renderWater(dailyLog, todayKey, settings.water.dailyGoalOz);
  }

  function handleWaterHistoryRemoved(dayKey: string, oz: number) {
    dailyLog = removeWater(dailyLog, dayKey, oz);
    void saveLog(dailyLog).catch((e) => reportError("Saving water log", e));
    homeView.renderWater(dailyLog, todayKey, settings.water.dailyGoalOz);
  }

  // The hydration takeover shows the Stats page's health benefits.
  const benefits = document.querySelector("#water-benefits");
  if (benefits) {
    document.querySelector("#takeover-benefits")!.replaceChildren(benefits.cloneNode(true));
    document.querySelector("#takeover-benefits #water-benefits")?.removeAttribute("id");
  }

  const takeover = initTakeover(
    {
      overlayEl: document.querySelector("#takeover-overlay")!,
      titleEl: document.querySelector("#takeover-title")!,
      cvPaneEl: document.querySelector("#takeover-cv-pane")!,
      cvFrameEl: document.querySelector("#takeover-cv-frame")!,
      cvPromptEl: document.querySelector("#takeover-cv-prompt")!,
      waterEntryContainerEl: document.querySelector("#takeover-water-entry")!,
      confirmRowEl: document.querySelector("#takeover-confirm-row")!,
      confirmBtn: document.querySelector("#takeover-confirm")!,
      breakChoiceRowEl: document.querySelector("#takeover-break-choice-row")!,
      shortBreakBtn: document.querySelector("#takeover-short-break")!,
      longBreakBtn: document.querySelector("#takeover-long-break")!,
      skipRowEl: document.querySelector("#takeover-skip-row")!,
      skipBtn: document.querySelector("#takeover-skip")!,
      pauseRowEl: document.querySelector("#takeover-pause-row")!,
      pauseBtn: document.querySelector("#takeover-pause")!,
      snoozeBtn: document.querySelector("#takeover-snooze")!,
      snoozeHintEl: document.querySelector("#takeover-snooze-hint")!,
      turnOffRowEl: document.querySelector("#takeover-turn-off-row")!,
      turnOffBtn: document.querySelector("#takeover-turn-off")!,
      boxKindEl: document.querySelector("#takeover-kind")!,
      panelEl: document.querySelector("#takeover-panel")!,
      todoPaneEl: document.querySelector(".todo-pane")!,
      // DEBUG — temporary, commented out. See the matching commented-out
      // fields/wiring in takeover.ts and the row in index.html.
      // debugSnoozeRowEl: document.querySelector("#takeover-debug-snooze-row")!,
      // debugSnoozeBtn: document.querySelector("#takeover-debug-snooze")!,
    },
    settings,
    chime,
    {
      onWaterLogged: handleWaterLogged,
      getPomodoroPhaseJustEnded: () => (pomodoroState.phase === "focus" ? "break" : "focus"),
      // Mirrors the Settings-panel commit flow below almost exactly: mutate
      // the shared settings object, persist, re-sync Rust's reminder configs
      // and disarm the now-disabled kind's pre-armed budget, then repaint.
      // settingsPanel isn't constructed until later in boot() — safe to
      // reference here anyway, since this closure only runs after boot()
      // has finished (same pattern homeView's onIntervalChanged already
      // relies on below).
      // Caught locally (rather than left to reject) so a failure here can
      // never strand the takeover open forever — takeover.ts awaits this
      // and only then calls confirm() to release/hide. Every other
      // multi-step async action in this file (onStartTimer, onPauseToggle,
      // onSettingsChanged below) reports its own failures the same way.
      onTurnOffReminder: (kind) => setReminderEnabled(kind, false),
      // Snooze keeps the phase that just ended, so step back from the one
      // pre-armed when it fired; it ends again when the snooze runs out.
      onSnooze: async (kind) => {
        if (kind !== "pomodoro") return;
        const reverted = revertPomodoro(pomodoroState);
        pomodoroState = lastAdvanceCounted ? reverted : { ...pomodoroState, phase: reverted.phase };
        pomodoroSample = null;
        await savePomodoroState(pomodoroState);
        await setReminderConfigs(buildReminderConfigs(settings, pomodoroState));
        await refreshTimerState();
      },
      onPausePomodoro: async () => {
        await setReminderPaused("pomodoro", true);
        await refreshTimerState();
      },
    },
  );

  function isReminderEnabled(kind: ReminderKind): boolean {
    return kind === "pomodoro" ? settings.pomodoro.enabled : settings.reminders[kind].enabled;
  }

  /** How long a fresh Start runs for. Pomodoro always starts on focus. */
  function startLengthMs(kind: ReminderKind): number {
    return kind === "pomodoro" ? settings.pomodoro.focusMs : settings.reminders[kind].intervalMs;
  }

  /** Back to focus with a fresh session — what Start and Reset do. */
  async function resetPomodoroPhase() {
    pomodoroState = {
      phase: "focus",
      completedBlocks: pomodoroState.completedBlocks,
      sessionCycles: 0,
      sessionElapsedMs: 0,
    };
    pomodoroSample = null;
    await savePomodoroState(pomodoroState);
    await setReminderConfigs(buildReminderConfigs(settings, pomodoroState));
  }

  /** Re-reads Rust's state (timers and the global pause) and repaints the boxes. */
  async function refreshTimerState() {
    const state = await getState();
    lastSnapshot = state.reminders;
    if (state.pause !== pauseReason) {
      pauseReason = state.pause;
      homeView.setPause(pauseReason);
    }
    renderTimerRow();
  }

  /**
   * The home page's On/Off switch and the takeover's "Turn off" both land
   * here. Switching off also disarms it (applyReconcile); switching on
   * doesn't start it — that's what Start is for.
   */
  async function setReminderEnabled(kind: ReminderKind, enabled: boolean) {
    try {
      if (kind === "pomodoro") settings.pomodoro.enabled = enabled;
      else settings.reminders[kind].enabled = enabled;
      await saveSettings(settings);
      settingsPanel.refresh();
      await setReminderConfigs(buildReminderConfigs(settings, pomodoroState));
      const snapshot = (await getState()).reminders;
      const reconciled = await applyReconcile(settings, snapshot);
      lastSnapshot = reconciled ? (await getState()).reminders : snapshot;
      renderTimerRow();
    } catch (e) {
      reportError(enabled ? "Turning on reminder" : "Turning off reminder", e);
    }
  }

  function startTimer(kind: ReminderKind, minutes: number) {
    void (async () => {
      if (kind === "hydration") {
        settings.reminders.hydration.intervalMs = minutes * 60_000;
        await saveSettings(settings);
        settingsPanel.refresh();
      }
      if (kind === "pomodoro") await resetPomodoroPhase();
      // A leftover global pause (tray "Pause all", or a restart) would
      // otherwise leave the freshly started box frozen.
      if (pauseReason !== null) {
        pauseReason = null;
        homeView.setPause(null);
        await setPause(null);
      }
      await setRemainingMs(kind, startLengthMs(kind));
      await refreshTimerState();
    })().catch((e) => reportError("Starting timer", e));
  }

  /** `paused` is what the timer is now: true asks to resume it. */
  function togglePause(kind: ReminderKind, paused: boolean) {
    void (async () => {
      if (pauseReason !== null) {
        // A global pause is what's holding it; Resume lifts that, along with
        // any hold of its own.
        await setReminderPaused(kind, false);
        await setPause(null);
      } else {
        await setReminderPaused(kind, !paused);
      }
      await refreshTimerState();
    })().catch((e) => reportError("Toggling pause", e));
  }

  /** Ends the current Pomodoro phase now, without an alert. A held timer stays held. */
  function skipPhase() {
    void (async () => {
      const current = (await getState()).reminders.find((r) => r.kind === "pomodoro");
      if (!current || current.remainingMs === null) return;
      await advancePomodoroPhase();
      if (current.paused) await setReminderPaused("pomodoro", true);
      await refreshTimerState();
    })().catch((e) => reportError("Skipping Pomodoro phase", e));
  }

  const homeView = initHomeView(
    {
      containerEl: document.querySelector("#home-view")!,
      heroEl: document.querySelector("#hero")!,
      heroLabelEl: document.querySelector("#hero-label")!,
      heroCountdownEl: document.querySelector("#hero-countdown")!,
      pomodoroHeroEl: document.querySelector("#pomodoro-hero")!,
      pomodoroHeroLabelEl: document.querySelector("#pomodoro-hero-label")!,
      pomodoroHeroCountdownEl: document.querySelector("#pomodoro-hero-countdown")!,
      pomodoroSessionEl: document.querySelector("#pomodoro-session")!,
      eyeHeroEl: document.querySelector("#eye-hero")!,
      eyeHeroLabelEl: document.querySelector("#eye-hero-label")!,
      eyeHeroCountdownEl: document.querySelector("#eye-hero-countdown")!,
      standHeroEl: document.querySelector("#stand-hero")!,
      standHeroLabelEl: document.querySelector("#stand-hero-label")!,
      standHeroCountdownEl: document.querySelector("#stand-hero-countdown")!,
      heroTrackEl: document.querySelector("#hero-track")!,
      heroDotsEl: document.querySelector("#hero-dots")!,
      heroPrevBtn: document.querySelector("#hero-prev")!,
      heroNextBtn: document.querySelector("#hero-next")!,
      panelEl: document.querySelector("#home-panel")!,
      ringContainerEl: document.querySelector("#water-ring")!,
      barsContainerEl: document.querySelector("#water-bars")!,
      streakEl: document.querySelector("#water-streak")!,
      monthStatsEl: document.querySelector("#water-month-stats")!,
      yearStatsEl: document.querySelector("#water-year-stats")!,
      waterEntryContainerEl: document.querySelector("#home-water-entry")!,
      intervalSliderEl: document.querySelector("#hydration-interval-slider")!,
      intervalSliderValueEl: document.querySelector("#hydration-interval-value")!,
      startTimerBtn: document.querySelector("#start-timer")!,
      pauseBtn: document.querySelector("#pause-toggle")!,
      reminderToggleBtn: document.querySelector("#reminder-toggle")!,
      skipBtn: document.querySelector("#skip-phase")!,
    },
    {
      bottleOz: settings.water.bottleOz,
      onWaterLogged: handleWaterLogged,
      onIntervalChanged: (minutes) => {
        void (async () => {
          // Only ever updates the stored value for whenever the user next
          // presses Start/Reset — arming is always an explicit act; the
          // slider must never start anything on its own.
          settings.reminders.hydration.intervalMs = minutes * 60_000;
          await saveSettings(settings);
          // The Settings hydration card has its own copy of this value —
          // keep it in sync so a later Settings commit can't write the
          // stale figure back and clobber what the user just set here.
          settingsPanel.refresh();
        })().catch((e) => reportError("Updating hydration interval", e));
      },
      onStart: startTimer,
      onReset: (kind) => {
        void (async () => {
          await setRemainingMs(kind, null);
          if (kind === "pomodoro") await resetPomodoroPhase();
          await refreshTimerState();
        })().catch((e) => reportError("Resetting timer", e));
      },
      onPauseToggle: togglePause,
      onSkip: skipPhase,
      onToggleEnabled: (kind) => {
        void setReminderEnabled(kind, !isReminderEnabled(kind));
      },
    },
  );

  // A freshly loaded page always shows the full layout, so make the window
  // match if a reload happened while it was shrunk. A no-op otherwise; it only
  // refuses while an alert is up, which owns the window anyway.
  void setMiniPlayer(false).catch(() => {});

  const miniPlayer = initMiniPlayer(
    {
      rootEl: document.querySelector("#mini-player")!,
      openBtn: document.querySelector("#mini-toggle")!,
      expandBtn: document.querySelector("#mini-expand")!,
      labelEl: document.querySelector("#mini-label")!,
      countdownEl: document.querySelector("#mini-countdown")!,
      playBtn: document.querySelector("#mini-play")!,
    },
    {
      setMiniPlayer,
      beforeEnable: () => fullscreen.set(false),
      getSelectedKind: () => homeView.selectedKind(),
      onPlayPause: (kind) => {
        const entry = lastSnapshot.find((r) => r.kind === kind);
        if (!entry || entry.remainingMs === null) startTimer(kind, homeView.getIntervalMinutes());
        else togglePause(kind, entry.paused === true || pauseReason !== null);
      },
      // The mini media buttons only poll while shown, so fill them in at once.
      onChange: (enabled) => {
        if (enabled) void miniMediaBar?.refresh();
      },
      // Hiding the home page and resizing the window knocks the carousel off
      // its box (sometimes onto a neighbour), so bring it back once the
      // resize has landed.
      onRestored: (kind) => window.setTimeout(() => homeView.showBox(kind), RESIZE_SETTLE_MS),
      onError: reportError,
    },
  );

  // Test alert / Test notification live in Settings → Alerts & sound rather
  // than as options threaded through homeView — they're standalone debug
  // triggers, not part of the home page's own state.
  // Settings → Test full-screen alert: one button per reminder. A test always
  // comes up full screen (whatever that reminder's Attention grabber is set
  // to), and a Pomodoro test doesn't move the real focus/break cycle on.
  for (const btn of document.querySelectorAll<HTMLButtonElement>("#test-alert-row [data-test-kind]")) {
    const kind = btn.dataset["testKind"] as ReminderKind;
    const phase = btn.dataset["testPhase"] as PomodoroPhase | undefined;
    btn.addEventListener("click", () => {
      void (async () => {
        if (kind === "pomodoro" && phase === "break") {
          // "Pomodoro break": straight into a break, shown on the home page.
          pomodoroState = { ...pomodoroState, phase: "break" };
          await savePomodoroState(pomodoroState);
          await setReminderConfigs(buildReminderConfigs(settings, pomodoroState));
          await setRemainingMs("pomodoro", settings.pomodoro.breakMs);
          homeView.showBox("pomodoro");
          await refreshTimerState();
          return;
        }
        pendingTestAlerts.set(kind, phase);
        // A test comes up full screen whatever the setting says.
        await setReminderConfigs(
          buildReminderConfigs(settings, pomodoroState).map((c) =>
            c.kind === kind ? { ...c, alertStyle: "takeover" as const } : c,
          ),
        );
        await setRemainingMs(kind, 5_000);
      })().catch((e) => reportError("Starting test alert", e));
    });
  }
  document.querySelector<HTMLButtonElement>("#test-notification")!.addEventListener("click", () => {
    void (async () => {
      let granted = await isPermissionGranted();
      if (!granted) {
        granted = (await requestPermission()) === "granted";
      }
      if (granted) {
        sendNotification({ title: "Flow State", body: "Test notification" });
      }
    })().catch((e) => reportError("Sending test notification", e));
  });

  // DEBUG — temporary manual-testing aid for the takeover UI (Turn off,
  // Pomodoro's short/long break choice, etc.) without waiting out a real
  // interval. Disabled for now — un-comment this block together with its
  // matching <details> in index.html's Settings → Debug section to bring it
  // back. Also re-add `type PomodoroPhase` to this file's
  // `from "./core/pomodoro"` import (removed above so tsc's noUnusedLocals
  // doesn't fail the build while this is commented out).
  /*
  // Pomodoro's phaseJustEnded (takeover.ts) is always the OPPOSITE of
  // whatever pomodoroState.phase ends up as after advancePomodoro runs on
  // fire — so forcing the phase to `phase` here, then arming, reliably
  // fires the "`phase` just ended" takeover regardless of whichever phase
  // Pomodoro actually last landed in. Without this, clicking "Pomodoro
  // focus in 5s" a second time (after the first already advanced the state
  // to "break") would silently test the break-end path instead.
  function debugTriggerPomodoro(phase: PomodoroPhase) {
    return () => {
      void (async () => {
        pomodoroState = { ...pomodoroState, phase };
        await savePomodoroState(pomodoroState);
        await setReminderConfigs(buildReminderConfigs(settings, pomodoroState));
        await setRemainingMs("pomodoro", 5_000);
      })().catch((e) => reportError(`Starting debug trigger for pomodoro ${phase}`, e));
    };
  }
  document
    .querySelector<HTMLButtonElement>("#debug-trigger-pomodoro-focus")!
    .addEventListener("click", debugTriggerPomodoro("focus"));
  document
    .querySelector<HTMLButtonElement>("#debug-trigger-pomodoro-break")!
    .addEventListener("click", debugTriggerPomodoro("break"));

  // Mirrors #test-alert exactly: arms the budget directly regardless of
  // whether the kind is currently enabled, so whatever Attention grabber
  // style is configured for it decides toast vs. takeover.
  for (const [id, kind] of [
    ["#debug-trigger-standup", "standUp"],
    ["#debug-trigger-eyebreak", "eyeBreak"],
  ] as const) {
    document.querySelector<HTMLButtonElement>(id)!.addEventListener("click", () => {
      void setRemainingMs(kind, 5_000).catch((e) => reportError(`Starting debug trigger for ${kind}`, e));
    });
  }
  */

  const settingsPanel = initSettingsPanel(
    {
      remindersContainerEl: document.querySelector("#settings-reminders-container")!,
      testSoundBtn: document.querySelector("#settings-test-sound")!,
      statusEl: document.querySelector("#settings-status")!,
      bottleOzInput: document.querySelector("#settings-bottle-oz")!,
      dailyGoalOzInput: document.querySelector("#settings-daily-goal-oz")!,
      waterDayPrevBtn: document.querySelector("#settings-water-day-prev")!,
      waterDayLabelEl: document.querySelector("#settings-water-day-label")!,
      waterDayNextBtn: document.querySelector("#settings-water-day-next")!,
      waterAmountInput: document.querySelector("#settings-water-amount")!,
      addWaterBtn: document.querySelector("#settings-add-water")!,
      removeWaterBtn: document.querySelector("#settings-remove-water")!,
      snoozeInput: document.querySelector("#settings-snooze")!,
      maxSnoozesInput: document.querySelector("#settings-max-snoozes")!,
      volumeInput: document.querySelector("#settings-volume")!,
      idlePauseSwitchContainerEl: document.querySelector("#settings-idle-pause-switch")!,
      pauseMediaSwitchContainerEl: document.querySelector("#settings-pause-media-switch")!,
      idlePauseThresholdRowEl: document.querySelector("#settings-idle-pause-threshold-row")!,
      idlePauseThresholdInput: document.querySelector("#settings-idle-pause-threshold")!,
      startWithWindowsContainerEl: document.querySelector("#settings-start-with-windows-switch")!,
    },
    settings,
    chime,
    (updated) => {
      // Called on every settings change now — there is no Save button, so
      // this no longer navigates back to Home; the user is still editing.
      void (async () => {
        homeView.setBottleOz(updated.water.bottleOz);
        // Only move the slider if the value actually differs from what it
        // currently reads — otherwise an unrelated commit (e.g. toggling
        // Pomodoro) would yank the slider out from under a value the user
        // just set on the home page and hasn't committed from there.
        const updatedMinutes = updated.reminders.hydration.intervalMs / 60_000;
        if (updatedMinutes !== homeView.getIntervalMinutes()) {
          homeView.setIntervalMinutes(updatedMinutes);
        }
        homeView.renderWater(dailyLog, todayKey, updated.water.dailyGoalOz);
        await setPauseThresholdSeconds(updated.idlePause.thresholdSeconds);
        await setPauseMediaDuringTakeover(updated.pauseMediaDuringAlerts);
        await setReminderConfigs(buildReminderConfigs(updated, pomodoroState));
        const snapshot = (await getState()).reminders;
        const reconciledNow = await applyReconcile(updated, snapshot);
        lastSnapshot = reconciledNow ? (await getState()).reminders : snapshot;
        renderTimerRow();
      })().catch((e) => reportError("Applying settings", e));
    },
    {
      getTodayKey: () => todayKey,
      getOzFor: (dayKey) => entryOn(dailyLog, dayKey).oz,
      onAddWater: handleWaterAdded,
      onRemoveWater: handleWaterHistoryRemoved,
    },
  );

  initMediaBar(
    {
      artEl: document.querySelector("#media-art")!,
      placeholderEl: document.querySelector("#media-art-placeholder")!,
      titleEl: document.querySelector("#media-title")!,
      artistEl: document.querySelector("#media-artist")!,
      prevBtn: document.querySelector("#media-prev")!,
      toggleBtn: document.querySelector("#media-toggle")!,
      nextBtn: document.querySelector("#media-next")!,
    },
    {
      getNowPlaying,
      mediaControl,
      isActive: () => !homeViewEl.hidden && !miniPlayer.isOn() && document.visibilityState !== "hidden",
      onError: reportError,
    },
  );

  miniMediaBar = initMediaBar(
    {
      prevBtn: document.querySelector("#mini-media-prev")!,
      toggleBtn: document.querySelector("#mini-media-toggle")!,
      nextBtn: document.querySelector("#mini-media-next")!,
    },
    {
      getNowPlaying,
      mediaControl,
      isActive: () => miniPlayer.isOn() && document.visibilityState !== "hidden",
      onError: reportError,
    },
  );

  const historyView = initHistoryView({
    heatmapEl: document.querySelector("#history-heatmap")!,
    yearLabelEl: document.querySelector("#history-year-label")!,
    yearPrevBtn: document.querySelector("#history-year-prev")!,
    yearNextBtn: document.querySelector("#history-year-next")!,
  });

  tabHomeBtn.addEventListener("click", () => showTab("home"));
  tabHistoryBtn.addEventListener("click", () => {
    historyView.render(dailyLog, todayKey, settings.water.dailyGoalOz);
    showTab("history");
  });
  tabSettingsBtn.addEventListener("click", () => {
    settingsPanel.refresh();
    showTab("settings");
  });

  await setPauseThresholdSeconds(settings.idlePause.thresholdSeconds).catch((e) => reportError("Starting up", e));
  await setPauseMediaDuringTakeover(settings.pauseMediaDuringAlerts).catch((e) => reportError("Starting up", e));
  await setReminderConfigs(buildReminderConfigs(settings, pomodoroState)).catch((e) => reportError("Starting up", e));

  const initial = await getState();
  // Startup never auto-arms anything — reconcile only ever disarms a
  // reminder the user disabled, and there's nothing to disarm on a cold
  // boot. A restored non-null budget from a previous run still resumes
  // untouched; a never-armed reminder stays idle until the user presses
  // Start.
  const reconciled = await applyReconcile(settings, initial.reminders);
  const afterReconcile = reconciled ? await getState() : initial;

  homeView.setIntervalMinutes(settings.reminders.hydration.intervalMs / 60_000);
  homeView.renderWater(dailyLog, todayKey, settings.water.dailyGoalOz);
  // Rust derives this fresh on every launch (a restored non-null budget
  // implies a "system" pause — see lib.rs's .setup()) rather than restoring
  // a persisted flag, so a countdown never silently resumes across a
  // restart.
  pauseReason = afterReconcile.pause;
  homeView.setPause(pauseReason);
  lastArmed = armedFrom(afterReconcile.reminders);
  lastSnapshot = afterReconcile.reminders;
  renderTimerRow();

  if (afterReconcile.activeKind) {
    // Handles a webview reload (e.g. dev hot-reload) happening mid-takeover
    // — active is never persisted across a real restart, so a genuine cold
    // boot never hits this branch.
    takeover.show(afterReconcile.activeKind);
  }

  await onTick((payload) => {
    // Any tick reaching here at all is evidence the event stream is alive —
    // record it before the staleness check below, so the watchdog's "no
    // tick in 10s" gap tracks real silence, not just skipped stale ones.
    lastTickAtMs = Date.now();
    // A tick queued behind a sleep/resume backlog (or any other delivery
    // delay) is already superseded by whatever tick is next in the queue —
    // rendering it would just repaint with numbers about to be overwritten.
    if (isStaleTick(payload.nowMs, Date.now())) return;

    // Force-hidden when idle-pause is off — the overlay would otherwise
    // claim "Paused" while every timer deliberately keeps running, which is
    // a lie the user explicitly opted out of via the Settings switch.
    const idle = settings.idlePause.enabled && isIdle(payload.idleSeconds, settings.idlePause.thresholdSeconds);
    if (inactiveOverlayEl) inactiveOverlayEl.hidden = !idle;

    if (payload.pause !== pauseReason) {
      // Covers a sleep-gap or restart pause the tick loop decided on its
      // own — the button/hero must reflect it even though nothing on this
      // side of the IPC boundary requested it.
      pauseReason = payload.pause;
      homeView.setPause(pauseReason);
    }

    lastArmed = armedFrom(payload.reminders);
    lastSnapshot = payload.reminders;
    trackSessionTime(payload.reminders, payload.nowMs);
    renderTimerRow();

    // Pre-warm the camera a few seconds ahead of an imminent hydration
    // takeover — gated on !pause so a paused reminder frozen just under the
    // threshold can't leave the camera running indefinitely with nothing
    // ever firing to justify it. cancelCvPrewarm() is a safe no-op when
    // there's nothing to cancel or a takeover is already showing.
    const hydrationRemainingMs = payload.reminders.find((r) => r.kind === "hydration")?.remainingMs ?? null;
    const hydrationDueSoon =
      settings.cv.enabled &&
      // "Camera verification (CV)" can be toggled on while hydration's own
      // Attention Grabber is set to Notification (dimmed in Settings, but
      // not forced off — see settingsPanel.ts's syncCvRowDisabled). A
      // notify-style reminder never opens the takeover at all, so
      // pre-warming for one would just leave the camera running for nothing.
      settings.reminders.hydration.alertStyle === "takeover" &&
      payload.pause === null &&
      hydrationRemainingMs !== null &&
      hydrationRemainingMs <= CV_PREWARM_MS;
    if (hydrationDueSoon) {
      takeover.prewarmCv();
    } else {
      takeover.cancelCvPrewarm();
    }

    const hero = nextDue(lastArmed);
    const title = hero ? `${REMINDER_LABELS[hero.kind]} ${formatCountdown(hero.remainingMs)} — Flow State` : "Flow State";
    if (title !== lastTitle) {
      lastTitle = title;
      void getCurrentWindow()
        .setTitle(title)
        .catch((e) => reportError("Updating window title", e));
    }

    const nowKey = dayKeyOf(payload.nowMs, localTzOffsetMinutes());
    if (nowKey !== todayKey) {
      todayKey = nowKey;
      todoList.setTodayKey(todayKey);
      homeView.renderWater(dailyLog, todayKey, settings.water.dailyGoalOz);
    }
  });

  // A dead tick stream (the `should_emit_tick` gate skipping every tick
  // while hidden is expected, but anything else going quiet is not) must
  // never leave the app silently stuck on stale numbers with no way back —
  // that combination is exactly what made the countdown-freeze bug this
  // watchdog exists for so hard to recover from: no error, no fresh data,
  // and every button acting on state that stopped being true hours ago.
  setInterval(() => {
    if (Date.now() - lastTickAtMs < TICK_WATCHDOG_TIMEOUT_MS) return;
    // Treat this attempt as handled regardless of outcome, so a
    // persistently broken IPC channel retries at this same cadence instead
    // of spamming the error banner every check.
    lastTickAtMs = Date.now();
    void (async () => {
      try {
        const state = await getState();
        lastArmed = armedFrom(state.reminders);
        lastSnapshot = state.reminders;
        if (state.pause !== pauseReason) {
          pauseReason = state.pause;
          homeView.setPause(pauseReason);
        }
        renderTimerRow();
      } catch (e) {
        reportError("Reconnecting after a stalled tick stream", e);
      }
    })();
  }, TICK_WATCHDOG_CHECK_INTERVAL_MS);

  await onReminderDue((payload) => {
    void (async () => {
      const kind = payload.kind;

      if (pendingTestAlerts.has(kind)) {
        const testPhase = pendingTestAlerts.get(kind);
        pendingTestAlerts.delete(kind);
        if (kind === "pomodoro" && testPhase) {
          // Behaves exactly like that phase really ending — the box moves to
          // the next phase and its countdown is waiting for the buttons — so
          // picking a break really starts one. It just isn't counted as a
          // finished focus block.
          const advance = advancePomodoro(
            { ...pomodoroState, phase: testPhase },
            { focusMs: settings.pomodoro.focusMs, breakMs: settings.pomodoro.breakMs },
          );
          pomodoroState = { ...pomodoroState, phase: advance.state.phase };
          lastAdvanceCounted = false;
          pomodoroSample = null;
          await savePomodoroState(pomodoroState);
          await setRemainingMs("pomodoro", advance.nextBudgetMs);
        }
        // Put the real alert styles back.
        await setReminderConfigs(buildReminderConfigs(settings, pomodoroState));
        if (payload.alertStyle === "takeover") takeover.show(kind);
        return;
      }

      if (kind === "pomodoro") {
        // Count the sliver between the last tick and zero.
        if (pomodoroSample && pomodoroSample.remainingMs <= FINAL_TICK_MAX_MS) {
          pomodoroState = {
            ...pomodoroState,
            sessionElapsedMs: pomodoroState.sessionElapsedMs + pomodoroSample.remainingMs,
          };
        }
        // Pre-arm before rendering the overlay — the budget written now is
        // inert until release_takeover (Rust gates the decrement loop on
        // `active.is_none()`), so it's already in place by the time the
        // user clicks Confirm; no IPC round-trip on that click path.
        await advancePomodoroPhase();
      } else if (settings.reminders[kind].enabled) {
        await setRemainingMs(kind, settings.reminders[kind].intervalMs);
      }
      // Disabled: leave it unarmed — Rust already cleared remaining_ms to
      // null when it fired. Only reachable via the debug test-alert button
      // (a disabled reminder can't fire on its own), but re-arming a
      // disabled kind forever would be a real bug if it ever did.

      if (payload.alertStyle === "takeover") {
        takeover.show(kind);
      }
      // Notify-style: Rust already showed the OS toast: nothing else to do.
    })().catch((e) => reportError("Handling reminder", e));
  });
}
