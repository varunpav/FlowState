// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NowPlaying } from "../ipc";
import { initMediaBar, type MediaBarElements, type MediaBarOptions } from "./mediaBar";

const SONG: NowPlaying = {
  title: "Song",
  artist: "Artist",
  playing: true,
  canPrevious: true,
  canNext: true,
  canPlayPause: true,
  art: "data:image/png;base64,AAAA",
};

function setup(overrides: Partial<MediaBarOptions> = {}) {
  const el: MediaBarElements = {
    artEl: document.createElement("img"),
    placeholderEl: document.createElement("span"),
    titleEl: document.createElement("p"),
    artistEl: document.createElement("p"),
    prevBtn: document.createElement("button"),
    toggleBtn: document.createElement("button"),
    nextBtn: document.createElement("button"),
  };
  const options: MediaBarOptions = {
    getNowPlaying: vi.fn().mockResolvedValue(SONG),
    mediaControl: vi.fn().mockResolvedValue(undefined),
    isActive: () => true,
    onError: vi.fn(),
    ...overrides,
  };
  const bar = initMediaBar(el, options);
  return { el, options, bar };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("initMediaBar", () => {
  it("shows the title, artist and art of what's playing", async () => {
    const { el } = setup();
    await flush();
    expect(el.titleEl!.textContent).toBe("Song");
    expect(el.artistEl!.textContent).toBe("Artist");
    expect(el.artEl!.getAttribute("src")).toBe(SONG.art);
    expect(el.placeholderEl!.hasAttribute("hidden")).toBe(true);
    expect(el.toggleBtn.getAttribute("aria-label")).toBe("Pause");
  });

  it("reads 'Nothing playing' with the buttons off once the media session goes away", async () => {
    const getNowPlaying = vi.fn().mockResolvedValueOnce(SONG).mockResolvedValue(null);
    const { el } = setup({ getNowPlaying });
    await flush();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(el.titleEl!.textContent).toBe("Nothing playing");
    expect(el.artistEl!.textContent).toBe("");
    expect(el.artEl!.hasAttribute("src")).toBe(false);
    expect([el.prevBtn, el.toggleBtn, el.nextBtn].every((b) => b.disabled)).toBe(true);
    expect(el.toggleBtn.getAttribute("aria-label")).toBe("Play");
  });

  it("shows the placeholder and a Play button for a paused track with no art", async () => {
    const { el } = setup({ getNowPlaying: vi.fn().mockResolvedValue({ ...SONG, art: null, playing: false }) });
    await flush();
    expect(el.artEl!.hasAttribute("hidden")).toBe(true);
    expect(el.placeholderEl!.hasAttribute("hidden")).toBe(false);
    expect(el.toggleBtn.getAttribute("aria-label")).toBe("Play");
    expect(el.toggleBtn.classList.contains("media-playing")).toBe(false);
  });

  it("disables the buttons the player doesn't support", async () => {
    const { el } = setup({ getNowPlaying: vi.fn().mockResolvedValue({ ...SONG, canPrevious: false, canNext: false }) });
    await flush();
    expect(el.prevBtn.disabled).toBe(true);
    expect(el.nextBtn.disabled).toBe(true);
    expect(el.toggleBtn.disabled).toBe(false);
  });

  it("sends the matching action for each button and re-reads shortly after", async () => {
    const { el, options } = setup();
    await flush();
    el.prevBtn.click();
    el.toggleBtn.click();
    el.nextBtn.click();
    expect(vi.mocked(options.mediaControl).mock.calls.map(([a]) => a)).toEqual(["previous", "togglePlayPause", "next"]);

    const before = vi.mocked(options.getNowPlaying).mock.calls.length;
    await vi.advanceTimersByTimeAsync(300);
    expect(vi.mocked(options.getNowPlaying).mock.calls.length).toBeGreaterThan(before);
  });

  it("flips play/pause immediately, without waiting for the player", async () => {
    const { el } = setup({ mediaControl: vi.fn(() => new Promise<void>(() => {})) });
    await flush();
    el.toggleBtn.click();
    expect(el.toggleBtn.getAttribute("aria-label")).toBe("Play");
  });

  it("ignores a poll answer that was requested before a button press", async () => {
    let answer: (value: NowPlaying) => void = () => {};
    const getNowPlaying = vi
      .fn()
      .mockResolvedValueOnce(SONG)
      .mockImplementationOnce(() => new Promise<NowPlaying>((resolve) => (answer = resolve)))
      .mockResolvedValue(SONG);
    const { el } = setup({ getNowPlaying, mediaControl: vi.fn(() => new Promise<void>(() => {})) });
    await flush();
    await vi.advanceTimersByTimeAsync(2_000); // this poll is left hanging
    el.toggleBtn.click();
    answer(SONG);
    await flush();
    expect(el.toggleBtn.getAttribute("aria-label")).toBe("Play");
  });

  it("reports a failed button press but not a failed poll", async () => {
    const onError = vi.fn();
    const { el } = setup({
      getNowPlaying: vi.fn().mockRejectedValue(new Error("poll")),
      mediaControl: vi.fn().mockRejectedValue(new Error("press")),
      onError,
    });
    await flush();
    expect(onError).not.toHaveBeenCalled();
    el.nextBtn.click();
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("doesn't poll while the bar can't be seen", async () => {
    const { options } = setup({ isActive: () => false });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(options.getNowPlaying).not.toHaveBeenCalled();
  });
});

describe("initMediaBar — play/pause doesn't bounce while the player catches up", () => {
  const session = (playing: boolean): NowPlaying => ({
    title: "Song",
    artist: "Artist",
    playing,
    canPrevious: true,
    canNext: true,
    canPlayPause: true,
    art: null,
  });

  async function pressedWhilePlaying(mediaControl = vi.fn().mockResolvedValue(undefined)) {
    vi.useFakeTimers();
    let reported = session(true);
    const toggleBtn = document.createElement("button");
    const bar = initMediaBar(
      { prevBtn: document.createElement("button"), toggleBtn, nextBtn: document.createElement("button") },
      { getNowPlaying: async () => reported, mediaControl, isActive: () => true, onError: vi.fn() },
    );
    await vi.advanceTimersByTimeAsync(0);
    const seen: string[] = [];
    new MutationObserver(() => seen.push(toggleBtn.getAttribute("aria-label")!)).observe(toggleBtn, {
      attributeFilter: ["aria-label"],
    });
    toggleBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    return {
      bar,
      label: () => toggleBtn.getAttribute("aria-label"),
      report: (playing: boolean) => (reported = session(playing)),
      seen,
    };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores the old state until the player reports the new one", async () => {
    const { label, report, seen } = await pressedWhilePlaying();
    await vi.advanceTimersByTimeAsync(1_100); // both follow-up checks still read "playing"
    expect(label()).toBe("Play");
    report(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(label()).toBe("Play");
    expect(seen).not.toContain("Pause");
  });

  it("follows the player again once it has caught up", async () => {
    const { label, report } = await pressedWhilePlaying();
    report(false);
    await vi.advanceTimersByTimeAsync(400);
    report(true); // resumed from somewhere else
    await vi.advanceTimersByTimeAsync(2_000);
    expect(label()).toBe("Pause");
  });

  it("gives up and shows the real state if the player never changes", async () => {
    const { label } = await pressedWhilePlaying();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(label()).toBe("Pause");
  });

  it("shows the real state at the next check if the command fails", async () => {
    const { label } = await pressedWhilePlaying(vi.fn().mockRejectedValue(new Error("no player")));
    await vi.advanceTimersByTimeAsync(400);
    expect(label()).toBe("Pause");
  });
});
