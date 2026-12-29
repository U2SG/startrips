import { flushSync } from "react-dom";
import { onMotionPreferenceChange, prefersReducedMotion } from "../preferences";
import { stepSpring, type SpringValue } from "../springElement";
import { motionTokens } from "../tokens";

type ViewTransitionHandle = {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition: () => void;
};

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => ViewTransitionHandle;
};

let activeCardTransition: ViewTransitionHandle | null = null;

function skipActiveCardTransition() {
  const transition = activeCardTransition;
  activeCardTransition = null;
  transition?.skipTransition();
}

/**
 * ML-04 Shared-Element Morph.
 *
 * Morphs the clicked journey rail card into the active journey card using the
 * View Transitions API. The rail card carries the `journey-card` view name in
 * the old snapshot, and the active card carries it in the new snapshot, so the
 * browser interpolates geometry between the two. Falls back to a plain state
 * update when the API or reduced motion is unavailable.
 */
export function morphJourneyCard(
  source: HTMLElement | null,
  hasExistingActiveCard: boolean,
  update: () => void,
): void {
  skipActiveCardTransition();
  const doc = document as ViewTransitionDocument;
  if (
    !doc.startViewTransition
    || prefersReducedMotion()
    // Switching two already-mounted cards needs no geometry transfer.
    // A full-document snapshot here would freeze the interactive globe.
    || hasExistingActiveCard
    || !source
  ) {
    update();
    return;
  }
  source.style.viewTransitionName = "journey-card";
  const transition = doc.startViewTransition(() => {
    // The new snapshot must not contain the source card's view name twice.
    source.style.viewTransitionName = "";
    if (activeCardTransition === transition) flushSync(update);
  });
  activeCardTransition = transition;
  // Skipping an obsolete snapshot rejects ready independently of finished.
  void transition.ready.catch(() => undefined);
  const clearTransition = () => {
    if (activeCardTransition === transition) activeCardTransition = null;
  };
  void transition.finished.then(clearTransition, clearTransition);
}

export type SharedElementMorphOptions = {
  source: HTMLElement | null;
  resolveTarget: () => HTMLElement | null;
  update: () => void;
  /** Called after the destination is committed, before it can paint. */
  afterUpdate?: () => void;
  name: string;
  /** Atlas cover and its own Story page share one reversible path. */
  coverFlight?: {
    assetId: string;
    direction: "open" | "return";
    scatter?: (source: HTMLElement, picture: DOMRect, opening: boolean, plane: HTMLElement) => (() => void) | undefined;
  };
  durationMs?: number;
  /** A signed video read/seek can take longer than the geometry animation. */
  readinessTimeoutMs?: number;
  /** Keep a decoded snapshot while an asynchronous media target seeks even
   * when the viewer requests reduced motion. No geometry animation runs. */
  holdSnapshotForReducedMotion?: boolean;
  /** The destination's picture bounds before it is decoded. Used only by the
   * reduced-motion snapshot so it can fill the new stage while waiting. */
  resolvePendingTargetBounds?: () => DOMRect | null;
  /** Keep the source while an asynchronous target is loading, only for as
   * long as the caller's original destination is still the current intent. */
  isTargetCurrent?: () => boolean;
  /** Presentation-only geometry may be created for a handoff. Tie its lifetime
   * to this morph owner rather than introducing a second cleanup timer. */
  onCleanup?: () => void;
  /** Other pixels representing the source frame must leave with the source. */
  claimSource?: () => HTMLElement | readonly HTMLElement[] | null;
  /**
   * #489 C/V6: the destination that is not presentable YET. `update()` reveals
   * the destination surface, and its picture starts painting the moment the
   * browser decodes it - which is before the readiness attribute that lets
   * `resolveTarget` claim it. The recorded reveal-then-hide-then-smaller-reopen
   * is exactly that window: the final picture painted at its final geometry,
   * then this primitive hid it and flew a clone in from the source. Returning
   * the destination's own element here lets the morph own it from the update
   * onwards, so it never paints ahead of the handoff. Kept resolvable on
   * purpose: the claim suppresses painting without making `canPresent` reject
   * it, so the morph still lands on it.
   */
  claimDestination?: () => HTMLElement | readonly HTMLElement[] | null;
};

