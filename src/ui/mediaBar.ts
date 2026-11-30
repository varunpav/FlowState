import type { MediaAction, NowPlaying } from "../ipc";

export interface MediaBarElements {
  /** Art and text are optional: the mini player shows only the buttons. */
  artEl?: HTMLImageElement;
  /** Shown in the art's place when the player offers none. */
  placeholderEl?: Element;
  titleEl?: HTMLElement;
  artistEl?: HTMLElement;
  prevBtn: HTMLButtonElement;
  toggleBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
}

export interface MediaBarOptions {
  getNowPlaying: () => Promise<NowPlaying | null>;
  mediaControl: (action: MediaAction) => Promise<void>;
  /** False while the bar can't be seen, so polling is skipped. */
  isActive: () => boolean;
  onError: (context: string, error: unknown) => void;
}

export interface MediaBar {
  refresh(): Promise<void>;
}

const NOTHING_PLAYING: NowPlaying = {
  title: "Nothing playing",
  artist: "",
  playing: false,
  canPrevious: false,
  canNext: false,
  canPlayPause: false,
  art: null,
};
const POLL_MS = 2_000;
/** Players apply a command asynchronously, so look again shortly after one, then once more for slow ones. */
const AFTER_PRESS_MS = [300, 1_000];
/** How long a pressed play/pause is trusted over a player still reporting the old state. */
const EXPECT_PLAYING_MS = 3_000;

/**
 * The home page's now-playing card. Windows is the source of truth and is
 * polled; with no app offering a media session it reads "Nothing playing".
 */
export function initMediaBar(el: MediaBarElements, options: MediaBarOptions): MediaBar {
  let shownArt: string | null = null;
  let polling = false;
  /** Bumped to discard the answer to any older, still-pending request. */
  let latestRequest = 0;
  /** What play/pause was just pressed to, until the player agrees or time runs out. */
  let expected: { playing: boolean; until: number } | null = null;

  /** The player's word, except while it hasn't caught up with a press: showing it then would bounce the icon. */
  function shownPlaying(session: NowPlaying): boolean {
    if (expected && (session.playing === expected.playing || Date.now() >= expected.until)) expected = null;
    return expected ? expected.playing : session.playing;
  }

  function setPlaying(playing: boolean) {
    el.toggleBtn.classList.toggle("media-playing", playing);
    el.toggleBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
  }

  function render(session: NowPlaying | null) {
    const now = session ?? NOTHING_PLAYING;
    if (el.titleEl) {
      el.titleEl.textContent = now.title;
      el.titleEl.title = now.title;
    }
    if (el.artistEl) el.artistEl.textContent = now.artist;
    // Only touched on change: reassigning the same data URL every poll would re-decode it.
    if (el.artEl && now.art !== shownArt) {
      shownArt = now.art;
      if (now.art) el.artEl.src = now.art;
      else el.artEl.removeAttribute("src");
    }
    el.artEl?.toggleAttribute("hidden", !now.art);
    el.placeholderEl?.toggleAttribute("hidden", Boolean(now.art));
    // With no session there's nothing left to wait for.
    if (!session) expected = null;
    setPlaying(shownPlaying(now));
    el.prevBtn.disabled = !now.canPrevious;
    el.toggleBtn.disabled = !now.canPlayPause;
    el.nextBtn.disabled = !now.canNext;
  }

  async function refresh() {
    const request = ++latestRequest;
    polling = true;
    try {
      const now = await options.getNowPlaying();
      if (request === latestRequest) render(now);
    } catch {
      // A failed poll keeps what's on screen; the next one retries.
    } finally {
      if (request === latestRequest) polling = false;
    }
  }

  async function press(action: MediaAction) {
    // An answer already on its way predates this press.
    latestRequest++;
    polling = false;
    if (action === "togglePlayPause") {
      const playing = !el.toggleBtn.classList.contains("media-playing");
      expected = { playing, until: Date.now() + EXPECT_PLAYING_MS };
      setPlaying(playing);
    }
    try {
      await options.mediaControl(action);
    } catch (error) {
      if (action === "togglePlayPause") expected = null;
      options.onError("Controlling media", error);
    }
    for (const delay of AFTER_PRESS_MS) window.setTimeout(() => void refresh(), delay);
  }

  el.prevBtn.addEventListener("click", () => void press("previous"));
  el.toggleBtn.addEventListener("click", () => void press("togglePlayPause"));
  el.nextBtn.addEventListener("click", () => void press("next"));

  const poll = () => {
    if (!polling && options.isActive()) void refresh();
  };
  window.setInterval(poll, POLL_MS);
  document.addEventListener("visibilitychange", poll);
  poll();

  return { refresh };
}
