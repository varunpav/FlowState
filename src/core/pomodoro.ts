export type PomodoroPhase = "focus" | "break";

export interface PomodoroConfig {
  focusMs: number;
  breakMs: number;
}

export interface PomodoroState {
  phase: PomodoroPhase;
  completedBlocks: number;
  /** Focus blocks finished since the last Start/Reset. */
  sessionCycles: number;
  /** Time the countdown has actually run since the last Start/Reset. */
  sessionElapsedMs: number;
}

export interface PomodoroAdvance {
  state: PomodoroState;
  nextBudgetMs: number;
  /**
   * False only for the break. Walking away from the desk IS the break, so
   * its budget must not pause when idle the way every other reminder's does
   * — pausing it would mean the break never ends until you sit back down
   * and then wait out the remainder. This is the one exception to Rust's
   * global "inactivity pauses everything" rule (scheduler.rs).
   */
  pauseWhenIdle: boolean;
}

export function initialPomodoroState(): PomodoroState {
  return { phase: "focus", completedBlocks: 0, sessionCycles: 0, sessionElapsedMs: 0 };
}

/**
 * Called when the current phase's budget reaches zero — decides what phase
 * comes next and what its budget/pause behavior should be. Pure policy: the
 * "long break every 4th block" rule was explicitly not requested, so it
 * isn't here — just 25|55 focus alternating with 5|15 break, full stop.
 */
export function advancePomodoro(state: PomodoroState, config: PomodoroConfig): PomodoroAdvance {
  if (state.phase === "focus") {
    return {
      state: {
        ...state,
        phase: "break",
        completedBlocks: state.completedBlocks + 1,
        sessionCycles: state.sessionCycles + 1,
      },
      nextBudgetMs: config.breakMs,
      pauseWhenIdle: false,
    };
  }
  return {
    state: { ...state, phase: "focus" },
    nextBudgetMs: config.focusMs,
    pauseWhenIdle: true,
  };
}

/**
 * Undoes one `advancePomodoro`, for Snooze: the phase has already moved on by
 * the time the takeover shows, but snoozing means "not done with the one that
 * just ended". When the snooze runs out, that phase ends again.
 */
export function revertPomodoro(state: PomodoroState): PomodoroState {
  if (state.phase === "break") {
    return {
      ...state,
      phase: "focus",
      completedBlocks: Math.max(0, state.completedBlocks - 1),
      sessionCycles: Math.max(0, state.sessionCycles - 1),
    };
  }
  return { ...state, phase: "break" };
}

export interface BudgetSample {
  remainingMs: number;
  nowMs: number;
}

/** Slack for tick jitter when comparing a budget's drop against wall-clock time. */
const SAMPLE_SLACK_MS = 1_000;

/**
 * How much session time passed between two readings of the Pomodoro budget:
 * the amount it counted down. A held timer doesn't move, so pauses, idle time
 * and takeovers add nothing. A rise (re-armed) or a drop bigger than the time
 * that passed (overwritten with a shorter budget) isn't time spent.
 */
export function accumulateSessionTime(prev: BudgetSample | null, current: BudgetSample): number {
  if (!prev) return 0;
  const drop = prev.remainingMs - current.remainingMs;
  if (drop <= 0 || drop > current.nowMs - prev.nowMs + SAMPLE_SLACK_MS) return 0;
  return drop;
}
