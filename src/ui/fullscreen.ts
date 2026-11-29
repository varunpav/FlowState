export interface FullscreenElements {
  buttonEl: HTMLButtonElement;
}

export interface FullscreenOptions {
  setFullscreen: (enabled: boolean) => Promise<void>;
  /** True while something else (a takeover) owns the screen; keyboard shortcuts stand down. */
  isBlocked: () => boolean;
  onError: (context: string, error: unknown) => void;
}

export interface FullscreenToggle {
  isOn(): boolean;
  set(enabled: boolean): Promise<void>;
}

/**
 * The top-right full-screen button. On: the window goes full screen (no title
 * bar) and `body.app-fullscreen` hides the sidebar. The button, F11 and Esc
 * (exit only) all toggle it. If the window call fails, the page is put back
 * the way it was so the two never disagree.
 */
export function initFullscreenToggle(el: FullscreenElements, options: FullscreenOptions): FullscreenToggle {
  let on = false;

  function paint() {
    document.body.classList.toggle("app-fullscreen", on);
    el.buttonEl.setAttribute("aria-label", on ? "Exit full screen" : "Enter full screen");
    el.buttonEl.title = on ? "Exit full screen (Esc)" : "Full screen (F11)";
    el.buttonEl.setAttribute("aria-pressed", String(on));
  }

  async function set(enabled: boolean) {
    if (enabled === on) return;
    on = enabled;
    paint();
    try {
      await options.setFullscreen(enabled);
    } catch (error) {
      on = !enabled;
      paint();
      options.onError(enabled ? "Entering full screen" : "Leaving full screen", error);
    }
  }

  el.buttonEl.addEventListener("click", () => void set(!on));
  document.addEventListener("keydown", (event) => {
    if (options.isBlocked()) return;
    if (event.key === "F11") {
      event.preventDefault();
      void set(!on);
    } else if (event.key === "Escape" && on) {
      // Only when nothing else on the page wanted the Escape (a menu, an edit).
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      void set(false);
    }
  });

  paint();
  return { isOn: () => on, set };
}
