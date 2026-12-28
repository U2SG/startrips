import { describe, expect, it, vi } from "vitest";
import { primePlaybackVideoFrame, rewindPlaybackMediaElement, syncPlaybackMediaElement } from "./mediaPlaybackSync";

describe("rewindPlaybackMediaElement", () => {
  it("pauses and rewinds a completed soundtrack before replay", () => {
    const element = { pause: vi.fn(), currentTime: 37.5 };
    rewindPlaybackMediaElement(element);
    expect(element.pause).toHaveBeenCalledOnce();
    expect(element.currentTime).toBe(0);
  });
});

describe("syncPlaybackMediaElement", () => {
  it("pauses chapter video when Startrips playback pauses", () => {
    const pause = vi.fn();
    const play = vi.fn(() => Promise.resolve());
    syncPlaybackMediaElement({ pause, play }, false);
    expect(pause).toHaveBeenCalledOnce();
    expect(play).not.toHaveBeenCalled();
  });

  it("resumes chapter video when Startrips playback resumes", () => {
    const pause = vi.fn();
    const play = vi.fn(() => Promise.resolve());
    syncPlaybackMediaElement({ pause, play }, true);
    expect(play).toHaveBeenCalledOnce();
    expect(pause).not.toHaveBeenCalled();
  });

  it("reports an async play rejection so the overlay can release video ownership", async () => {
    const onPlayFailure = vi.fn();
    syncPlaybackMediaElement(
      { pause: vi.fn(), play: vi.fn(() => Promise.reject(new Error("autoplay blocked"))) },
      true,
      onPlayFailure,
    );
    await Promise.resolve();
    expect(onPlayFailure).toHaveBeenCalledOnce();
  });


  it("ignores a pending play rejection after playback state intentionally changes", async () => {
    const onPlayFailure = vi.fn();
    let rejectPlay!: (error: Error) => void;
    const pendingPlay = new Promise<void>((_resolve, reject) => {
      rejectPlay = reject;
    });
    const cancel = syncPlaybackMediaElement(
      { pause: vi.fn(), play: vi.fn(() => pendingPlay) },
      true,
      onPlayFailure,
    );
    cancel();
    rejectPlay(new DOMException("The play() request was interrupted by a call to pause().", "AbortError"));
    await Promise.resolve();
    expect(onPlayFailure).not.toHaveBeenCalled();
  });

  it("reports a synchronous play failure", () => {
    const onPlayFailure = vi.fn();
    syncPlaybackMediaElement(
      { pause: vi.fn(), play: vi.fn(() => { throw new Error("unsupported"); }) },
      true,
      onPlayFailure,
    );
    expect(onPlayFailure).toHaveBeenCalledOnce();
  });
});

describe("primePlaybackVideoFrame", () => {
  it("requests a silent first frame, pauses synchronously and restores audio before trim", () => {
    const events: string[] = [];
    const video = {
      muted: false, paused: true, readyState: 1, currentTime: 2.3,
      play() { events.push(this.muted ? "silent" : "audible"); return Promise.reject(new Error("paused")); },
      pause() { events.push("pause"); },
    };
    primePlaybackVideoFrame(video);
    expect(events).toEqual(["silent", "pause"]);
    expect(video).toMatchObject({ muted: false, currentTime: 2.3 });
  });

  it("leaves a running or already decoded video alone", () => {
    const video = { muted: true, play: vi.fn(), pause: vi.fn() };
    primePlaybackVideoFrame({ ...video, paused: false, readyState: 1 });
    primePlaybackVideoFrame({ ...video, paused: true, readyState: 2 });
    expect(video.play).not.toHaveBeenCalled();
    expect(video.pause).not.toHaveBeenCalled();
  });
});
