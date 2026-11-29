import { describe, expect, it } from "vitest";
import { addDays, dayKeyOf } from "./waterLog";
import {
  addTodo,
  clearCompleted,
  dueLabel,
  dueStatus,
  editTodo,
  normalizeTodos,
  quickDue,
  removeTodo,
  setDue,
  sortTodos,
  toggleTodo,
  type Todo,
} from "./todos";

// Everything is relative to the real current day, so these hold whenever the
// suite runs — no hand-picked calendar dates.
const TODAY = dayKeyOf(Date.now(), -new Date().getTimezoneOffset());
const YEAR = Number(TODAY.slice(0, 4));
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const weekday = (dayKey: string) => new Date(`${dayKey}T00:00:00Z`).getUTCDay();
const shortDate = (dayKey: string) => {
  const [y, m, d] = dayKey.split("-").map(Number) as [number, number, number];
  return y === YEAR ? `${MONTHS[m - 1]} ${d}` : `${MONTHS[m - 1]} ${d}, ${y}`;
};
/** The next 7 days starting today: covers every weekday whatever today is. */
const thisWeek = Array.from({ length: 7 }, (_, i) => addDays(TODAY, i));

function todo(id: string, overrides: Partial<Todo> = {}): Todo {
  return { id, text: id, done: false, due: null, createdMs: 0, ...overrides };
}

describe("editing the list", () => {
  it("adds a trimmed task and ignores blank text", () => {
    const list = addTodo([], "  Write report  ", TODAY, 5, "a");
    expect(list).toEqual([{ id: "a", text: "Write report", done: false, due: TODAY, createdMs: 5 }]);
    expect(addTodo(list, "   ", null, 6, "b")).toHaveLength(1);
  });

  it("toggles, edits, re-dates and removes by id without touching others", () => {
    let list = [todo("a"), todo("b")];
    list = toggleTodo(list, "a");
    expect(list.map((t) => t.done)).toEqual([true, false]);
    list = editTodo(list, "b", " New ");
    expect(list[1]?.text).toBe("New");
    list = setDue(list, "b", TODAY);
    expect(list[1]?.due).toBe(TODAY);
    expect(removeTodo(list, "a").map((t) => t.id)).toEqual(["b"]);
  });

  it("deletes a task whose text is edited to blank", () => {
    expect(editTodo([todo("a")], "a", "  ")).toEqual([]);
  });

  it("clears only the completed tasks", () => {
    expect(clearCompleted([todo("a", { done: true }), todo("b")]).map((t) => t.id)).toEqual(["b"]);
  });
});

describe("sortTodos", () => {
  it("puts open tasks first, soonest due first, undated last, then oldest first", () => {
    const sorted = sortTodos([
      todo("done", { done: true, due: addDays(TODAY, -30) }),
      todo("undated-new", { createdMs: 2 }),
      todo("later", { due: addDays(TODAY, 12) }),
      todo("undated-old", { createdMs: 1 }),
      todo("soon", { due: TODAY }),
    ]);
    expect(sorted.map((t) => t.id)).toEqual(["soon", "later", "undated-old", "undated-new", "done"]);
  });
});

describe("due labels and status", () => {
  it("reads today, tomorrow and yesterday by name", () => {
    expect([dueLabel(null, TODAY), dueStatus(null, TODAY)]).toEqual(["No date", "none"]);
    expect([dueLabel(TODAY, TODAY), dueStatus(TODAY, TODAY)]).toEqual(["Today", "today"]);
    const tomorrow = addDays(TODAY, 1);
    expect([dueLabel(tomorrow, TODAY), dueStatus(tomorrow, TODAY)]).toEqual(["Tomorrow", "soon"]);
    const yesterday = addDays(TODAY, -1);
    expect([dueLabel(yesterday, TODAY), dueStatus(yesterday, TODAY)]).toEqual(["Overdue · Yesterday", "overdue"]);
  });

  it("names the weekday for the rest of this week, then switches to a date", () => {
    for (let days = 2; days <= 6; days++) {
      const due = addDays(TODAY, days);
      expect(dueLabel(due, TODAY)).toBe(WEEKDAYS[weekday(due)]);
      expect(dueStatus(due, TODAY)).toBe("soon");
    }
    const nextWeek = addDays(TODAY, 7);
    expect(dueLabel(nextWeek, TODAY)).toBe(shortDate(nextWeek));
    expect(dueStatus(nextWeek, TODAY)).toBe("later");
  });

  it("dates anything further overdue, adding the year only when it differs", () => {
    const lastWeek = addDays(TODAY, -3);
    expect(dueLabel(lastWeek, TODAY)).toBe(`Overdue · ${shortDate(lastWeek)}`);
    const nextYear = `${YEAR + 1}-03-04`;
    expect(dueLabel(nextYear, TODAY)).toBe(`Mar 4, ${YEAR + 1}`);
  });

  it("counts across a year boundary", () => {
    const newYearsEve = `${YEAR}-12-31`;
    const newYearsDay = `${YEAR + 1}-01-01`;
    expect(dueLabel(newYearsDay, newYearsEve)).toBe("Tomorrow");
    expect(dueStatus(newYearsEve, newYearsDay)).toBe("overdue");
  });
});

describe("quickDue", () => {
  it("today, tomorrow and no date", () => {
    expect(quickDue("today", TODAY)).toBe(TODAY);
    expect(quickDue("tomorrow", TODAY)).toBe(addDays(TODAY, 1));
    expect(quickDue("none", TODAY)).toBeNull();
  });

  it.each(thisWeek)("from %s, 'this weekend' is today on a weekend, else the coming Saturday", (day) => {
    const due = quickDue("weekend", day)!;
    if (weekday(day) === 6 || weekday(day) === 0) {
      expect(due).toBe(day);
    } else {
      expect(weekday(due)).toBe(6);
      expect(due > day && due <= addDays(day, 6)).toBe(true);
    }
  });

  it.each(thisWeek)("from %s, 'next week' is the coming Monday, never today", (day) => {
    const due = quickDue("nextWeek", day)!;
    expect(weekday(due)).toBe(1);
    expect(due > day && due <= addDays(day, 7)).toBe(true);
  });
});

describe("normalizeTodos", () => {
  it("keeps valid entries and drops junk", () => {
    const raw = [
      { id: "a", text: " ok ", done: true, due: TODAY, createdMs: 3 },
      { id: "b", text: "bad date", due: "tomorrow" },
      { id: "a", text: "duplicate id" },
      { id: "c", text: "   " },
      { text: "no id" },
      null,
      "string",
    ];
    expect(normalizeTodos(raw)).toEqual([
      { id: "a", text: "ok", done: true, due: TODAY, createdMs: 3 },
      { id: "b", text: "bad date", done: false, due: null, createdMs: 0 },
    ]);
  });

  it("returns an empty list for anything that isn't an array", () => {
    expect(normalizeTodos(undefined)).toEqual([]);
    expect(normalizeTodos({ a: 1 })).toEqual([]);
  });
});