let cancelActiveMorph: (() => void) | null = null;
let activeCover: { name: string; assetId: string; sample(): SpringValue } | null = null;

export function cancelSharedElementMorph(): void {
  cancelActiveMorph?.();
}

/**
 * #18 complete shared-element primitive.
 *
 * Owns one source clone and one destination, rather than a document snapshot.
 * The Atlas card has its own view-transition-name; a document transition here
 * would also lift that whole card above the Story's backdrop. Keep
 * View Transitions for morphJourneyCard, and use an element-only handoff here.
 */
type MorphScrollContainer = { contains: (node: Node | null) => boolean };

/**
 * #429: a scroll only invalidates a live morph when it can actually move the
 * geometry being interpolated - the document scroller, or a scroll container
 * that holds the source or the already-resolved target. A scroll inside an
 * unrelated subtree cannot. The Route Point context panel owns its own
 * `overflow-y` and, in the compact layout where its content exceeds the
 * panel's max height, a scroll event is routinely still queued when its entry
 * is clicked; that scroll would otherwise reach the capture-phase listener and
 * destroy the observation aperture the same click just published.
 */
export function scrollInvalidatesSharedElementMorph(
  scrolled: MorphScrollContainer | null,
  documentScroller: boolean,
  source: Node,
  target: Node | null,
): boolean {
  if (documentScroller) return true;
  if (!scrolled) return false;
  return scrolled.contains(source) || (target !== null && scrolled.contains(target));
}

