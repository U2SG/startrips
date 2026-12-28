import { onMotionPreferenceChange } from "../motion/preferences";
import { springLinearEasing } from "../motion/springElement";
import { motionTokens } from "../motion/tokens";
import type { PlaybackBridgeRect } from "./playbackMapBridge";

export type PlaybackMarker = (journey: string, point: string) => SVGElement | null;

export function flightOrigin(marker: PlaybackBridgeRect | null, frame: PlaybackBridgeRect, viewport: Pick<Window, "innerWidth" | "innerHeight"> = window) {
  if (!marker || marker.width <= 0 || marker.height <= 0 || frame.width <= 0 || frame.height <= 0) return null;
  const x = marker.left + marker.width / 2;
  const y = marker.top + marker.height / 2;
  if (!(x >= 0 && x <= viewport.innerWidth && y >= 0 && y <= viewport.innerHeight)) return null;
  const dx = x - frame.left - frame.width / 2;
  const dy = y - frame.top - frame.height / 2;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return `translate3d(${dx}px, ${dy}px, 0px) scale(0.085)`;
}

const curve = springLinearEasing();
function flightEasing() {
  return CSS.supports("animation-timing-function", curve) ? curve : motionTokens.easings.easeOutSoft;
}

// A Stop can already display the decoded first image. Fly the aperture once,
// leaving its inner frame at the exact geometry the first media slot inherits.
export function openAtMarker(aperture: HTMLElement, marker: SVGElement | null) {
  const from = flightOrigin(marker?.getBoundingClientRect() ?? null, aperture.getBoundingClientRect());
  if (!from) return;
  return aperture.animate([
    { transform: from, opacity: 0.2 },
    { transform: "translate3d(0,0,0) scale(1)", opacity: 1 },
  ], { duration: motionTokens.tiers.content, easing: flightEasing() });
}

type Surface = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;
export function visibleFrame(root: HTMLElement | null) {
  const element = root?.querySelector<Surface>(
    '[data-opening-asset] img, [data-media-slot][aria-hidden="false"] > :is(img,video,canvas)',
  );
  return element ? { element, rect: element.getBoundingClientRect() } : null;
}

// Keep just the displayed pixels during the reverse flight. No extra signed URL,
// decoder, React tree or transport survives the handoff to the globe.
export function returnToMarker(
  frame: ReturnType<typeof visibleFrame>, marker: SVGElement | null, host: HTMLElement,
) {
  if (!frame || !marker) return;
  const { element, rect } = frame;
  const to = flightOrigin(marker.getBoundingClientRect(), rect);
  if (!to) return;
  const width = element instanceof HTMLVideoElement ? element.videoWidth
    : element instanceof HTMLImageElement ? element.naturalWidth : element.width;
  const height = element instanceof HTMLVideoElement ? element.videoHeight
    : element instanceof HTMLImageElement ? element.naturalHeight : element.height;
  if (!width || !height) return;
  const scale = Math.min(1, Math.min(rect.width / width, rect.height / height) * window.devicePixelRatio);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) return;
  try {
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
  } catch {
    // Safari may already have released an ended video.
    return;
  }
  canvas.className = "journey-playback-flight";
  canvas.setAttribute("aria-hidden", "true");
  Object.assign(canvas.style, {
    pointerEvents: "none", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
  });
  host.appendChild(canvas);
  const animation = canvas.animate([
    { transform: "translate3d(0,0,0) scale(1)", opacity: 1 },
    { transform: to, opacity: 0 },
  ], { duration: motionTokens.tiers.content, easing: flightEasing(), fill: "forwards" });
  const cancel = () => {
    animation.cancel();
    canvas.remove();
    off();
    window.removeEventListener("resize", cancel);
    window.removeEventListener("pointerdown", cancel, true);
    window.removeEventListener("keydown", cancel, true);
  };
  const off = onMotionPreferenceChange(cancel);
  window.addEventListener("resize", cancel);
  window.addEventListener("pointerdown", cancel, true);
  window.addEventListener("keydown", cancel, true);
  void animation.finished.then(cancel, cancel);
  return cancel;
}

// Read just the active projected leg. Its geometry moves with the camera,
// including clipping at the limb. The director is the sole playback clock.
export function lightTravelLeg(
  root: HTMLElement, journeyId: string, from: number, to: number,
  readBudget: () => { fullDurationMs: number; remainingMs: number } | null,
) {
  const group = root.ownerDocument.querySelector<SVGGElement>(
    `.particle-earth-route[data-journey-route="${CSS.escape(journeyId)}"]`,
  );
  if (!group || from < 0 || to <= from) return;
  const legs = group.querySelectorAll<SVGPathElement>(".particle-earth-route__leg");
  if (to > legs.length) return;
  const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  dot.setAttribute("aria-hidden", "true");
  dot.setAttribute("pointer-events", "none");
  dot.setAttribute("r", "3");
  dot.setAttribute("fill", "#fff7e4");
  dot.setAttribute("stroke", "currentColor");
  dot.setAttribute("stroke-width", "3");
  dot.setAttribute("stroke-opacity", ".55");
  dot.classList.add("journey-playback-leader");
  let frame = 0;
  function advance() {
    const budget = readBudget();
    if (!group?.isConnected || !budget || budget.fullDurationMs <= 0 || budget.remainingMs <= 0) {
      dot.remove();
      return;
    }
    const remaining = Math.min(1, budget.remainingMs / budget.fullDurationMs);
    const position = from + (to - from) * (1 - remaining ** 3);
    const index = Math.min(to - 1, Math.floor(position));
    const path = legs[index];
    const length = path.getAttribute("d") ? path.getTotalLength() : 0;
    if (length > 0) {
      const point = path.getPointAtLength(length * (position - index));
      dot.setAttribute("transform", `translate(${point.x} ${point.y})`);
      if (!dot.isConnected) group.append(dot);
    } else dot.remove();
    frame = requestAnimationFrame(advance);
  }
  advance();
  return () => { cancelAnimationFrame(frame); dot.remove(); };
}
