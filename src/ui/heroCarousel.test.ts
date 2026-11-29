// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { initHeroCarousel } from "./heroCarousel";

function setup() {
  const trackEl = document.createElement("div");
  const first = document.createElement("div");
  const second = document.createElement("div");
  first.scrollIntoView = vi.fn();
  second.scrollIntoView = vi.fn();
  trackEl.append(first, second);
  const dotsEl = document.createElement("div");
  const dots = [0, 1].map(() => {
    const d = document.createElement("button");
    d.className = "hero-dot";
    dotsEl.append(d);
    return d;
  });
  const prevBtn = document.createElement("button");
  const nextBtn = document.createElement("button");
  const carousel = initHeroCarousel({ trackEl, dotsEl, prevBtn, nextBtn });
  return { prevBtn, nextBtn, trackEl, dotsEl, first, second, dots, carousel };
}

describe("initHeroCarousel", () => {
  it("clicking a dot brings that box into view", () => {
    const { second, dots } = setup();
    dots[1]!.click();
    expect(second.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(second.classList.contains("hero-active")).toBe(true);
    expect(dots[1]!.classList.contains("hero-dot-active")).toBe(true);
  });

  it("steps with the edge arrows, disabling the one that has nowhere to go", () => {
    const { prevBtn, nextBtn, carousel } = setup();
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);

    nextBtn.click();
    expect(carousel.activeIndex()).toBe(1);
    expect(prevBtn.disabled).toBe(false);
    expect(nextBtn.disabled).toBe(true);

    prevBtn.click();
    expect(carousel.activeIndex()).toBe(0);
  });

  it("ignores a box that doesn't exist and stops at the ends", () => {
    const { first, trackEl, carousel } = setup();
    carousel.showSlide(5);
    trackEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(carousel.activeIndex()).toBe(0);
    expect(first.scrollIntoView).not.toHaveBeenCalled();
  });

  it("steps one box per vertical wheel notch, throttled, and with the arrow keys", () => {
    const { trackEl, second } = setup();

    trackEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, cancelable: true }));
    expect(second.scrollIntoView).toHaveBeenCalledTimes(1);

    // A second notch right away is swallowed by the throttle.
    trackEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    expect(second.classList.contains("hero-active")).toBe(true);

    trackEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(second.classList.contains("hero-active")).toBe(false);
  });
});
