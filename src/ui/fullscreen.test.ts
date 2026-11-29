// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initFullscreenToggle, type FullscreenOptions } from "./fullscreen";

function setup(overrides: Partial<FullscreenOptions> = {}) {
  const buttonEl = document.createElement("button");
  document.body.append(buttonEl);
  const options: FullscreenOptions = {
    setFullscreen: vi.fn().mockResolvedValue(undefined),
    isBlocked: () => false,
    onError: vi.fn(),
    ...overrides,
  };
  const toggle = initFullscreenToggle({ buttonEl }, options);
  return { buttonEl, options, toggle };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const key = (k: string, target: EventTarget = document.body) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

beforeEach(() => {
  document.body.replaceChildren();
  document.body.className = "";
});

describe("initFullscreenToggle", () => {
  it("the button enters full screen, hides the sidebar, and exits again", async () => {
    const { buttonEl, options } = setup();
    buttonEl.click();
    await flush();
    expect(options.setFullscreen).toHaveBeenLastCalledWith(true);
    expect(document.body.classList.contains("app-fullscreen")).toBe(true);
    expect(buttonEl.getAttribute("aria-label")).toBe("Exit full screen");

    buttonEl.click();
    await flush();
    expect(options.setFullscreen).toHaveBeenLastCalledWith(false);
    expect(document.body.classList.contains("app-fullscreen")).toBe(false);
  });

  it("F11 toggles and Esc only exits", async () => {
    const { options, toggle } = setup();
    key("Escape");
    expect(options.setFullscreen).not.toHaveBeenCalled();
    key("F11");
    await flush();
    expect(toggle.isOn()).toBe(true);
    key("Escape");
    await flush();
    expect(toggle.isOn()).toBe(false);
  });

  it("Esc while typing in a field doesn't leave full screen", async () => {
    const { toggle } = setup();
    await toggle.set(true);
    const input = document.createElement("input");
    document.body.append(input);
    key("Escape", input);
    await flush();
    expect(toggle.isOn()).toBe(true);
  });

  it("ignores the keyboard while a takeover is up", () => {
    const { options } = setup({ isBlocked: () => true });
    key("F11");
    expect(options.setFullscreen).not.toHaveBeenCalled();
  });

  it("puts the page back and reports it if the window refuses", async () => {
    const { buttonEl, options } = setup({ setFullscreen: vi.fn().mockRejectedValue(new Error("no")) });
    buttonEl.click();
    await flush();
    expect(document.body.classList.contains("app-fullscreen")).toBe(false);
    expect(options.onError).toHaveBeenCalledTimes(1);
  });
});
