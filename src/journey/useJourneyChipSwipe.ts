import { useLayoutEffect, useRef, useState, type ButtonHTMLAttributes } from "react";
import { onMotionPreferenceChange, prefersReducedMotion } from "../motion/preferences";
import { springElementTo, type SpringElementHandle } from "../motion/springElement";
import { motionTokens } from "../motion/tokens";
import { MEDIA_SWIPE_VELOCITY_MAX_AGE_MS, nextMediaSwipeVelocity } from "./mediaSwipeDecision";

const STEP_DISTANCE = 34;
const TAP_SLOP = 14;
const MAX_PULL = 12;
type Step = (direction: -1 | 1) => void;
type Down = Pick<PointerEvent, "pointerId" | "clientX" | "clientY" | "timeStamp" | "button" | "isPrimary">;

/** One pointer owns the row. Only its copy moves, never the hit target. */
export function createJourneyChipGesture(step: Step) {
  let cancelDrag: (() => void) | null = null;
  let spring: SpringElementHandle | null = null;
  let tap = false;

  function reset(copy: HTMLSpanElement) {
    cancelDrag?.();
    spring?.cancel();
    spring = null;
    tap = false;
    copy.style.transform = "";
    copy.style.opacity = "";
  }

  function begin(button: HTMLButtonElement, copy: HTMLSpanElement, down: Down) {
    if (!down.isPrimary || down.button !== 0 || cancelDrag) return;
    tap = false;
    const { pointerId, clientX, clientY } = down;
    let reduced = prefersReducedMotion();
    let origin = 0;
    if (spring) {
      spring.cancel();
      spring = null;
      copy.style.opacity = "";
      if (reduced) copy.style.transform = "";
      else {
        const transform = getComputedStyle(copy).transform;
        if (transform !== "none") origin = new DOMMatrixReadOnly(transform).m41;
      }
    }
    let offset = origin;
    let velocity = 0;
    let sampledAt = down.timeStamp;
    let moved = false;
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    const unsubscribe = onMotionPreferenceChange((reduce) => {
      if (!reduce) return;
      reduced = true;
      copy.style.transform = "";
    });

    function release() {
      cancelDrag = null;
      controller.abort();
      unsubscribe();
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
    }

    function move(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      const dx = event.clientX - clientX;
      const dy = event.clientY - clientY;
      // Keep the maximum excursion even when the finger returns to its origin.
      moved ||= Math.max(Math.abs(dx), Math.abs(dy)) >= TAP_SLOP;
      if (reduced) return;
      const next = Math.max(-MAX_PULL, Math.min(MAX_PULL, origin + dx / 4));
      if (next === offset) return;
      velocity = nextMediaSwipeVelocity(velocity, next - offset, event.timeStamp - sampledAt);
      sampledAt = event.timeStamp;
      offset = next;
      copy.style.transform = `translateX(${offset}px)`;
    }

    function finish(event?: PointerEvent) {
      if (event && event.pointerId !== pointerId) return;
      const up = event?.type === "pointerup" ? event : null;
      if (up) move(up);
      release();
      tap = !!up && !moved;
      if (!reduced && offset !== 0) {
        const transformVelocity = new Float64Array(16);
        if (up && up.timeStamp - sampledAt <= MEDIA_SWIPE_VELOCITY_MAX_AGE_MS) {
          // Bound rebound on rapid flicks by the travel left in that direction.
          const limit = Math.sqrt(motionTokens.spring.stiffness) * (MAX_PULL - Math.sign(velocity) * offset);
          transformVelocity[12] = Math.sign(velocity) * Math.min(Math.abs(velocity * 1000), limit);
        }
        const handle = springElementTo(copy, { transform: "none" }, { owner: "journey-chip", transformVelocity });
        spring = handle;
        void handle.finished.then(() => { if (spring === handle) spring = null; }, () => undefined);
      }
      if (!up) return;
      const dx = up.clientX - clientX;
      if (Math.abs(dx) >= STEP_DISTANCE && Math.abs(dx) > Math.abs(up.clientY - clientY)) step(dx < 0 ? 1 : -1);
    }

    cancelDrag = release;
    try { button.setPointerCapture(pointerId); } catch { /* Window listeners still own the stream. */ }
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", finish, options);
    window.addEventListener("pointercancel", finish, options);
    window.addEventListener("pointerdown", (event) => { if (event.pointerId !== pointerId) finish(); }, options);
    // Focusing the chip blurs the previous control between pointerdown and pointerup.
    window.addEventListener("blur", (event) => { if (event.target === window) finish(); }, options);
    button.addEventListener("lostpointercapture", (event) => { if (event.target === button) finish(event); }, options);
  }

  function allowClick(detail: number) {
    const open = detail === 0 || tap;
    tap = false;
    return open;
  }

  return { begin, allowClick, reset };
}

export function useJourneyChipSwipe(onStep: Step, onOpen: () => void, enabled: boolean) {
  const copyRef = useRef<HTMLSpanElement>(null);
  const latestStep = useRef(onStep);
  useLayoutEffect(() => { latestStep.current = onStep; }, [onStep]);
  const [gesture] = useState(() => createJourneyChipGesture((direction) => latestStep.current(direction)));
  useLayoutEffect(() => {
    const copy = copyRef.current;
    if (enabled && copy) return () => gesture.reset(copy);
  }, [enabled, gesture]);

  const handlers: ButtonHTMLAttributes<HTMLButtonElement> = {
    onPointerDown(event) {
      if (enabled && copyRef.current) gesture.begin(event.currentTarget, copyRef.current, event);
    },
    onDragStart(event) { event.preventDefault(); },
    onClick(event) {
      if (enabled && gesture.allowClick(event.detail)) onOpen();
      else event.preventDefault();
    },
  };
  return { copyRef, handlers };
}
