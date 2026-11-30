import { INACTIVITY_THRESHOLD_SECONDS } from "./idlePolicy";
import { ALERT_STYLES, type AlertStyle } from "./reminders";

export interface ReminderSettings {
  enabled: boolean;
  intervalMs: number;
  alertStyle: AlertStyle;
}

export interface PomodoroSettings {
  enabled: boolean;
  focusMs: number;
  /** The short break — offered on the takeover alongside `longBreakMs` whenever a focus session ends. */
  breakMs: number;
  longBreakMs: number;
  alertStyle: AlertStyle;
}

export interface WaterSettings {
  bottleOz: number;
  dailyGoalOz: number;
}

export interface IdlePauseSettings {
  /** False = never pause for inactivity — the "watching a movie" escape hatch. */
  enabled: boolean;
  thresholdSeconds: number;
}

export interface CvSettings {
  /** Off by default — see cv/README.md for setup. Gates the hydration takeover's camera pane. */
  enabled: boolean;
}

export interface RemindersSettings {
  hydration: ReminderSettings;
  eyeBreak: ReminderSettings;
  standUp: ReminderSettings;
}

export interface Settings {
  reminders: RemindersSettings;
  /** Separate from `reminders`: it has no single interval, it alternates focus/break. */
  pomodoro: PomodoroSettings;
  water: WaterSettings;
  idlePause: IdlePauseSettings;
  cv: CvSettings;
  snoozeMs: number;
  maxSnoozes: number;
  volume: number;
  /** Pause any playing music/video while a takeover is up so the chime is audible; resumed on dismiss. */
  pauseMediaDuringAlerts: boolean;
  startWithWindows: boolean;
}

export type ParseSettingsResult = { ok: true; value: Settings } | { ok: false; issues: string[] };

