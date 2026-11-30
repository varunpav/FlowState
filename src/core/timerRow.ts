import type { PomodoroPhase, PomodoroState } from "./pomodoro";
import { REMINDER_KINDS, REMINDER_LABELS, type ReminderKind } from "./reminders";
import type { Settings } from "./settings";

export type HydrationHeroState = "running" | "idle" | "off";

export interface HeroModel {
  state: HydrationHeroState;
  /** Only ever non-null when `state === "running"`. */
  remainingMs: number | null;
  /** Held by its own Pause button (not the global pause). */
  paused?: boolean;
}

/** One row entry for a non-hydration timer shown under the hero. */
export interface TimerRowEntry {
  kind: ReminderKind;
  /** "Eye break" | "Pomodoro · Focus" | "Pomodoro · Break" — Pomodoro's label depends on phase. */
  label: string;
  /** Live remaining time while running; the configured length as a preview while idle. */
  displayMs: number;
  running: boolean;
  /** Held by its own Pause button (not the global pause). */
  paused?: boolean;
  /** Only set for Pomodoro — lets the home page tint a break differently from focus. */
  phase?: PomodoroPhase;
  /** Only set for Pomodoro — the current session's finished focus blocks and running time. */
  session?: { cycles: number; elapsedMs: number };
}

export interface TimerRowModel {
  hero: HeroModel;
  secondary: TimerRowEntry[];
}

/** Minimal shape this module needs from a reminder snapshot — kept local so core/ has no dependency on ipc.ts. */
export interface ReminderRemaining {
  kind: ReminderKind;
  remainingMs: number | null;
  paused?: boolean;
}

function isKindEnabled(settings: Settings, kind: Exclude<ReminderKind, "hydration">): boolean {
  return kind === "pomodoro" ? settings.pomodoro.enabled : settings.reminders[kind].enabled;
}

function pomodoroLabel(phase: PomodoroPhase): string {
  return phase === "focus" ? "Pomodoro · Focus" : "Pomodoro · Break";
}

/**
 * Pure policy for what the home page's timer row should show — no DOM, no
 * IPC, fully unit-testable. Two rules worth calling out:
 *
 * - Hydration switched off is its own hero state ("off"), distinct from
 *   "idle" (enabled but not yet armed) — so the hero can say *why* it isn't
 *   counting instead of looking indistinguishable from "not started yet".
 * - An idle Pomodoro entry always previews Focus at `focusMs`, never the
 *   persisted phase. Start unconditionally resets the phase to focus (see
 *   main.ts), so previewing a restored break phase would advertise a
 *   duration Start will not actually deliver.
 */
export function timerRowModel(
  settings: Settings,
  pomodoroState: PomodoroState,
  snapshot: readonly ReminderRemaining[],
): TimerRowModel {
  const remainingOf = (kind: ReminderKind) => snapshot.find((r) => r.kind === kind)?.remainingMs ?? null;
  // Only present when true, so an unpaused entry reads exactly as before.
  const pausedOf = (kind: ReminderKind): { paused?: true } =>
    snapshot.find((r) => r.kind === kind && r.remainingMs !== null)?.paused === true ? { paused: true } : {};

  const hydrationRemaining = remainingOf("hydration");
  const hero: HeroModel = !settings.reminders.hydration.enabled
    ? { state: "off", remainingMs: null }
    : hydrationRemaining === null
      ? { state: "idle", remainingMs: null }
      : { state: "running", remainingMs: hydrationRemaining, ...pausedOf("hydration") };

  const secondary: TimerRowEntry[] = REMINDER_KINDS.filter(
    (k): k is Exclude<ReminderKind, "hydration"> => k !== "hydration",
  )
    .filter((kind) => isKindEnabled(settings, kind))
    .map((kind) => {
      const remainingMs = remainingOf(kind);
      const running = remainingMs !== null;

      if (kind === "pomodoro") {
        const phase: PomodoroPhase = running ? pomodoroState.phase : "focus";
        const displayMs = remainingMs !== null ? remainingMs : settings.pomodoro.focusMs;
        const session = { cycles: pomodoroState.sessionCycles, elapsedMs: pomodoroState.sessionElapsedMs };
        return { kind, label: pomodoroLabel(phase), displayMs, running, ...pausedOf(kind), phase, session };
      }

      const displayMs = remainingMs !== null ? remainingMs : settings.reminders[kind].intervalMs;
      return { kind, label: REMINDER_LABELS[kind], displayMs, running, ...pausedOf(kind) };
    });

  return { hero, secondary };
}
