/** Where one timer box stands: switched off, on but not counting, or counting (possibly paused). */
export type BoxState = "off" | "idle" | "running";

export interface BoxControls {
  /** Left button: Start while not counting, Reset while counting. */
  primary: "start" | "reset";
  /** Start is greyed out while the reminder is switched off. */
  primaryDisabled: boolean;
  /** Right button: the On/Off switch while not counting, Pause/Resume while counting. */
  secondary: "toggle" | "pause";
  pauseLabel: "Pause" | "Resume";
  /** What the On/Off switch shows. */
  on: boolean;
  /**
   * Skip (end the current phase now). A phased box always shows it, greyed out
   * until there's a phase to skip, so the row doesn't reshuffle on Start/Reset.
   */
  skip: "hidden" | "disabled" | "enabled";
}

/**
 * The two buttons under the selected box. Counting → Reset + Pause. Otherwise
 * → Start + On/Off, with Start greyed out while the reminder is off. A global
 * pause (the tray's "Pause all", or a sleep) reads as Resume on any counting
 * box, since that's what's holding it. A `phased` box (Pomodoro) also has a
 * Skip, usable while counting.
 */
export function boxControls(state: BoxState, paused: boolean, globalPause: boolean, phased = false): BoxControls {
  if (state === "running") {
    return {
      primary: "reset",
      primaryDisabled: false,
      secondary: "pause",
      pauseLabel: paused || globalPause ? "Resume" : "Pause",
      on: true,
      skip: phased ? "enabled" : "hidden",
    };
  }
  return {
    primary: "start",
    primaryDisabled: state === "off",
    secondary: "toggle",
    pauseLabel: "Pause",
    on: state !== "off",
    skip: phased ? "disabled" : "hidden",
  };
}
