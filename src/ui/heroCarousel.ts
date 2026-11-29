export interface HeroCarouselElements {
  trackEl: HTMLElement;
  dotsEl: HTMLElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
}

export interface HeroCarousel {
  /** Brings a box to the front. */
  showSlide(index: number): void;
  /** Index of the box currently in front. */
  activeIndex(): number;
}

const WHEEL_THROTTLE_MS = 400;

/**
 * Behavior only — the look is all CSS. Which box counts as "in front" is
 * whichever one an IntersectionObserver says mostly fills the track, so native
 * scrolling (touchpad swipe) needs no extra code; the edge arrows, wheel, dots
 * and arrow keys all funnel through showSlide. Nothing is persisted: it always
 * opens on the first box.
 */
export function initHeroCarousel(el: HeroCarouselElements, onActiveChange?: (index: number) => void): HeroCarousel {
  const boxes = Array.from(el.trackEl.children) as HTMLElement[];
  const dots = Array.from(el.dotsEl.querySelectorAll<HTMLButtonElement>(".hero-dot"));
  let active = 0;
  let lastWheelAt = 0;

  function setActive(index: number) {
    active = index;
    boxes.forEach((box, i) => box.classList.toggle("hero-active", i === index));
    dots.forEach((dot, i) => dot.classList.toggle("hero-dot-active", i === index));
    el.prevBtn.disabled = index <= 0;
    el.nextBtn.disabled = index >= boxes.length - 1;
    onActiveChange?.(index);
  }

  function showSlide(index: number) {
    const box = boxes[index];
    if (!box) return;
    setActive(index);
    box.scrollIntoView?.({ inline: "center", block: "nearest" });
  }

  function step(delta: number): boolean {
    const next = active + delta;
    if (!boxes[next]) return false;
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

  el.prevBtn.disabled = true;
  el.nextBtn.disabled = boxes.length <= 1;
  el.prevBtn.addEventListener("click", () => step(-1));
  el.nextBtn.addEventListener("click", () => step(1));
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
    showSlide,
    activeIndex: () => active,
  };
}