export function runSharedElementMorph({
  source,
  resolveTarget,
  update,
  afterUpdate,
  name,
  coverFlight,
  durationMs = motionTokens.tiers.content,
  readinessTimeoutMs = durationMs,
  holdSnapshotForReducedMotion = false,
  resolvePendingTargetBounds,
  isTargetCurrent,
  onCleanup,
  claimSource,
  claimDestination,
}: SharedElementMorphOptions): () => void {
  // A rail-to-card snapshot may still be above the document when Story opens.
  // End that snapshot before the media clone takes ownership of the handoff.
  skipActiveCardTransition();
  // A close or a newer selection always wins, including non-animated updates.
  // Never discard the user's state update because an older morph is active.
  const handoff = coverFlight && activeCover?.name === name && activeCover.assetId === coverFlight.assetId
    ? activeCover.sample() : undefined;
  cancelActiveMorph?.();
  let stopScatter: (() => void) | undefined;
  let externalCleanupDone = false;
  const cleanupExternal = () => {
    if (externalCleanupDone) return;
    externalCleanupDone = true;
    stopScatter?.();
    onCleanup?.();
  };
  const updateWithoutMorph = () => {
    try {
      if (afterUpdate) flushSync(update);
      else update();
      afterUpdate?.();
    } finally { cleanupExternal(); }
  };
  const reducedMotion = prefersReducedMotion();
  if (!source || typeof document === "undefined" || (reducedMotion && !holdSnapshotForReducedMotion)) {
    updateWithoutMorph();
    return () => undefined;
  }
  const sourceRect = mediaRect(source);
  if (!canPresent(source, sourceRect) || typeof source.cloneNode !== "function") {
    updateWithoutMorph();
    return () => undefined;
  }

  const clone = snapshotSource(source);
  if (!clone) {
    updateWithoutMorph();
    return () => undefined;
  }
  // A clone must never resolve as the destination or enter keyboard focus.
  for (const node of [clone, ...clone.querySelectorAll<HTMLElement>("*")]) {
    node.removeAttribute("id");
    node.removeAttribute("data-shared-media-id");
    node.removeAttribute("data-shared-journey-cover");
    node.removeAttribute("role");
    node.setAttribute("tabindex", "-1");
    node.style.viewTransitionName = "none";
  }
  clone.dataset.sharedElementClone = name;
  clone.setAttribute("aria-hidden", "true");
  clone.inert = true;
  const computed = getComputedStyle(source);
  const openingFrame = coverFlight?.direction === "open" ? source.parentElement : null;
  const aperture = openingFrame ? getComputedStyle(openingFrame) : null;
  Object.assign(clone.style, {
    position: "fixed",
    zIndex: "2147483000",
    pointerEvents: "none",
    margin: "0",
    left: `${sourceRect.left}px`,
    top: `${sourceRect.top}px`,
    width: `${sourceRect.width}px`,
    height: `${sourceRect.height}px`,
    maxWidth: "none",
    maxHeight: "none",
    // mediaRect already removes contain letterboxing. Cover works at that
    // aspect ratio and also recreates the crop when returning to a card.
    objectFit: computed.objectFit === "contain" || computed.objectFit === "scale-down" ? "cover" : computed.objectFit,
    objectPosition: computed.objectPosition,
    // While the Story read settles, the still is exactly the clipped card.
    borderRadius: aperture?.borderRadius ?? computed.borderRadius,
    ...(aperture ? {
      maskImage: aperture.maskImage, maskComposite: aperture.maskComposite,
      maskSize: aperture.maskSize, maskPosition: aperture.maskPosition, maskRepeat: aperture.maskRepeat,
    } : {}),
    transform: "none",
    transformOrigin: "top left",
    boxSizing: "border-box",
  });
  document.body.appendChild(clone);

  const previousSourceVisibility = source.style.visibility;
  source.style.visibility = "hidden";
  let target: HTMLElement | null = null;
  let previousTargetVisibility = "";
  const claimed = new Map<HTMLElement, { opacity: string; pageId: string | undefined }>();
  let animation: Animation | null = null;
  let observer: MutationObserver | null = null;
  let readinessTimer = 0;
  let stopMotionPreference: () => void = () => undefined;
  let settled = false;
  const claimNodes = (nodes: HTMLElement | readonly HTMLElement[] | null | undefined) => {
    for (const element of nodes ? (nodes instanceof HTMLElement ? [nodes] : nodes) : []) {
      if (!element.isConnected) continue;
      if (!claimed.has(element)) claimed.set(element, {
        // #555: a page is identified by presentation; one asset can be two pages.
        opacity: element.style.opacity, pageId: element.dataset.mediaPresentationId ?? element.dataset.mediaPageId,
      });
      if (element.style.opacity !== "0") element.style.opacity = "0";
    }
  };
  claimNodes(claimSource?.());
  const releaseClaim = () => {
    for (const [element, original] of claimed) {
      if ((element.dataset.mediaPresentationId ?? element.dataset.mediaPageId) === original.pageId) element.style.opacity = original.opacity;
      else element.style.removeProperty("opacity");
    }
    claimed.clear();
  };
  /** Own the destination before it can paint, not after it already has. */
  const claimPendingDestination = () => {
    if (settled || !claimDestination) return;
    claimNodes(claimDestination());
  };
  const positionReducedSnapshot = () => {
    if (!reducedMotion || !resolvePendingTargetBounds) return;
    const bounds = resolvePendingTargetBounds();
    if (!bounds || !hasRenderableRect(bounds)) return;
    const scale = Math.min(bounds.width / sourceRect.width, bounds.height / sourceRect.height);
    const width = sourceRect.width * scale;
    const height = sourceRect.height * scale;
    const cssPx = (value: number) => `${Math.round(value * 100) / 100}px`;
    const geometry = {
      left: cssPx(bounds.left + (bounds.width - width) / 2),
      top: cssPx(bounds.top + (bounds.height - height) / 2),
      width: cssPx(width), height: cssPx(height),
    };
    for (const key of ["left", "top", "width", "height"] as const) {
      if (clone.style[key] !== geometry[key]) clone.style[key] = geometry[key];
    }
  };
  const cleanup = () => {
    if (settled) return;
    settled = true;
    window.clearTimeout(readinessTimer);
    observer?.disconnect();
    stopMotionPreference();
    animation?.cancel();
    if (source.style.visibility === "hidden") source.style.visibility = previousSourceVisibility;
    if (target?.style.visibility === "hidden") target.style.visibility = previousTargetVisibility;
    releaseClaim();
    clone.remove();
    window.removeEventListener("pointerdown", onTakeover, true);
    window.removeEventListener("resize", cleanup);
    window.removeEventListener("orientationchange", cleanup);
    window.removeEventListener("blur", cleanup);
    document.removeEventListener("scroll", onScroll, true);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (cancelActiveMorph === cleanup) {
      activeCover = null;
      cancelActiveMorph = null;
    }
    cleanupExternal();
  };
  const onVisibilityChange = () => { if (document.hidden) cleanup(); };
  const onScroll = (event: Event) => {
    const scrolled = event.target;
    if (scrollInvalidatesSharedElementMorph(
      scrolled instanceof Element ? scrolled : null,
      scrolled === document || scrolled === document.scrollingElement,
      source,
      target,
    )) cleanup();
  };
  const advance = () => {
    if (settled) return;
    if (isTargetCurrent && !isTargetCurrent()) {
      cleanup();
      return;
    }
    claimNodes(claimSource?.());
    claimPendingDestination();
    const candidate = resolveTarget();
    if (target) {
      if (candidate !== target || !target.isConnected) cleanup();
      return;
    }
    const targetRect = candidate ? mediaRect(candidate) : null;
    if (!candidate || !targetRect || !canPresent(candidate, targetRect)) {
      if (!isTargetCurrent) cleanup();
      else {
        claimPendingDestination();
        positionReducedSnapshot();
      }
      return;
    }
    target = candidate;
    window.clearTimeout(readinessTimer);
    previousTargetVisibility = target.style.visibility;
    // The claimed page and the target stay visually suppressed until the clone
    // finishes. A live video must not paint or accept native input under it.
    target.style.visibility = "hidden";
    if (reducedMotion) { cleanup(); return; }
    if (typeof clone.animate !== "function") {
      cleanup();
      return;
    }
    const framesFor = (destination: DOMRect) => [
        { left: `${sourceRect.left}px`, top: `${sourceRect.top}px`,
          width: `${sourceRect.width}px`, height: `${sourceRect.height}px`, borderRadius: computed.borderRadius },
        { left: `${destination.left}px`, top: `${destination.top}px`,
          width: `${destination.width}px`, height: `${destination.height}px`, borderRadius: getComputedStyle(candidate).borderRadius },
      ];
    try {
      if (coverFlight) {
        const opening = coverFlight.direction === "open";
        const card = opening ? sourceRect : targetRect;
        const picture = opening ? targetRect : sourceRect;
        const frame = opening ? openingFrame : candidate.parentElement;
        const flight = animateCover(clone, card, picture, frame, opening, handoff);
        animation = flight.animation;
        stopScatter = coverFlight.scatter?.(source, picture, opening, clone);
        activeCover = { name, assetId: coverFlight.assetId, sample: flight.sample };
      } else {
        animation = clone.animate(framesFor(targetRect), {
          duration: durationMs, easing: motionTokens.easings.easeOut, fill: "forwards",
        });
      }
      void animation.finished.then(cleanup, cleanup);
    } catch {
      cleanup();
    }
  };
  cancelActiveMorph = cleanup;
  // Preserve the spring sample until the reverse command can inherit it.
  const onTakeover = (event: PointerEvent) => {
    if (event.target instanceof Element && event.target.closest(".journey-story__close")) return;
    cleanup();
  };
  if (coverFlight?.scatter) window.addEventListener("pointerdown", onTakeover, true);
  window.addEventListener("resize", cleanup);
  window.addEventListener("orientationchange", cleanup);
  window.addEventListener("blur", cleanup);
  document.addEventListener("scroll", onScroll, true);
  document.addEventListener("visibilitychange", onVisibilityChange);
  stopMotionPreference = onMotionPreferenceChange((reduced) => { if (reduced) cleanup(); });
  // Waiting for a destination is bounded. Video callers can allow seek/decode
  // longer than the geometry motion and publish a recoverable error first.
  readinessTimer = window.setTimeout(cleanup, readinessTimeoutMs);
  try {
    flushSync(update);
    if (settled) return cleanup;
    // Synchronous, before the browser can paint the commit that just revealed
    // the destination surface.
    claimPendingDestination();
    afterUpdate?.();
    observer = new MutationObserver(advance);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["data-shared-media-id", "data-media-page-id", "data-media-presentation-id", "data-media-page-ready", "data-media-incoming", "data-video-handoff-ready", "role", "hidden", "aria-hidden", "src", "style", "class"] });
    advance();
  } catch (error) {
    cleanup();
    throw error;
  }
  return cleanup;
}

