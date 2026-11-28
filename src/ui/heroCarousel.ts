export interface HeroCarouselElements {
  carouselEl: HTMLElement;
  trackEl: HTMLElement;
  dotsEl: HTMLElement;
}

export interface HeroCarousel {
  /** Shows/hides a box (only the Pomodoro box, index 1, is ever hidden). Hiding one snaps back to the first box. */
  setSlideVisible(index: number, visible: boolean): void;
  /** Brings a box to the front. */
  showSlide(index: number): void;
  /** Index of the box currently in front. */
  activeIndex(): number;
}

const WHEEL_THROTTLE_MS = 400;

/**
 * Behavior only — the look (peek, fade, snap) is all CSS. Which box counts as
 * "in front" is whichever one an IntersectionObserver says mostly fills the
 * track, so native scrolling (touchpad swipe, scrollbar drag, snap) needs no
 * extra code; wheel, clicks, dots and arrow keys all funnel through showSlide.
 * Nothing is persisted: it always opens on the first box.
 */
export function initHeroCarousel(el: HeroCarouselElements, onActiveChange?: (index: number) => void): HeroCarousel {
  const boxes = Array.from(el.trackEl.children) as HTMLElement[];
  const dots = Array.from(el.dotsEl.querySelectorAll<HTMLButtonElement>(".hero-dot"));
  let active = 0;
  let lastWheelAt = 0;

  const isVisible = (i: number) => !boxes[i]?.hidden;
  const visibleIndexes = () => boxes.map((_, i) => i).filter(isVisible);

  function setActive(index: number) {
    active = index;
    boxes.forEach((box, i) => box.classList.toggle("hero-active", i === index));
    dots.forEach((dot, i) => dot.classList.toggle("hero-dot-active", i === index));
    onActiveChange?.(index);
  }

  function showSlide(index: number) {
    if (!isVisible(index)) return;
    setActive(index);
    boxes[index]?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }

  function step(delta: number): boolean {
    const order = visibleIndexes();
    const next = order[order.indexOf(active) + delta];
    if (next === undefined) return false;
    showSlide(next);
    return true;
  }

  if (typeof IntersectionObserver !== "undefined") {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            setActive(boxes.indexOf(entry.target as HTMLElement));
          }
        }
      },
      { root: el.trackEl, threshold: [0.6] },
    );
    boxes.forEach((box) => observer.observe(box));
  }

  boxes.forEach((box, i) => box.addEventListener("click", () => i !== active && showSlide(i)));
  dots.forEach((dot, i) => dot.addEventListener("click", () => showSlide(i)));

  el.trackEl.addEventListener(
    "wheel",
    (event) => {
      // A vertical mouse wheel steps one box; a horizontal gesture is left to native scrolling.
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const now = Date.now();
      if (now - lastWheelAt < WHEEL_THROTTLE_MS) {
        event.preventDefault();
        return;
      }
      if (step(event.deltaY > 0 ? 1 : -1)) {
        lastWheelAt = now;
        event.preventDefault();
      }
    },
    { passive: false },
  );

  el.trackEl.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight" && step(1)) event.preventDefault();
    if (event.key === "ArrowLeft" && step(-1)) event.preventDefault();
  });

  return {
    setSlideVisible(index, visible) {
      const box = boxes[index];
      if (!box || box.hidden === !visible) return;
      box.hidden = !visible;
      const multiple = visibleIndexes().length > 1;
      el.carouselEl.classList.toggle("hero-single", !multiple);
      el.dotsEl.hidden = !multiple;
      if (!visible) showSlide(0);
    },
    showSlide,
    activeIndex: () => active,
  };
}
