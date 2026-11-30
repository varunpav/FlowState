import { describe, expect, it } from "vitest";
import { boxControls } from "./boxControls";

describe("boxControls", () => {
  it("off: a greyed-out Start and the switch showing Off", () => {
    expect(boxControls("off", false, false)).toMatchObject({
      primary: "start",
      primaryDisabled: true,
      secondary: "toggle",
      on: false,
    });
  });

  it("on but not counting: Start and the switch showing On", () => {
    expect(boxControls("idle", false, false)).toMatchObject({
      primary: "start",
      primaryDisabled: false,
      secondary: "toggle",
      on: true,
    });
  });

  it("counting: Reset and Pause, which reads Resume while held", () => {
    expect(boxControls("running", false, false)).toMatchObject({
      primary: "reset",
      secondary: "pause",
      pauseLabel: "Pause",
    });
    expect(boxControls("running", true, false).pauseLabel).toBe("Resume");
  });

  it("a global pause reads as Resume on a counting box only", () => {
    expect(boxControls("running", false, true).pauseLabel).toBe("Resume");
    expect(boxControls("idle", false, true).secondary).toBe("toggle");
  });
});

describe("boxControls skip", () => {
  it("is usable on a counting phased box, paused or not", () => {
    expect(boxControls("running", false, false, true).skip).toBe("enabled");
    expect(boxControls("running", true, false, true).skip).toBe("enabled");
  });

  it("stays in the row, greyed out, when the phased box isn't counting", () => {
    expect(boxControls("idle", false, false, true).skip).toBe("disabled");
    expect(boxControls("off", false, false, true).skip).toBe("disabled");
  });

  it("is never shown on other boxes", () => {
    for (const state of ["off", "idle", "running"] as const) {
      expect(boxControls(state, false, false).skip).toBe("hidden");
    }
  });
});