type PictureBox = Pick<DOMRect, "left" | "top" | "width" | "height">;

/** The full, contained picture is the plane. Recreate the centred object-fit:
 * cover crop with insets, so even a portrait in a wide card never stretches.
 * Both directions use the same curve, including the tangent at a reversal. */
export function coverFlightGeometry(card: PictureBox, picture: PictureBox, position: number, arched: boolean) {
  const fit = Math.max(card.width / picture.width, card.height / picture.height);
  const scale = fit ** (1 - position);
  const crop = Math.max(0, Math.min(1, 1 - position));
  const dx = picture.left + picture.width / 2 - card.left - card.width / 2;
  const dy = picture.top + picture.height / 2 - card.top - card.height / 2;
  const lift = Math.min(Math.hypot(dx, dy) * .16, Math.max(0, card.top * .7));
  const x = card.left + card.width / 2 + dx * position - picture.width * scale / 2;
  const y = card.top + card.height / 2 + dy * position - picture.height * scale / 2
    - lift * 4 * position * (1 - position);
  const insetX = Math.max(0, picture.width - card.width / fit) * crop / 2;
  const insetY = Math.max(0, picture.height - card.height / fit) * crop / 2;
  // The arched figure in living-atlas-polish.css rounds only the top edge.
  const rx = arched ? card.width / 2 * crop / fit : 0;
  const ry = arched ? Math.min(card.height * .46, 210) * crop / fit : 0;
  return { x, y, scale, insetX, insetY, rx, ry };
}

