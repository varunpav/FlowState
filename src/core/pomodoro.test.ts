import { describe, expect, it } from "vitest";
import { accumulateSessionTime, advancePomodoro, initialPomodoroState, revertPomodoro } from "./pomodoro";

const CONFIG = { focusMs: 25 * 60 * 1000, breakMs: 5 * 60 * 1000 };

describe("initialPomodoroState", () => {
  it("starts in focus with zero completed blocks", () => {
    expect(initialPomodoroState()).toEqual({
      phase: "focus",
      completedBlocks: 0,
      sessionCycles: 0,
      sessionElapsedMs: 0,
    });
  });
});

describe("advancePomodoro", () => {
  it("moves focus -> break, increments completedBlocks, and does not pause when idle", () => {
    const result = advancePomodoro(initialPomodoroState(), CONFIG);
    expect(result.state).toMatchObject({ phase: "break", completedBlocks: 1, sessionCycles: 1 });
    expect(result.nextBudgetMs).toBe(CONFIG.breakMs);
    expect(result.pauseWhenIdle).toBe(false);
  });

  it("moves break -> focus, leaves completedBlocks unchanged, and pauses when idle", () => {
    const result = advancePomodoro({ ...initialPomodoroState(), phase: "break", completedBlocks: 1 }, CONFIG);
    expect(result.state).toMatchObject({ phase: "focus", completedBlocks: 1 });
    expect(result.nextBudgetMs).toBe(CONFIG.focusMs);
    expect(result.pauseWhenIdle).toBe(true);
  });

  it("accumulates completedBlocks across multiple focus/break cycles", () => {
    let state = initialPomodoroState();
    for (let i = 0; i < 3; i++) {
      state = advancePomodoro(state, CONFIG).state; // focus -> break
      state = advancePomodoro(state, CONFIG).state; // break -> focus
    }
    expect(state).toMatchObject({ phase: "focus", completedBlocks: 3, sessionCycles: 3 });
  });
});

describe("revertPomodoro", () => {
  it("undoes either advance exactly", () => {
    const focus = initialPomodoroState();
    const onBreak = advancePomodoro(focus, CONFIG).state;
    expect(revertPomodoro(onBreak)).toEqual(focus);
    expect(revertPomodoro(advancePomodoro(onBreak, CONFIG).state)).toEqual(onBreak);
  });

  it("never takes the counters below zero", () => {
    expect(revertPomodoro({ ...initialPomodoroState(), phase: "break" })).toEqual(initialPomodoroState());
  });
});

describe("accumulateSessionTime", () => {
  const prev = { remainingMs: 60_000, nowMs: 1_000 };

  it("adds what the budget counted down", () => {
    expect(accumulateSessionTime(prev, { remainingMs: 59_000, nowMs: 2_000 })).toBe(1_000);
  });

  it("adds nothing for the first reading, a held timer, or a re-armed budget", () => {
    expect(accumulateSessionTime(null, prev)).toBe(0);
    expect(accumulateSessionTime(prev, { remainingMs: 60_000, nowMs: 9_000 })).toBe(0);
    expect(accumulateSessionTime(prev, { remainingMs: 90_000, nowMs: 2_000 })).toBe(0);
  });

  it("ignores a budget overwritten with something much shorter", () => {
    expect(accumulateSessionTime(prev, { remainingMs: 5_000, nowMs: 2_000 })).toBe(0);
  });

  it("counts a long gap between ticks (window hidden) in full", () => {
    expect(accumulateSessionTime(prev, { remainingMs: 30_000, nowMs: 31_000 })).toBe(30_000);
  });
});
