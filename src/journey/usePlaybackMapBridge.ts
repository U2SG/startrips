import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { flightOrigin, openAtMarker, returnToMarker, visibleFrame, type PlaybackMarker } from "./mobilePlaybackFlight";
import { springElementTo } from "../motion/springElement";
import { playbackMapBridgeBoundary, resolvePlaybackMapBridge, type PlaybackBridgeRect } from "./playbackMapBridge";
import type { JourneyPlaybackDirector } from "./useJourneyPlaybackDirector";
import type { Journey } from "./types";

/** Presentation adapter only. Playback still selects every beat and duration. */
export function usePlaybackMapBridge(input: {
  journey: Journey | null;
  director: JourneyPlaybackDirector;
  root: RefObject<HTMLDivElement | null>;
  reduceMotion: boolean;
  locate?: PlaybackMarker;
  commitSpatial: (arrivingFromTravel: boolean) => void;
}) {
  const { journey, director, root, reduceMotion, commitSpatial, locate } = input;
  const { stepIndex, steps, intentRevision, getIntentRevision, invalidatePresentation, paused } = director;
  const previous = useRef<{ journey: Journey | null; stepIndex: number; intent: number } | null>(null);
  const arrivalLatch = useRef<{ journeyId: string; stepIndex: number; intent: number } | null>(null);
  const commitSpatialRef = useRef(commitSpatial);
  commitSpatialRef.current = commitSpatial;
  const mediaRect = useRef<{ stepIndex: number; rect: PlaybackBridgeRect | null } | null>(null);
  const boundary = useMemo(() => {
    const before = previous.current;
    if (!journey || !before || before.journey !== journey || before.intent !== intentRevision
      || before.stepIndex + 1 !== stepIndex) return null;
    return playbackMapBridgeBoundary(journey, steps[before.stepIndex], steps[stepIndex]);
  }, [intentRevision, journey, stepIndex, steps]);
  const naturallyArrivingFromTravel = useMemo(() => {
    const before = previous.current;
    if (!journey || !before || before.journey?.id !== journey.id || before.intent !== intentRevision
      || before.stepIndex + 1 !== stepIndex) return false;
    const from = steps[before.stepIndex];
    const to = steps[stepIndex];
    return from?.kind === "travel" && to?.kind === "stop" && from.to === to.pointIndex;
  }, [intentRevision, journey, stepIndex, steps]);
  const arrivingFromTravel = naturallyArrivingFromTravel || Boolean(
    journey && arrivalLatch.current?.journeyId === journey.id
      && arrivalLatch.current.stepIndex === stepIndex
      && arrivalLatch.current.intent === intentRevision,
  );
  useLayoutEffect(() => {
    if (naturallyArrivingFromTravel && journey) {
      arrivalLatch.current = { journeyId: journey.id, stepIndex, intent: intentRevision };
    }
  }, [intentRevision, journey, naturallyArrivingFromTravel, stepIndex]);
  useLayoutEffect(() => {
    previous.current = { journey, stepIndex, intent: intentRevision };
  }, [intentRevision, journey, stepIndex]);
  useLayoutEffect(() => {
    // Invalidate synchronously, before any pending spring can commit ownership.
    const invalidate = () => invalidatePresentation();
    window.addEventListener("orientationchange", invalidate);
    window.screen.orientation?.addEventListener("change", invalidate);
    return () => {
      window.removeEventListener("orientationchange", invalidate);
      window.screen.orientation?.removeEventListener("change", invalidate);
    };
  }, [invalidatePresentation]);
  const isCurrent = useCallback(() => getIntentRevision() === intentRevision, [getIntentRevision, intentRevision]);
  const marker = useCallback((index: number) => {
    const point = journey?.routePoints[index];
    return journey && point && locate ? locate(journey.id, point.id) : null;
  }, [journey, locate]);
  const opening = useRef<HTMLDivElement | null>(null);
  const seen = useRef<HTMLElement | null>(null);
  const flight = useRef<Animation | undefined>(undefined);
  useLayoutEffect(() => {
    const step = steps[stepIndex];
    const aperture = opening.current;
    if (aperture && aperture !== seen.current && locate && step?.kind === "stop" && !paused && isCurrent()) {
      flight.current = openAtMarker(aperture, marker(step.pointIndex));
    }
    seen.current = aperture;
  });
  useLayoutEffect(() => () => {
    flight.current?.cancel();
    flight.current = undefined;
  }, [isCurrent, locate, paused, stepIndex]);
  const frame = useRef<ReturnType<typeof visibleFrame>>(null);
  const recordMedia = useCallback(() => {
    frame.current = locate ? visibleFrame(root.current) : null;
    mediaRect.current = { stepIndex,
      rect: frame.current?.rect ?? root.current?.querySelector('[data-presented-asset] [aria-hidden="false"]')?.getBoundingClientRect() ?? null,
    };
  }, [locate, root, stepIndex]);
  const entrance = useCallback((element: HTMLElement) => {
    if (boundary?.direction !== "map-to-media" || !isCurrent()) return null;
    if (locate && !paused) {
      const point = marker(boundary.pointIndex);
      const from = flightOrigin(point?.getBoundingClientRect() ?? null, element.getBoundingClientRect());
      if (from) return { ...boundary, spatial: true, from: { transform: from, opacity: 0.2 },
        to: { transform: "translate3d(0px, 0px, 0px) scale(1)", opacity: 1 } };
    }
    return resolvePlaybackMapBridge({ boundary,
      place: root.current?.querySelector(".journey-playback__stop")?.getBoundingClientRect() ?? null,
      media: element.getBoundingClientRect(), reduceMotion: reduceMotion || paused,
    });
  }, [boundary, isCurrent, locate, marker, paused, reduceMotion, root]);
  useLayoutEffect(() => {
    const previous = frame.current;
    if (boundary?.direction !== "media-to-map") {
      if (steps[stepIndex]?.kind !== "media") frame.current = null;
      return;
    }
    frame.current = null;
    if (!previous || !locate || !root.current || paused || !isCurrent()
      || mediaRect.current?.stepIndex !== stepIndex - 1) return;
    return returnToMarker(previous, marker(boundary.pointIndex), root.current);
  }, [boundary, isCurrent, locate, marker, paused, root, stepIndex, steps]);
  useLayoutEffect(() => {
    let cancelled = false;
    const commit = () => { if (!cancelled && isCurrent()) commitSpatialRef.current(arrivingFromTravel); };
    if (boundary?.direction !== "media-to-map") { commit(); return; }
    const element = root.current?.querySelector<HTMLElement>(
      ".journey-playback__travel, .journey-playback__stop, .journey-playback__outro, .journey-playback__home",
    );
    const bridge = resolvePlaybackMapBridge({ boundary,
      place: element?.getBoundingClientRect() ?? null,
      media: mediaRect.current?.stepIndex === stepIndex - 1 ? mediaRect.current.rect : null,
      reduceMotion: reduceMotion || paused,
    });
    // The director already authorized this spatial beat. Commit its target in
    // the layout phase, before its timer can advance; the spring only presents
    // that destination. A fast nearby travel beat can end before the spring
    // settles, and cancelling that visual must not cancel the spatial intent.
    commit();
    if (!element || !bridge.spatial || !isCurrent()) return;
    element.style.transform = bridge.from.transform;
    element.style.opacity = String(bridge.from.opacity);
    const motion = springElementTo(element, bridge.to, { owner: `playback-map:${intentRevision}:${stepIndex}` });
    // No asynchronous focus commit survives seek/exit/step replacement.
    void motion.finished.catch(() => undefined);
    return () => {
      cancelled = true;
      motion.cancel();
      element.style.transform = "";
      element.style.opacity = "";
    };
  }, [arrivingFromTravel, boundary, intentRevision, isCurrent, journey, paused, reduceMotion, root, stepIndex]);
  return { opening, entrance, isCurrent, recordMedia, boundary, arrivingFromTravel };
}