export const DEFAULT_SETTINGS: Settings = {
  reminders: {
    hydration: { enabled: true, intervalMs: 2 * 60 * 60 * 1000, alertStyle: "takeover" },
    eyeBreak: { enabled: false, intervalMs: 20 * 60 * 1000, alertStyle: "notify" },
    standUp: { enabled: false, intervalMs: 60 * 60 * 1000, alertStyle: "notify" },
  },
  pomodoro: {
    enabled: false,
    focusMs: 25 * 60 * 1000,
    breakMs: 5 * 60 * 1000,
    longBreakMs: 15 * 60 * 1000,
    alertStyle: "takeover",
  },
  water: { bottleOz: 24, dailyGoalOz: 128 },
  idlePause: { enabled: true, thresholdSeconds: INACTIVITY_THRESHOLD_SECONDS },
  cv: { enabled: false },
  snoozeMs: 15 * 60 * 1000,
  maxSnoozes: 3,
  volume: 0.7,
  pauseMediaDuringAlerts: true,
  startWithWindows: false,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Recursively fills in whatever `raw` is missing from `DEFAULT_SETTINGS`,
 * called before `parseSettings`. Without this, a stored settings.json
 * missing any newly-added field (schema growth, or a v1-shaped flat file)
 * fails validation as a whole and `settingsStore.loadSettings` silently
 * resets EVERY setting to defaults — not just the missing one.
 *
 * Only fills in values that are `undefined` (the key is genuinely absent).
 * A present-but-wrong-typed value is passed through unchanged so
 * `parseSettings` can report exactly what's wrong with it — this function
 * only prevents "absent" from masquerading as "invalid".
 */
export function withDefaults(raw: unknown): unknown {
  return mergeDefaults(raw, DEFAULT_SETTINGS);
}

function mergeDefaults(raw: unknown, defaults: unknown): unknown {
  if (raw === undefined) return defaults;
  if (!isPlainObject(defaults) || !isPlainObject(raw)) return raw;

  const merged: Record<string, unknown> = { ...raw };
  for (const key of Object.keys(defaults)) {
    merged[key] = mergeDefaults(raw[key], defaults[key]);
  }
  return merged;
}

function joinPath(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

interface NumberBounds {
  min?: number;
  max?: number;
  integer?: boolean;
}

function num(
  obj: Record<string, unknown>,
  path: string,
  key: string,
  issues: string[],
  bounds: NumberBounds = {},
): number | undefined {
  const value = obj[key];
  const fullPath = joinPath(path, key);
  if (typeof value !== "number" || Number.isNaN(value)) {
    issues.push(`${fullPath} must be a number`);
    return undefined;
  }
  if (bounds.integer === true && !Number.isInteger(value)) {
    issues.push(`${fullPath} must be an integer`);
    return undefined;
  }
  if (bounds.min !== undefined && value < bounds.min) {
    issues.push(`${fullPath} must be >= ${bounds.min}`);
    return undefined;
  }
  if (bounds.max !== undefined && value > bounds.max) {
    issues.push(`${fullPath} must be <= ${bounds.max}`);
    return undefined;
  }
  return value;
}

function bool(obj: Record<string, unknown>, path: string, key: string, issues: string[]): boolean | undefined {
  const value = obj[key];
  const fullPath = joinPath(path, key);
  if (typeof value !== "boolean") {
    issues.push(`${fullPath} must be a boolean`);
    return undefined;
  }
  return value;
}

function oneOf<T extends string>(
  obj: Record<string, unknown>,
  path: string,
  key: string,
  options: readonly T[],
  issues: string[],
): T | undefined {
  const value = obj[key];
  const fullPath = joinPath(path, key);
  if (typeof value !== "string" || !(options as readonly string[]).includes(value)) {
    issues.push(`${fullPath} must be one of: ${options.join(", ")}`);
    return undefined;
  }
  return value as T;
}

function child(
  obj: Record<string, unknown>,
  path: string,
  key: string,
  issues: string[],
): Record<string, unknown> | undefined {
  const value = obj[key];
  const fullPath = joinPath(path, key);
  if (!isPlainObject(value)) {
    issues.push(`${fullPath} must be an object`);
    return undefined;
  }
  return value;
}

function parseReminder(
  remindersObj: Record<string, unknown>,
  remindersPath: string,
  key: string,
  issues: string[],
): ReminderSettings | undefined {
  const raw = child(remindersObj, remindersPath, key, issues);
  if (!raw) return undefined;
  const path = joinPath(remindersPath, key);

  const enabled = bool(raw, path, "enabled", issues);
  const intervalMs = num(raw, path, "intervalMs", issues, { min: 60_000 });
  const alertStyle = oneOf(raw, path, "alertStyle", ALERT_STYLES, issues);
  if (enabled === undefined || intervalMs === undefined || alertStyle === undefined) return undefined;
  return { enabled, intervalMs, alertStyle };
}

function notifyOnly(reminder: ReminderSettings | undefined): ReminderSettings | undefined {
  return reminder && { ...reminder, alertStyle: "notify" };
}

function parsePomodoro(obj: Record<string, unknown>, issues: string[]): PomodoroSettings | undefined {
  const raw = child(obj, "", "pomodoro", issues);
  if (!raw) return undefined;
  const path = "pomodoro";

  const enabled = bool(raw, path, "enabled", issues);
  const focusMs = num(raw, path, "focusMs", issues, { min: 60_000 });
  const breakMs = num(raw, path, "breakMs", issues, { min: 60_000 });
  const longBreakMs = num(raw, path, "longBreakMs", issues, { min: 60_000 });
  const alertStyle = oneOf(raw, path, "alertStyle", ALERT_STYLES, issues);
  if (
    enabled === undefined ||
    focusMs === undefined ||
    breakMs === undefined ||
    longBreakMs === undefined ||
    alertStyle === undefined
  ) {
    return undefined;
  }
  return { enabled, focusMs, breakMs, longBreakMs, alertStyle };
}

function parseWater(obj: Record<string, unknown>, issues: string[]): WaterSettings | undefined {
  const raw = child(obj, "", "water", issues);
  if (!raw) return undefined;
  const path = "water";

  const bottleOz = num(raw, path, "bottleOz", issues, { min: 1 });
  const dailyGoalOz = num(raw, path, "dailyGoalOz", issues, { min: 1 });
  if (bottleOz === undefined || dailyGoalOz === undefined) return undefined;
  return { bottleOz, dailyGoalOz };
}

function parseIdlePause(obj: Record<string, unknown>, issues: string[]): IdlePauseSettings | undefined {
  const raw = child(obj, "", "idlePause", issues);
  if (!raw) return undefined;
  const path = "idlePause";

  const enabled = bool(raw, path, "enabled", issues);
  const thresholdSeconds = num(raw, path, "thresholdSeconds", issues, { min: 5, max: 3600 });
  if (enabled === undefined || thresholdSeconds === undefined) return undefined;
  return { enabled, thresholdSeconds };
}

function parseCv(obj: Record<string, unknown>, issues: string[]): CvSettings | undefined {
  const raw = child(obj, "", "cv", issues);
  if (!raw) return undefined;
  const path = "cv";

  const enabled = bool(raw, path, "enabled", issues);
  if (enabled === undefined) return undefined;
  return { enabled };
}

/**
 * Validated at the boundary where JSON returns from the Rust store, rather
 * than deep inside the scheduling engine — callers get a discriminated union
 * instead of a thrown exception, so malformed persisted settings degrade to
 * a clear issue list instead of crashing the app on startup. Collects every
 * issue in one pass rather than bailing at the first, and issue messages are
 * path-qualified (e.g. "reminders.hydration.intervalMs must be >= 60000") so
 * a validation failure is actionable instead of just "settings are bad".
 */
export function parseSettings(input: unknown): ParseSettingsResult {
  const issues: string[] = [];

  if (!isPlainObject(input)) {
    return { ok: false, issues: ["settings must be an object"] };
  }
  const obj = input;

  const remindersRaw = child(obj, "", "reminders", issues);
  const hydration = remindersRaw ? parseReminder(remindersRaw, "reminders", "hydration", issues) : undefined;
  // Eye break and stand up only ever notify (they have no full-screen alert),
  // whatever an older settings file says.
  const eyeBreak = notifyOnly(remindersRaw ? parseReminder(remindersRaw, "reminders", "eyeBreak", issues) : undefined);
  const standUp = notifyOnly(remindersRaw ? parseReminder(remindersRaw, "reminders", "standUp", issues) : undefined);

  const pomodoro = parsePomodoro(obj, issues);
  const water = parseWater(obj, issues);
  const idlePause = parseIdlePause(obj, issues);
  const cv = parseCv(obj, issues);

  const snoozeMs = num(obj, "", "snoozeMs", issues, { min: 1_000 });
  const maxSnoozes = num(obj, "", "maxSnoozes", issues, { min: 0, integer: true });
  const volume = num(obj, "", "volume", issues, { min: 0, max: 1 });
  const pauseMediaDuringAlerts = bool(obj, "", "pauseMediaDuringAlerts", issues);
  const startWithWindows = bool(obj, "", "startWithWindows", issues);

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    value: {
      reminders: {
        hydration: hydration as ReminderSettings,
        eyeBreak: eyeBreak as ReminderSettings,
        standUp: standUp as ReminderSettings,
      },
      pomodoro: pomodoro as PomodoroSettings,
      water: water as WaterSettings,
      idlePause: idlePause as IdlePauseSettings,
      cv: cv as CvSettings,
      snoozeMs: snoozeMs as number,
      maxSnoozes: maxSnoozes as number,
      volume: volume as number,
      pauseMediaDuringAlerts: pauseMediaDuringAlerts as boolean,
      startWithWindows: startWithWindows as boolean,
    },
  };
}
