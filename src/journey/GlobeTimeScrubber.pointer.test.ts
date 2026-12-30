import { afterEach, describe, expect, it, vi } from "vitest";
import { startSliderScrub } from "./GlobeTimeScrubber";
import { timelineScale } from "./globeTimeline";

function drag(
  capture = true,
  pointerAt?: (position: number, width: number) => number,
  grab?: { offset: number; cursor: number },
) {
  const viewport = new EventTarget();
  vi.stubGlobal("window", viewport);
  const track = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 20, width: 200 }),
    setPointerCapture() { if (!capture) throw new Error("capture unavailable"); },
    hasPointerCapture: () => capture,
    releasePointerCapture: vi.fn(),
  });
  const preview = vi.fn();
  const commit = vi.fn();
  const release = startSliderScrub(track as unknown as HTMLDivElement,
    { pointerId: 1, clientX: 60 }, preview, commit, pointerAt, grab);
  const send = (type: string, x = 0, id = 1) => {
    const target = type === "lostpointercapture" ? track : viewport;
    target.dispatchEvent(Object.assign(new Event(type), { clientX: x, pointerId: id }));
  };
  return { track, preview, commit, release, send };
}

afterEach(() => vi.unstubAllGlobals());

describe("globe rewind pointer ownership", () => {
  it("uses the same event scale for preview and release and ignores duplicate motion", () => {
    const scale = timelineScale([0, 0.01, 1]);
    const { send, preview, commit } = drag(true, scale.pointerAt);
    send("pointermove", 70);
    send("pointermove", 71);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenLastCalledWith(0.01);
    send("pointerup", 70);
    expect(commit).toHaveBeenCalledExactlyOnceWith(0.01);
    expect(scale.pointerAt(0.5, 200)).toBe(scale.cursorAt(0.5));
    const edge = scale.positions[1] + 3 / 200;
    expect(scale.pointerAt(edge + 1e-8, 200)).toBeCloseTo(0.01, 6);
  });

  it("holds a grabbed dial steady and preserves the offset through release", () => {
    const { send, preview, commit } = drag(true, undefined, { offset: 15, cursor: 0.125 });
    expect(preview).toHaveBeenLastCalledWith(0.125);
    send("pointermove", 135);
    expect(preview).toHaveBeenLastCalledWith(0.5);
    send("pointerup", 185);
    expect(commit).toHaveBeenCalledExactlyOnceWith(0.75);
  });

  it("does not snap a stationary grab to a nearby event", () => {
    const scale = timelineScale([0, 0.01, 1]);
    const cursor = scale.cursorAt(scale.positions[1] + 0.001);
    const offset = 40 - (scale.positions[1] + 0.001) * 200;
    const { send, commit } = drag(true, scale.pointerAt, { offset, cursor });
    send("pointerup", 60);
    expect(commit).toHaveBeenCalledExactlyOnceWith(cursor);
  });

  it("ignores other pointers and commits the actual release position", () => {
    const { send, preview, commit, track } = drag();
    expect(preview).toHaveBeenCalledWith(0.2);
    send("pointermove", 115, 2);
    send("pointerup", 115, 2);
    send("lostpointercapture", 0, 2);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    send("pointermove", 120);
    expect(preview).toHaveBeenLastCalledWith(0.5);
    send("pointerup", 210);
    send("lostpointercapture");
    expect(commit).toHaveBeenCalledExactlyOnceWith(0.95);
    expect(track.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1);
  });

  it.each(["blur", "lostpointercapture", "pointercancel"])("settles at the preview on %s", (type) => {
    const { send, preview, commit } = drag();
    send("pointermove", 160);
    send(type);
    send("pointermove", 40);
    send("pointerup", 200);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(commit).toHaveBeenCalledExactlyOnceWith(0.7);
  });

  it("clamps an off-track release even when capture failed", () => {
    const { send, commit } = drag(false);
    send("pointerup", 400);
    expect(commit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("drops stale events after unmount or keyboard takeover", () => {
    const { release, send, preview, commit, track } = drag();
    release();
    send("pointermove", 120);
    send("pointerup", 220);
    send("blur");
    expect(preview).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(track.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1);
  });
});
