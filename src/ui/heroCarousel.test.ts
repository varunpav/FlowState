// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { initHeroCarousel } from "./heroCarousel";

function setup() {
  const carouselEl = document.createElement("div");
  const trackEl = document.createElement("div");
  const first = document.createElement("div");
  const second = Object.assign(document.createElement("div"), { hidden: true });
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
  carouselEl.append(trackEl, dotsEl);
  const carousel = initHeroCarousel({ carouselEl, trackEl, dotsEl });
  return { carouselEl, trackEl, dotsEl, first, second, dots, carousel };
}

describe("initHeroCarousel", () => {
  it("only offers dots and the peek once a second box is shown", () => {
    const { carouselEl, dotsEl, carousel } = setup();
    carousel.setSlideVisible(1, true);
    expect(dotsEl.hidden).toBe(false);
    expect(carouselEl.classList.contains("hero-single")).toBe(false);

    carousel.setSlideVisible(1, false);
    expect(dotsEl.hidden).toBe(true);
    expect(carouselEl.classList.contains("hero-single")).toBe(true);
  });

  it("clicking a dot or the faded box brings that box to the front", () => {
    const { first, second, dots, carousel } = setup();
    carousel.setSlideVisible(1, true);

    dots[1]!.click();
    expect(second.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(second.classList.contains("hero-active")).toBe(true);
    expect(dots[1]!.classList.contains("hero-dot-active")).toBe(true);

    first.click();
    expect(first.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(first.classList.contains("hero-active")).toBe(true);
  });

  it("hiding the second box snaps back to the first", () => {
    const { first, carousel } = setup();
    carousel.setSlideVisible(1, true);
    carousel.showSlide(1);
    carousel.setSlideVisible(1, false);
    expect(first.classList.contains("hero-active")).toBe(true);
  });

  it("steps one box per vertical wheel notch, throttled, and with the arrow keys", () => {
    const { trackEl, second, carousel } = setup();
    carousel.setSlideVisible(1, true);

    trackEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, cancelable: true }));
    expect(second.scrollIntoView).toHaveBeenCalledTimes(1);

    // A second notch right away is swallowed by the throttle.
    trackEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    expect(second.classList.contains("hero-active")).toBe(true);

    trackEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(second.classList.contains("hero-active")).toBe(false);
  });
});
