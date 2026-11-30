import {
  addTodo,
  clearCompleted,
  dueLabel,
  dueStatus,
  editTodo,
  isDayKey,
  quickDue,
  removeTodo,
  setDue,
  setProgress,
  sortTodos,
  toggleDoing,
  toggleTodo,
  type QuickDue,
  type Todo,
} from "../core/todos";

export interface TodoListElements {
  /** The pane the due menu floats inside (positioned relative to it). */
  paneEl: HTMLElement;
  inputEl: HTMLInputElement;
  addDueBtn: HTMLButtonElement;
  addDueLabelEl: HTMLElement;
  addBtn: HTMLButtonElement;
  /** Holds `[data-due]` chip buttons plus one `input[type=date]`. */
  dueMenuEl: HTMLElement;
  listEl: HTMLElement;
  emptyEl: HTMLElement;
  clearBtn: HTMLButtonElement;
}

export interface TodoListOptions {
  initial: readonly Todo[];
  todayKey: string;
  onChange: (todos: Todo[]) => void;
  now?: () => number;
  newId?: () => string;
}

export interface TodoList {
  setTodayKey(todayKey: string): void;
}

const CHECK_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const PLAY_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z"/></svg>';
const STOP_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
const CALENDAR_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';

/** Arrow keys move progress this much; Page Up/Down twice as far. */
const PROGRESS_STEP = 5;

function defaultId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function doingTagText(percent: number): string {
  return percent > 0 ? `Working on · ${percent}%` : "Working on";
}

/**
 * The Pomodoro pane's to-do list. Owns its own list state; every change is
 * handed to `onChange` for saving. The due menu is shared between the add row
 * and each task's due pill — whichever opened it receives the pick.
 */
