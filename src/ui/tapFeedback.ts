const TAP_CLASS = "tapped";

/**
 * A desktop has nothing to vibrate, so the "haptic" is visual: a pressed button
 * springs and rings (see `.tapped` in styles.css). A class, since :active is
 * gone too fast to see on a quick click. Delegated from `root`, so buttons
 * rendered later are covered too. Disabled buttons send no click, so they stay
 * still.
 */
export function initTapFeedback(root: HTMLElement, selector: string): void {
  // Capture: runs even if the button's own handler stops the event.
  root.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element).closest<HTMLElement>(selector);
      if (!button) return;
      button.classList.remove(TAP_CLASS);
      void button.offsetWidth; // restarts the animation on a rapid second press
      button.classList.add(TAP_CLASS);
    },
    true,
  );
  const clear = (event: Event) => (event.target as Element).classList.remove(TAP_CLASS);
  root.addEventListener("animationend", clear);
  // A button hidden mid-animation (Pause after Reset) never "ends"; left on,
  // the class would replay the animation when the button comes back.
  root.addEventListener("animationcancel", clear);
}
