// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { Todo } from "../core/todos";
import { addDays, dayKeyOf } from "../core/waterLog";
import { initTodoList, type TodoListElements } from "./todoList";

// The real current day, so these hold whenever the suite runs.
const TODAY = dayKeyOf(Date.now(), -new Date().getTimezoneOffset());

function setup(initial: Todo[] = []) {
  const paneEl = document.createElement("section");
  const dueMenuEl = document.createElement("div");
  for (const due of ["today", "tomorrow", "weekend", "nextWeek", "none"]) {
    const chip = document.createElement("button");
    chip.dataset["due"] = due;
    dueMenuEl.append(chip);
  }
  const calendarBtn = document.createElement("button");
  calendarBtn.dataset["pickDate"] = "";
  const dateInput = document.createElement("input");
  dateInput.type = "date";
  dueMenuEl.append(calendarBtn, dateInput);
  const el: TodoListElements = {
    paneEl,
    inputEl: document.createElement("input"),
    addDueBtn: document.createElement("button"),
    addDueLabelEl: document.createElement("span"),
    addBtn: document.createElement("button"),
    dueMenuEl,
    listEl: document.createElement("ul"),
    emptyEl: document.createElement("p"),
    clearBtn: document.createElement("button"),
  };
  paneEl.append(el.inputEl, el.addDueBtn, el.addBtn, dueMenuEl, el.listEl, el.emptyEl, el.clearBtn);
  document.body.replaceChildren(paneEl);
  let n = 0;
  const onChange = vi.fn();
  initTodoList(el, { initial, todayKey: TODAY, onChange, now: () => ++n, newId: () => `id${n}` });
  const chip = (due: string) => dueMenuEl.querySelector<HTMLButtonElement>(`[data-due="${due}"]`)!;
  const rows = () => Array.from(el.listEl.querySelectorAll("li"));
  const texts = () => rows().map((r) => r.querySelector(".todo-text")?.textContent);
  return { el, onChange, chip, calendarBtn, dateInput, rows, texts };
}

function type(input: HTMLInputElement, text: string) {
  input.value = text;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
}

describe("initTodoList", () => {
  it("shows the empty state, then adds a task on Enter and saves it", () => {
    const { el, onChange, texts } = setup();
    expect(el.emptyEl.hidden).toBe(false);
    type(el.inputEl, "Write report");
    expect(texts()).toEqual(["Write report"]);
    expect(el.inputEl.value).toBe("");
    expect(el.emptyEl.hidden).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ text: "Write report", due: null })]);
  });

  it("gives a new task the quick-picked due date, then resets the picker", () => {
    const { el, onChange, chip, rows } = setup();
    el.addDueBtn.click();
    expect(el.dueMenuEl.hidden).toBe(false);
    chip("tomorrow").click();
    expect(el.dueMenuEl.hidden).toBe(true);
    expect(el.addDueLabelEl.textContent).toBe("Tomorrow");

    type(el.inputEl, "Email");
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ due: addDays(TODAY, 1) })]);
    expect(rows()[0]?.querySelector(".todo-due")?.textContent).toBe("Tomorrow");
    expect(el.addDueLabelEl.textContent).toBe("Due");
  });

  it("re-dates an existing task from its due pill, including a calendar pick", () => {
    const { onChange, rows, dateInput } = setup([
      { id: "a", text: "A", done: false, due: null, createdMs: 0 },
    ]);
    rows()[0]!.querySelector<HTMLButtonElement>(".todo-due")!.click();
    dateInput.value = addDays(TODAY, 26);
    dateInput.dispatchEvent(new Event("change"));
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ id: "a", due: addDays(TODAY, 26) })]);
  });

  it("checking a task off moves it below the open ones and offers Clear completed", () => {
    const { el, texts, rows } = setup([
      { id: "a", text: "A", done: false, due: null, createdMs: 1 },
      { id: "b", text: "B", done: false, due: null, createdMs: 2 },
    ]);
    expect(el.clearBtn.hidden).toBe(true);
    rows()[0]!.querySelector<HTMLButtonElement>(".todo-check")!.click();
    expect(texts()).toEqual(["B", "A"]);
    expect(rows()[1]?.classList.contains("todo-done")).toBe(true);
    expect(el.clearBtn.hidden).toBe(false);

    el.clearBtn.click();
    expect(texts()).toEqual(["B"]);
  });

  it("edits a task inline on double-click; Escape cancels and Enter saves", () => {
    const { onChange, rows, texts } = setup([{ id: "a", text: "Old", done: false, due: null, createdMs: 0 }]);
    rows()[0]!.querySelector(".todo-text")!.dispatchEvent(new MouseEvent("dblclick"));
    let edit = rows()[0]!.querySelector<HTMLInputElement>(".todo-edit")!;
    edit.value = "Changed";
    edit.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(texts()).toEqual(["Old"]);
    expect(onChange).not.toHaveBeenCalled();

    rows()[0]!.querySelector(".todo-text")!.dispatchEvent(new MouseEvent("dblclick"));
    edit = rows()[0]!.querySelector<HTMLInputElement>(".todo-edit")!;
    edit.value = "New";
    edit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(texts()).toEqual(["New"]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("marks a task as the one being worked on, pinned and tagged at the top", () => {
    const { onChange, rows, texts } = setup([
      { id: "a", text: "A", done: false, due: null, createdMs: 1 },
      { id: "b", text: "B", done: false, due: null, createdMs: 2 },
    ]);
    rows()[1]!.querySelector<HTMLButtonElement>(".todo-start")!.click();
    expect(rows()[0]?.classList.contains("todo-doing")).toBe(true);
    expect(rows()[0]?.querySelector(".todo-doing-tag")?.textContent).toBe("Working on");
    expect(texts()[0]).toContain("B");
    expect(onChange).toHaveBeenLastCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: "b", doing: true })]),
    );

    // Pressing it again (now a stop button) clears it.
    rows()[0]!.querySelector<HTMLButtonElement>(".todo-start")!.click();
    expect(rows().some((r) => r.classList.contains("todo-doing"))).toBe(false);
  });

  it("deletes a task", () => {
    const { onChange, rows } = setup([{ id: "a", text: "A", done: false, due: null, createdMs: 0 }]);
    rows()[0]!.querySelector<HTMLButtonElement>(".todo-remove")!.click();
    expect(rows()).toHaveLength(0);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("opens the calendar from the sixth chip", () => {
    const { el, calendarBtn, dateInput } = setup();
    const showPicker = vi.fn();
    dateInput.showPicker = showPicker;
    el.addDueBtn.click();
    calendarBtn.click();
    expect(showPicker).toHaveBeenCalledTimes(1);
    expect(el.dueMenuEl.hidden).toBe(false);
  });

  it("closes the due menu on an outside click or Escape", () => {
    const { el } = setup();
    el.addDueBtn.click();
    document.body.click();
    expect(el.dueMenuEl.hidden).toBe(true);
    el.addDueBtn.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(el.dueMenuEl.hidden).toBe(true);
  });
});
