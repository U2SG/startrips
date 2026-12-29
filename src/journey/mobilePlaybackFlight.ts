import { dimensions, surface, type MemorySurface } from "./memoryFrame";
import { playMemorySplat } from "./memorySplat";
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

type FlightTarget = SVGElement | "overview" | null;
function projectedOrigin(marker: FlightTarget, rect: PlaybackBridgeRect) {
  if (marker === "overview") return undefined;
  const box = marker?.getBoundingClientRect();
  if (!marker || !box || !flightOrigin(box, rect)) return null;
  return { x: box.left + box.width / 2, y: box.top + box.height / 2, marker };
}

// Called only after the existing video readiness/trim gate. The slot's
// spring still owns presentation and transport. Only its pixels dissolve.
export function openVideoAtMarker(slot: HTMLElement, marker: FlightTarget) {
  const element = slot.querySelector("video");
  const host = slot.closest<HTMLElement>(".journey-playback");
  const stage = slot.offsetParent?.getBoundingClientRect();
  if (!element || !host || !stage || element.readyState < 2) return;
  // The waiting slot can still carry a spring transform. Use its resting
  // inset, not the larger stage or a transient scaled rectangle.
  const rect = { left: stage.left + slot.offsetLeft, top: stage.top + slot.offsetTop,
    width: slot.offsetWidth, height: slot.offsetHeight };
  const anchor = projectedOrigin(marker, rect);
  if (anchor === null) return;
  return playMemorySplat(host, { element, rect }, "arrive", anchor, element);
}

// A Stop can already display the decoded first image. Fly the aperture once,
// leaving its inner frame at the exact geometry the first media slot inherits.
export function openAtMarker(aperture: HTMLElement, marker: FlightTarget) {
  const element = aperture.querySelector("img");
  const rect = (element ?? aperture).getBoundingClientRect();
  const anchor = projectedOrigin(marker, rect);
  if (anchor === null) return;
  const host = aperture.closest<HTMLElement>(".journey-playback");
  if (host && element) {
    const splat = playMemorySplat(host, { element, rect }, "arrive", anchor, aperture);
    if (splat) return splat;
  }
  const from = marker && marker !== "overview" && flightOrigin(marker.getBoundingClientRect(), rect);
  if (!from) return;
  return aperture.animate([
    { transform: from, opacity: 0.2 },
    { transform: "translate3d(0,0,0) scale(1)", opacity: 1 },
  ], { duration: motionTokens.tiers.content, easing: flightEasing() });
}

export function visibleFrame(root: HTMLElement | null) {
  const element = root?.querySelector<MemorySurface>(
    '[data-opening-asset] img, [data-media-slot][aria-hidden="false"] > :is(img,video,canvas)',
  );
  return element ? { element, rect: element.getBoundingClientRect() } : null;
}

// Keep just the displayed pixels during the reverse flight. No extra signed URL,
// decoder, React tree or transport survives the handoff to the globe.
export function returnToMarker(
  frame: ReturnType<typeof visibleFrame>, marker: FlightTarget, host: HTMLElement,
) {
  if (!frame || !marker) return;
  const { element, rect } = frame;
  const anchor = projectedOrigin(marker, rect);
  if (anchor === null) return;
  const [width, height] = dimensions(element);
  if (!width || !height) return;
  const scale = Math.min(1, Math.min(rect.width / width, rect.height / height) * window.devicePixelRatio);
  const context = surface(width * scale, height * scale);
  if (!context) return;
  const { canvas } = context;
  try {
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
  } catch {
    // Safari may already have released an ended video.
    return;
  }
  return playMemorySplat(host, { element: canvas, rect }, "return", anchor)?.cancel;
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
