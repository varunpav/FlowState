import { addDays } from "./waterLog";

/** One task on the Pomodoro to-do list. `due` is a local day key ("YYYY-MM-DD"), same convention as the water log. */
export interface Todo {
  id: string;
  text: string;
  done: boolean;
  due: string | null;
  createdMs: number;
  /** The one task being worked on right now. At most one task has it; absent otherwise. */
  doing?: true;
  /** How far along the task is, as a whole percent (1-100). Absent means none yet. */
  progress?: number;
}

export type DueStatus = "overdue" | "today" | "soon" | "later" | "none";
export type QuickDue = "today" | "tomorrow" | "weekend" | "nextWeek" | "none";

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Soon" = due within this many days (but not today) — reads as a weekday name rather than a date. */
const SOON_DAYS = 6;

export function isDayKey(value: unknown): value is string {
  return typeof value === "string" && DAY_KEY.test(value);
}

function dayOfWeek(dayKey: string): number {
  return new Date(`${dayKey}T00:00:00Z`).getUTCDay();
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function addTodo(todos: readonly Todo[], text: string, due: string | null, nowMs: number, id: string): Todo[] {
  const trimmed = text.trim();
  if (!trimmed) return [...todos];
  return [...todos, { id, text: trimmed, done: false, due, createdMs: nowMs }];
}

function withoutDoing(todo: Todo): Todo {
  const { doing: _doing, ...rest } = todo;
  return rest;
}

/** Finishing a task also stops working on it. */
export function toggleTodo(todos: readonly Todo[], id: string): Todo[] {
  return todos.map((t) => (t.id === id ? withoutDoing({ ...t, done: !t.done }) : t));
}

/**
 * Marks `id` as the task being worked on (reopening it if it was done), and
 * clears that from every other task. Calling it on the current task stops it.
 */
export function toggleDoing(todos: readonly Todo[], id: string): Todo[] {
  const target = todos.find((t) => t.id === id);
  if (!target) return [...todos];
  const starting = !target.doing;
  return todos.map((t) => {
    if (t.id === id && starting) return { ...t, done: false, doing: true };
    return t.doing ? withoutDoing(t) : t;
  });
}

/** A whole percent from 0 to 100, or null for anything that isn't a number. */
export function clampProgress(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** Sets a task's progress. 0 removes the field, so an untouched task saves as before. */
export function setProgress(todos: readonly Todo[], id: string, percent: number): Todo[] {
  const value = clampProgress(percent) ?? 0;
  return todos.map((t) => {
    if (t.id !== id) return t;
    const { progress: _progress, ...rest } = t;
    return value > 0 ? { ...rest, progress: value } : rest;
  });
}

export function currentTodo(todos: readonly Todo[]): Todo | null {
  return todos.find((t) => t.doing) ?? null;
}

/** An edit to blank text deletes the task, like most to-do apps. */
export function editTodo(todos: readonly Todo[], id: string, text: string): Todo[] {
  const trimmed = text.trim();
  if (!trimmed) return removeTodo(todos, id);
  return todos.map((t) => (t.id === id ? { ...t, text: trimmed } : t));
}

export function setDue(todos: readonly Todo[], id: string, due: string | null): Todo[] {
  return todos.map((t) => (t.id === id ? { ...t, due } : t));
}

export function removeTodo(todos: readonly Todo[], id: string): Todo[] {
  return todos.filter((t) => t.id !== id);
}

export function clearCompleted(todos: readonly Todo[]): Todo[] {
  return todos.filter((t) => !t.done);
}

/** The current task first; open before done; then soonest due first (no date last); then oldest first. */
export function sortTodos(todos: readonly Todo[]): Todo[] {
  return [...todos].sort((a, b) => {
    if (Boolean(a.doing) !== Boolean(b.doing)) return a.doing ? -1 : 1;
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (a.due !== b.due) {
      if (a.due === null) return 1;
      if (b.due === null) return -1;
      return a.due < b.due ? -1 : 1;
    }
    return a.createdMs - b.createdMs;
  });
}

export function dueStatus(due: string | null, todayKey: string): DueStatus {
  if (due === null) return "none";
  const days = daysBetween(todayKey, due);
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  if (days <= SOON_DAYS) return "soon";
  return "later";
}

function shortDate(dayKey: string, todayKey: string): string {
  const [year, month, day] = dayKey.split("-").map(Number) as [number, number, number];
  const base = `${MONTHS[month - 1]} ${day}`;
  return year === Number(todayKey.slice(0, 4)) ? base : `${base}, ${year}`;
}

export function dueLabel(due: string | null, todayKey: string): string {
  if (due === null) return "No date";
  const days = daysBetween(todayKey, due);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Overdue · Yesterday";
  if (days < 0) return `Overdue · ${shortDate(due, todayKey)}`;
  if (days <= SOON_DAYS) return WEEKDAYS[dayOfWeek(due)] as string;
  return shortDate(due, todayKey);
}

/**
 * The quick picker's chips. "This weekend" is the coming Saturday (today if
 * it's already Saturday or Sunday); "Next week" is the coming Monday.
 */
export function quickDue(choice: QuickDue, todayKey: string): string | null {
  const dow = dayOfWeek(todayKey);
  switch (choice) {
    case "today":
      return todayKey;
    case "tomorrow":
      return addDays(todayKey, 1);
    case "weekend":
      return dow === 6 || dow === 0 ? todayKey : addDays(todayKey, 6 - dow);
    case "nextWeek":
      return addDays(todayKey, ((8 - dow) % 7) || 7);
    case "none":
      return null;
  }
}

/** Best-effort, never throws: drops anything malformed so a bad entry can't block startup. */
export function normalizeTodos(raw: unknown): Todo[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Todo[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const { id, text, done, due, createdMs } = r;
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    if (typeof text !== "string" || !text.trim()) continue;
    seen.add(id);
    const todo: Todo = {
      id,
      text: text.trim(),
      done: done === true,
      due: isDayKey(due) ? due : null,
      createdMs: typeof createdMs === "number" && Number.isFinite(createdMs) ? createdMs : 0,
    };
    // Only an open task can be in progress, and only the first one that claims it.
    if (r["doing"] === true && !todo.done && !out.some((t) => t.doing)) todo.doing = true;
    const progress = clampProgress(r["progress"]);
    if (progress) todo.progress = progress;
    out.push(todo);
  }
  return out;
}