function animateCover(
  clone: HTMLElement, card: DOMRect, picture: DOMRect, frame: HTMLElement | null,
  opening: boolean, handoff?: SpringValue,
) {
  const aperture = frame ? getComputedStyle(frame) : null;
  const arched = Boolean(aperture && aperture.borderTopLeftRadius !== "0px" && !frame?.closest(".mobile-v2__sheet"));
  const mask = aperture && aperture.maskImage !== "none" ? aperture.maskImage : null;
  const initial = handoff ?? { position: opening ? 0 : 1, velocity: 0 };
  const destination = opening ? 1 : 0;
  const rate = motionTokens.tiers.content / motionTokens.tiers.journey;
  const sample = (seconds: number) => stepSpring(initial, destination, seconds * rate);
  // Sample the shared spring once, to rest. WAAPI owns playback without a
  // layout read or a per-frame JS observer update. Sample its live clock on
  // reversal so closing mid-flight keeps the current position and momentum.
  const frames: Keyframe[] = [];
  const hz = 60;
  for (let i = 0; i <= hz * 2; i++) {
    const { position, velocity } = sample(i / hz);
    const settled = Math.abs(position - destination) < .0001 && Math.abs(velocity) < .001;
    const { x, y, scale, insetX, insetY, rx, ry } = coverFlightGeometry(
      card, picture, settled ? destination : position, arched,
    );
    // In the card crop, use the figure's actual mask. Fill its soft edges
    // with a uniform alpha layer, then drop the mask for the open picture.
    const reveal = Math.max(0, Math.min(1, position * 3));
    const ink = `rgb(0 0 0 / ${reveal})`;
    frames.push({
      transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})`,
      clipPath: `inset(${insetY}px ${insetX}px round ${rx}px ${rx}px 0 0 / ${ry}px ${ry}px 0 0)`,
      ...(mask ? {
        maskImage: reveal < 1 ? `linear-gradient(${ink}, ${ink}), ${mask}` : "none",
        maskSize: reveal < 1 ? `${picture.width - 2 * insetX}px ${picture.height - 2 * insetY}px` : "100% 100%",
      } : {}),
    });
    if (settled) break;
  }
  Object.assign(clone.style, {
    left: "0", top: "0", width: `${picture.width}px`, height: `${picture.height}px`,
    borderRadius: "0", maskImage: "none",
    ...(mask ? { maskComposite: `add, ${aperture?.maskComposite}`, maskPosition: "center", maskRepeat: "no-repeat" } : {}),
  });
  const animation = clone.animate(frames, { duration: (frames.length - 1) * 1000 / hz, fill: "both" });
  return { animation, sample: () => sample(Number(animation.currentTime) / 1000) };
}

function snapshotSource(source: HTMLElement): HTMLElement | null {
  if (source instanceof HTMLCanvasElement) {
    if (!source.width || !source.height) return null;
    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    try {
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(source, 0, 0);
      return canvas;
    } catch { return null; }
  }
  if (source instanceof HTMLVideoElement) {
    if (source.readyState < 2 || !source.videoWidth || !source.videoHeight) return null;
    const canvas = document.createElement("canvas");
    canvas.width = source.videoWidth;
    canvas.height = source.videoHeight;
    try {
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(source, 0, 0);
      return canvas;
    } catch { return null; }
  }
  const clone = source.cloneNode(true) as HTMLElement;
  if (source instanceof HTMLImageElement && clone instanceof HTMLImageElement) {
    clone.removeAttribute("srcset");
    clone.src = source.currentSrc || source.src;
  }
  return clone;
}

/** Contained photos have letterboxing in their DOM box; hand off at the pixels,
 * otherwise a cover-cropped clone would snap when the real image is revealed. */
function mediaRect(element: HTMLElement): DOMRect {
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const width = element instanceof HTMLImageElement ? element.naturalWidth
    : element instanceof HTMLVideoElement ? element.videoWidth
      : element instanceof HTMLCanvasElement ? element.width : 0;
  const height = element instanceof HTMLImageElement ? element.naturalHeight
    : element instanceof HTMLVideoElement ? element.videoHeight
      : element instanceof HTMLCanvasElement ? element.height : 0;
  if (!width || !height || (style.objectFit !== "contain" && style.objectFit !== "scale-down")) return rect;
  const scale = Math.min(rect.width / width, rect.height / height, style.objectFit === "scale-down" ? 1 : Infinity);
  const paintedWidth = width * scale, paintedHeight = height * scale;
  const [x = "50%", y = "50%"] = style.objectPosition.split(/\s+/);
  const offset = (value: string, space: number) => value.endsWith("%") ? space * Number.parseFloat(value) / 100
    : value === "center" ? space / 2 : value === "right" || value === "bottom" ? space
      : Number.parseFloat(value) || 0;
  return new DOMRect(rect.left + offset(x, rect.width - paintedWidth), rect.top + offset(y, rect.height - paintedHeight), paintedWidth, paintedHeight);
}

function canPresent(element: HTMLElement, rect: DOMRect) {
  if (element instanceof HTMLImageElement && (!element.complete || !element.naturalWidth)) return false;
  if (element instanceof HTMLVideoElement && element.readyState < 2) return false;
  // The visible Atlas card content is aria-hidden because its hit-area button
  // supplies the accessible name. ARIA exclusion does not mean unpainted.
  return element.isConnected && !element.closest("[hidden]")
    && getComputedStyle(element).visibility !== "hidden"
    && hasRenderableRect(rect) && isViewportVisible(rect);
}

function hasRenderableRect(rect: DOMRect) {
  return rect.width > 1 && rect.height > 1;
}

function isViewportVisible(rect: DOMRect) {
  return rect.right > 0
    && rect.bottom > 0
    && rect.left < window.innerWidth
    && rect.top < window.innerHeight;
}
