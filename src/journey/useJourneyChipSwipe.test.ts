import { afterEach, describe, expect, it, vi } from "vitest";
import { springElementTo } from "../motion/springElement";
import { createJourneyChipGesture } from "./useJourneyChipSwipe";

vi.mock("../motion/springElement", () => ({ springElementTo: vi.fn() }));

function chip(reduced = false) {
  const preference = Object.assign(new EventTarget(), { matches: reduced });
  const viewport = Object.assign(new EventTarget(), { matchMedia: () => preference });
  vi.stubGlobal("window", viewport);
  const copy = { style: { transform: "", opacity: "" } } as HTMLSpanElement;
  const button = Object.assign(new EventTarget(), {
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
    hasPointerCapture: () => true,
  }) as unknown as HTMLButtonElement;
  const cancel = vi.fn();
  vi.mocked(springElementTo).mockReturnValue({ cancel, finished: new Promise(() => {}) });
  const step = vi.fn();
  const gesture = createJourneyChipGesture(step);
  const down = () => gesture.begin(button, copy, {
    pointerId: 1, button: 0, isPrimary: true, clientX: 100, clientY: 100, timeStamp: 0,
  });
  let time = 0;
  const send = (type: string, dx = 0, dy = 0, pointerId = 1) => {
    const event = Object.assign(new Event(type), { pointerId, clientX: 100 + dx, clientY: 100 + dy });
    Object.defineProperty(event, "timeStamp", { value: time += 20 });
    (type === "lostpointercapture" ? button : viewport).dispatchEvent(event);
  };
  down();
  return { button, copy, cancel, down, send, preference, step, ...gesture };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("mobile journey chip", () => {
  it("tracks only the copy and carries release velocity into the shared spring", () => {
    const { copy, send, step, allowClick } = chip();
    send("pointermove", -32);
    expect(copy.style.transform).toBe("translateX(-8px)");
    send("pointerup", -34);
    expect(step).toHaveBeenCalledExactlyOnceWith(1);
    expect(allowClick(1)).toBe(false);
    expect(vi.mocked(springElementTo).mock.calls[0][2]?.transformVelocity?.[12]).toBeLessThan(0);
  });

  it("suppresses the click after a U-turn or vertical drag, then accepts a real tap and keyboard", () => {
    const { send, step, allowClick, down, copy } = chip();
    send("pointermove", 160);
    expect(copy.style.transform).toBe("translateX(12px)");
    send("pointerup", 0);
    expect(allowClick(1)).toBe(false);
    down();
    send("pointerup", 0, 56);
    expect(allowClick(1)).toBe(false);
    expect(allowClick(0)).toBe(true);
    down();
    send("pointerup", 3, 2);
    expect(allowClick(1)).toBe(true);
    expect(step).not.toHaveBeenCalled();
  });

  it("keeps tracking outside the chip if native capture fails, ignoring unrelated releases", () => {
    const { button, down, send, step, allowClick } = chip(true);
    send("pointercancel");
    button.setPointerCapture = () => { throw new Error("capture unavailable"); };
    button.hasPointerCapture = () => false;
    down();
    send("pointerup", 40, 0, 2);
    send("lostpointercapture", 0, 0, 2);
    send("pointerup", -40);
    expect(step).toHaveBeenCalledExactlyOnceWith(1);
    expect(allowClick(1)).toBe(false);
  });

  it("accepts a tap when focus leaves another control on pointerdown", () => {
    const { send, allowClick } = chip();
    const blur = new Event("blur");
    Object.defineProperty(blur, "target", { value: new EventTarget() });
    window.dispatchEvent(blur);
    send("pointerup");
    expect(allowClick(1)).toBe(true);
  });

  it.each(["blur", "lostpointercapture", "pointercancel", "pointerdown"])("cancels on %s", (type) => {
    const { send, step, allowClick, button } = chip();
    send("pointermove", 50);
    send(type, 0, 0, type === "pointerdown" ? 2 : 1);
    send("pointerup", -90);
    expect(step).not.toHaveBeenCalled();
    expect(allowClick(1)).toBe(false);
    expect(button.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("takes the painted position back mid-spring and clears all ownership on teardown", () => {
    const { down, send, reset, copy, step, cancel } = chip();
    send("pointerup", -48);
    vi.stubGlobal("getComputedStyle", () => ({ transform: "matrix(1,0,0,1,-5,0)" }));
    vi.stubGlobal("DOMMatrixReadOnly", class { m41 = -5; });
    down();
    expect(cancel).toHaveBeenCalledOnce();
    send("pointermove", 8);
    expect(copy.style.transform).toBe("translateX(-3px)");
    reset(copy);
    send("pointerup", 60);
    expect(copy.style.transform).toBe("");
    expect(step).toHaveBeenCalledExactlyOnceWith(1);
  });

  it.each([true, false])("keeps swipe semantics under reduced motion (initially %s)", (initial) => {
    const { copy, send, step, preference, allowClick } = chip(initial);
    send("pointermove", 32);
    if (!initial) expect(copy.style.transform).not.toBe("");
    preference.matches = true;
    preference.dispatchEvent(new Event("change"));
    send("pointerup", 40);
    expect(copy.style.transform).toBe("");
    expect(step).toHaveBeenCalledExactlyOnceWith(-1);
    expect(allowClick(1)).toBe(false);
    expect(springElementTo).not.toHaveBeenCalled();
  });
});
