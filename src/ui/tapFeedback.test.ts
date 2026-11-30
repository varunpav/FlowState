// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { initTapFeedback } from "./tapFeedback";

function fixture() {
  const root = document.createElement("div");
  initTapFeedback(root, ".tappable");
  const add = (className = "tappable") => {
    const button = document.createElement("button");
    button.className = className;
    const icon = document.createElement("span");
    button.append(icon);
    root.append(button);
    return { button, icon };
  };
  return { add };
}

const tapped = (el: Element) => el.classList.contains("tapped");

describe("initTapFeedback", () => {
  it("marks a button added later, even when its icon is clicked, until the animation ends", () => {
    const { button, icon } = fixture().add();
    icon.click();
    expect(tapped(button)).toBe(true);
    button.dispatchEvent(new Event("animationend", { bubbles: true }));
    expect(tapped(button)).toBe(false);
  });

  it("clears a cancelled animation, so a re-shown button doesn't replay it", () => {
    const { button } = fixture().add();
    button.click();
    button.dispatchEvent(new Event("animationcancel", { bubbles: true }));
    expect(tapped(button)).toBe(false);
  });

  it("still marks a button whose own handler disables it or stops the event", () => {
    const { button } = fixture().add();
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      button.disabled = true;
    });
    button.click();
    expect(tapped(button)).toBe(true);
  });

  it("leaves disabled and unlisted buttons still", () => {
    const { add } = fixture();
    const disabled = add().button;
    disabled.disabled = true;
    disabled.click();
    const other = add("plain").button;
    other.click();
    expect(tapped(disabled)).toBe(false);
    expect(tapped(other)).toBe(false);
  });
});