export function initTodoList(el: TodoListElements, options: TodoListOptions): TodoList {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? defaultId;
  let todos: Todo[] = [...options.initial];
  let todayKey = options.todayKey;
  let addDue: string | null = null;
  /** Who the open due menu is choosing for: the add row, or a task id. */
  let menuTarget: "add" | string | null = null;
  let editingId: string | null = null;
  /** A task whose progress handle should get focus back after the next render (keyboard edits). */
  let focusProgressFor: string | null = null;

  const dateInput = el.dueMenuEl.querySelector<HTMLInputElement>('input[type="date"]');

  function commit(next: Todo[]) {
    todos = next;
    render();
    options.onChange(todos);
  }

  function renderAddDue() {
    el.addDueLabelEl.textContent = addDue === null ? "Due" : dueLabel(addDue, todayKey);
    el.addDueBtn.dataset["status"] = dueStatus(addDue, todayKey);
  }

  function rowFor(todo: Todo): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "todo-item";
    li.classList.toggle("todo-done", todo.done);
    li.classList.toggle("todo-doing", Boolean(todo.doing));
    li.dataset["id"] = todo.id;

    const check = document.createElement("button");
    check.type = "button";
    check.className = "todo-check";
    check.setAttribute("role", "checkbox");
    check.setAttribute("aria-checked", String(todo.done));
    check.setAttribute("aria-label", todo.done ? `Mark "${todo.text}" not done` : `Mark "${todo.text}" done`);
    check.innerHTML = CHECK_SVG;
    check.addEventListener("click", () => commit(toggleTodo(todos, todo.id)));

    let textEl: HTMLElement;
    if (editingId === todo.id) {
      const input = document.createElement("input");
      input.className = "todo-edit";
      input.value = todo.text;
      input.setAttribute("aria-label", "Edit task");
      let finished = false;
      const finish = (save: boolean) => {
        if (finished) return;
        finished = true;
        editingId = null;
        if (save && input.value.trim() !== todo.text) commit(editTodo(todos, todo.id, input.value));
        else render();
      };
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") finish(true);
        if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
      textEl = input;
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
    } else {
      textEl = document.createElement("span");
      textEl.className = "todo-text";
      textEl.title = "Double-click to edit";
      if (todo.doing) {
        const tag = document.createElement("span");
        tag.className = "todo-doing-tag";
        tag.textContent = doingTagText(todo.progress ?? 0);
        textEl.append(tag);
      }
      textEl.append(todo.text);
      textEl.addEventListener("dblclick", () => {
        editingId = todo.id;
        render();
      });
    }

    // Play starts working on this task; on the current task it's a stop button.
    const doing = document.createElement("button");
    doing.type = "button";
    doing.className = "todo-start";
    doing.hidden = todo.done;
    doing.innerHTML = todo.doing ? STOP_SVG : PLAY_SVG;
    doing.setAttribute("aria-pressed", String(Boolean(todo.doing)));
    doing.setAttribute("aria-label", todo.doing ? `Stop working on "${todo.text}"` : `Work on "${todo.text}"`);
    doing.title = todo.doing ? "Stop working on this" : "Work on this now";
    doing.addEventListener("click", () => commit(toggleDoing(todos, todo.id)));

    const due = document.createElement("button");
    due.type = "button";
    due.className = "todo-due";
    due.dataset["status"] = dueStatus(todo.due, todayKey);
    due.innerHTML = CALENDAR_SVG;
    const dueText = document.createElement("span");
    dueText.textContent = todo.due === null ? "" : dueLabel(todo.due, todayKey);
    due.append(dueText);
    due.setAttribute("aria-label", todo.due === null ? "Set a due date" : `Due ${dueLabel(todo.due, todayKey)}`);
    due.addEventListener("click", (event) => {
      event.stopPropagation();
      openMenu(todo.id, due, todo.due);
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "todo-remove";
    remove.setAttribute("aria-label", `Delete "${todo.text}"`);
    remove.textContent = "×";
    remove.addEventListener("click", () => commit(removeTodo(todos, todo.id)));

    li.append(check, textEl, doing, due, remove);
    if (todo.doing) li.append(progressHandle(li, todo));
    return li;
  }

  /**
   * The slim grip at the edge of the working task's progress shading. Dragging
   * only repaints this row (a render would rebuild it and lose the drag); the
   * value is saved once, on release.
   */
  function progressHandle(li: HTMLLIElement, todo: Todo): HTMLElement {
    let shown = todo.progress ?? 0;
    const handle = document.createElement("div");
    handle.className = "todo-progress-handle";
    handle.tabIndex = 0;
    handle.setAttribute("role", "slider");
    handle.setAttribute("aria-label", `Progress on "${todo.text}"`);
    handle.setAttribute("aria-valuemin", "0");
    handle.setAttribute("aria-valuemax", "100");

    function paint(percent: number) {
      shown = percent;
      li.style.setProperty("--progress", `${percent}%`);
      // Above 0 the grip hides and the shading's edge itself is what you drag.
      li.classList.toggle("todo-has-progress", percent > 0);
      handle.setAttribute("aria-valuenow", String(percent));
      handle.setAttribute("aria-valuetext", `${percent}%`);
      handle.title = `${percent}% done · drag to change`;
      const tag = li.querySelector(".todo-doing-tag");
      if (tag) tag.textContent = doingTagText(percent);
    }

    /** Saving rebuilds the row; a focused grip gets focus back on the new one. */
    function save(percent: number) {
      if (percent === (todo.progress ?? 0)) return;
      if (document.activeElement === handle) focusProgressFor = todo.id;
      commit(setProgress(todos, todo.id, percent));
      focusProgressFor = null;
    }

    function percentAt(clientX: number): number {
      const box = li.getBoundingClientRect();
      if (box.width <= 0) return shown;
      return Math.round(Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * 100);
    }

    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      handle.setPointerCapture?.(event.pointerId);
      handle.focus();
      li.classList.add("todo-dragging");
      paint(percentAt(event.clientX));
    });
    handle.addEventListener("pointermove", (event) => {
      if (li.classList.contains("todo-dragging")) paint(percentAt(event.clientX));
    });
    const release = () => {
      if (!li.classList.contains("todo-dragging")) return;
      li.classList.remove("todo-dragging");
      save(shown);
    };
    handle.addEventListener("pointerup", release);
    handle.addEventListener("pointercancel", release);
    handle.addEventListener("lostpointercapture", release);
    // Nothing under the handle should treat the press as its own.
    handle.addEventListener("click", (event) => event.stopPropagation());
    handle.addEventListener("dblclick", (event) => event.stopPropagation());

    handle.addEventListener("keydown", (event) => {
      const next =
        event.key === "ArrowRight" || event.key === "ArrowUp"
          ? shown + PROGRESS_STEP
          : event.key === "ArrowLeft" || event.key === "ArrowDown"
            ? shown - PROGRESS_STEP
            : event.key === "PageUp"
              ? shown + PROGRESS_STEP * 2
              : event.key === "PageDown"
                ? shown - PROGRESS_STEP * 2
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? 100
                    : null;
      if (next === null) return;
      event.preventDefault();
      const value = Math.min(100, Math.max(0, next));
      paint(value);
      save(value);
    });

    paint(shown);
    return handle;
  }

  function render() {
    el.listEl.replaceChildren(...sortTodos(todos).map(rowFor));
    if (focusProgressFor !== null) {
      el.listEl.querySelector<HTMLElement>(`li[data-id="${CSS.escape(focusProgressFor)}"] .todo-progress-handle`)?.focus();
    }
    el.emptyEl.hidden = todos.length > 0;
    el.clearBtn.hidden = !todos.some((t) => t.done);
    renderAddDue();
  }

  function openMenu(target: "add" | string, anchor: HTMLElement, current: string | null) {
    if (menuTarget === target && !el.dueMenuEl.hidden) {
      closeMenu();
      return;
    }
    menuTarget = target;
    if (dateInput) dateInput.value = current ?? "";
    el.dueMenuEl.hidden = false;
    // Float just under whatever opened it, kept inside the pane.
    const pane = el.paneEl.getBoundingClientRect();
    const box = anchor.getBoundingClientRect();
    el.dueMenuEl.style.top = `${box.bottom - pane.top + el.paneEl.scrollTop + 6}px`;
    const menuWidth = el.dueMenuEl.offsetWidth || 0;
    const left = Math.min(box.left - pane.left, Math.max(0, pane.width - menuWidth));
    el.dueMenuEl.style.left = `${Math.max(0, left)}px`;
  }

  function closeMenu() {
    menuTarget = null;
    el.dueMenuEl.hidden = true;
  }

  function pick(due: string | null) {
    if (menuTarget === "add") {
      addDue = due;
      renderAddDue();
      el.inputEl.focus();
    } else if (menuTarget !== null) {
      commit(setDue(todos, menuTarget, due));
    }
    closeMenu();
  }

  function add() {
    const text = el.inputEl.value;
    if (!text.trim()) return;
    el.inputEl.value = "";
    const due = addDue;
    addDue = null;
    commit(addTodo(todos, text, due, now(), newId()));
  }

  el.inputEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter") add();
  });
  el.addBtn.addEventListener("click", add);
  el.addDueBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    openMenu("add", el.addDueBtn, addDue);
  });
  el.clearBtn.addEventListener("click", () => commit(clearCompleted(todos)));

  el.dueMenuEl.querySelectorAll<HTMLButtonElement>("[data-due]").forEach((chip) => {
    chip.addEventListener("click", () => pick(quickDue(chip.dataset["due"] as QuickDue, todayKey)));
  });
  // The sixth chip opens the browser's own calendar; the date input itself stays out of sight.
  el.dueMenuEl.querySelector<HTMLButtonElement>("[data-pick-date]")?.addEventListener("click", () => {
    if (!dateInput) return;
    try {
      dateInput.showPicker();
    } catch {
      dateInput.focus();
    }
  });
  dateInput?.addEventListener("change", () => {
    if (isDayKey(dateInput.value)) pick(dateInput.value);
  });
  el.dueMenuEl.addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", () => {
    if (!el.dueMenuEl.hidden) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !el.dueMenuEl.hidden) {
      event.preventDefault();
      closeMenu();
    }
  });

  closeMenu();
  render();

  return {
    setTodayKey(next: string) {
      if (next === todayKey) return;
      todayKey = next;
      render();
    },
  };
}
