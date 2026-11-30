// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimerRowModel } from "../core/timerRow";
import { initMiniPlayer, type MiniPlayerElements, type MiniPlayerOptions } from "./miniPlayer";

function fixture(overrides: Partial<MiniPlayerOptions> = {}) {
  const el: MiniPlayerElements = {
    rootEl: document.createElement("section"),
    openBtn: document.createElement("button"),
    expandBtn: document.createElement("button"),
    labelEl: document.createElement("p"),
    countdownEl: document.createElement("p"),
    playBtn: document.createElement("button"),
    mediaEl: document.createElement("div"),
  };
  const options: MiniPlayerOptions = {
    setMiniPlayer: vi.fn().mockResolvedValue(undefined),
    beforeEnable: vi.fn().mockResolvedValue(undefined),
    getSelectedKind: vi.fn(() => "pomodoro" as const),
    onPlayPause: vi.fn(),
    onChange: vi.fn(),
    onRestored: vi.fn(),
    onError: vi.fn(),
    ...overrides,
  };
  return { el, options, mini: initMiniPlayer(el, options) };
}

function model(running: boolean, paused = false): TimerRowModel {
  return {
    hero: { state: "idle", remainingMs: null },
    secondary: [{ kind: "pomodoro", label: "Pomodoro · Break", displayMs: 90_000, running, paused }],
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  document.body.className = "";
});

describe("initMiniPlayer", () => {
  it("starts hidden, opens from its button and closes from expand", async () => {
    const { el, options } = fixture();
    expect(el.rootEl.hidden).toBe(true);
    el.openBtn.click();
    await flush();
    expect(options.beforeEnable).toHaveBeenCalledOnce();
    expect(options.setMiniPlayer).toHaveBeenCalledWith(true);
    expect(el.rootEl.hidden).toBe(false);
    expect(document.body.classList.contains("app-mini")).toBe(true);
    el.expandBtn.click();
    await flush();
    expect(options.setMiniPlayer).toHaveBeenLastCalledWith(false);
    expect(options.onRestored).toHaveBeenCalledExactlyOnceWith("pomodoro");
    expect(document.body.classList.contains("app-mini")).toBe(false);
  });

  it("shows the selected timer, including a render from before it opened", async () => {
    const { el, mini } = fixture();
    mini.render(model(true), false);
    await mini.set(true);
    expect(el.labelEl.textContent).toBe("Pomodoro · Break");
    expect(el.countdownEl.textContent).toBe("1:30");
    expect(el.playBtn.textContent).toBe("Pause");
  });

  it("reads Resume when held, Start when idle, and disables when off", async () => {
    const { el, mini } = fixture();
    await mini.set(true);
    mini.render(model(true, true), false);
    expect(el.playBtn.textContent).toBe("Resume");
    expect(el.labelEl.textContent).toBe("Pomodoro · Break · Paused");
    mini.render(model(true), true);
    expect(el.playBtn.textContent).toBe("Resume");
    mini.render(model(false), false);
    expect(el.playBtn.textContent).toBe("Start");
    expect(el.countdownEl.textContent).toBe("00:00");
    mini.render({ hero: { state: "idle", remainingMs: null }, secondary: [] }, false);
    expect(el.playBtn.disabled).toBe(true);
  });

  it("sends play/pause for the timer it was opened on", async () => {
    const { el, options, mini } = fixture();
    await mini.set(true);
    vi.mocked(options.getSelectedKind).mockReturnValue("hydration");
    el.playBtn.click();
    expect(options.onPlayPause).toHaveBeenCalledWith("pomodoro");
  });

  it("puts the page back if the window can't change", async () => {
    const { el, options, mini } = fixture({ setMiniPlayer: vi.fn().mockRejectedValue(new Error("no")) });
    await mini.set(true);
    expect(mini.isOn()).toBe(false);
    expect(el.rootEl.hidden).toBe(true);
    expect(options.onError).toHaveBeenCalled();
  });
});

describe("initMiniPlayer — media tap feedback", () => {
  it("marks the pressed button, even from its icon, until the animation ends", () => {
    const { el } = fixture();
    const button = document.createElement("button");
    const icon = document.createElement("span");
    button.append(icon);
    el.mediaEl.append(button);
    icon.click();
    expect(button.classList.contains("media-tap")).toBe(true);
    button.dispatchEvent(new Event("animationend", { bubbles: true }));
    expect(button.classList.contains("media-tap")).toBe(false);
  });

  it("leaves a disabled button still", () => {
    const { el } = fixture();
    const button = document.createElement("button");
    button.disabled = true;
    el.mediaEl.append(button);
    button.click();
    expect(button.classList.contains("media-tap")).toBe(false);
  });
});
