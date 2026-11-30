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
}

/**
 * The two buttons under the selected box. Counting → Reset + Pause. Otherwise
 * → Start + On/Off, with Start greyed out while the reminder is off. A global
 * pause (the tray's "Pause all", or a sleep) reads as Resume on any counting
 * box, since that's what's holding it.
 */
export function boxControls(state: BoxState, paused: boolean, globalPause: boolean): BoxControls {
  if (state === "running") {
    return {
      primary: "reset",
      primaryDisabled: false,
      secondary: "pause",
      pauseLabel: paused || globalPause ? "Resume" : "Pause",
      on: true,
    };
  }
  return {
    primary: "start",
    primaryDisabled: state === "off",
    secondary: "toggle",
    pauseLabel: "Pause",
    on: state !== "off",
  };
}
