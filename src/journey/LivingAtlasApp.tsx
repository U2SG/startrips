import { type ComponentType, type ReactNode, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowNarrowLeft,
  IconCommand,
  IconArrowRight,
  IconDots,
  IconPhoto,
  IconPlayerPlay,
  IconPlus,
  IconRoute,
  IconShare,
  IconTimeline,
  IconUpload,
  IconWorld,
  IconX,
} from "@tabler/icons-react";
import { MobileAccountActionSlot, useAtlasCinematicIsolation } from "../auth/AuthGateway";
import { isReadOnlyAtlasView, useAtlasView, type AtlasMediaRead } from "./atlasView";
import { StartripsBrandLoader } from "../brand/StartripsBrandMark";
import { StartripsWordmarkSignatureButton } from "../brand/StartripsSignatureMoment";
import { StartripsRecoverySurface } from "../brand/StartripsRecoverySurface";
import {
  atlasBrandMomentDuration,
  consumeAtlasBrandMoment,
  resolveAtlasBrandState,
  type AtlasBrandMoment,
} from "./atlasBrandState";
import { CountUp } from "../motion/primitives/CountUp";
import { onMotionPreferenceChange, prefersReducedMotion } from "../motion/preferences";
import { waypointFacets } from "../scene/waypointFacets";
import { useJourneyChipSwipe } from "./useJourneyChipSwipe";
import { AtlasNeedle } from "./AtlasNeedle";
import { ShinyText } from "../motion/primitives/ShinyText";
import { morphJourneyCard, runSharedElementMorph } from "../motion/primitives/sharedElement";
import { LivingAtlasGlobe, type LivingAtlasGlobeProps } from "../scene/LivingAtlasGlobe";
import type { RouteArrivalBloomRequest } from "../scene/ParticleEarthScene";
import type { GlobePointPick, RouteDraftPoint } from "./routeDraft";
import {
  draftPlaybackPreviewOwnerKey,
  draftPlaybackPreviewStillOwnsComposer,
  type DraftPlaybackPreviewSnapshot,
} from "./draftPlaybackPreview";
import {
  resolveJourneyArrivalHandoff,
  type JourneySaveCallbackScope,
  type JourneySaveResult,
  type UnknownJourneyCreateAttempt,
} from "./journeySaveRecovery";
import { createArrivalBloomScope, isFirstJourneyArrival } from "./firstJourneyMoments";
import { resolveHomeNarrativeContext, type HomeNarrativeContext } from "./homeBasePrelude";
import { classifyHomeBasePeriodWrite, type HomeBasePeriod } from "./homeBase";
import {
  homeBaseInferenceEvidenceSupport,
  inferHomeBaseCandidate,
  type HomeBaseDismissal,
  type HomeBaseInferenceResult,
} from "./homeBaseInference";
import { JourneyApiError, readCommandRouterIntents, type CommandIntent } from "./journeyApi";
import { CommandBar } from "./CommandBar";
import { createPortal } from "react-dom";
import type { CommandBarComposerBridge, CommandBarStoryBridge, ShareDialogPrefill } from "./ProposalCard";
import {
  homeBaseConfirmationDraft,
  homeBaseConfirmationRequest,
  homeBaseInferenceEvidenceBoundaryAfterRecordedHistory,
  homeBaseSuggestionSharesRegion,
  inferHomeBaseCandidateWithDismissals,
  resolveHomeBasePlaceLabel,
  resolveHomeBaseSuggestion,
} from "./homeBaseSuggestion";
import { resolveHomeBaseCameraIntent, type HomeBaseCameraIntent } from "./homeBaseCameraPolicy";
import { resolveHomeBaseContext } from "./homeBaseContext";
import { EverydayFragments, type EverydayFragmentsMode } from "./EverydayFragments";
import { resolveHomeBasePresence, type HomeBaseTimelineContext, type ResolvedHomeBasePresence } from "./homeBasePresence";
import type { GlobeSemanticZoom } from "../scene/semanticZoom";
import {
  prepareQuickRecapPlaybackResult,
  quickRecapDigestsForJourney,
  quickRecapRouteGeometry,
  quickRecapStepDurationMs,
  quickRecapStepTrim,
  type PreparedQuickRecapPlayback,
} from "./quickRecapPlayback";
import { captureCover, type MemoryFrame } from "./memoryFrame";
import { MobileHorizon, canPreviewCover, releaseHorizon, scatterStoryPhoto } from "./MobileHorizon";
import type { PlaybackCameraTarget, PlaybackStep } from "./journeyPlayback";
import type { PlaybackTempo } from "./journeyPlaybackPlan";
import {
  capturePlaybackEntry,
  resolvePlaybackReturn,
  type PlaybackEntry,
  type PlaybackLogicalPosition,
  type PlaybackReturnReason,
  type StorySnapState,
} from "./playbackReturn";
import { PLAYBACK_INITIAL_TEMPO } from "./useJourneyPlaybackDirector";
import { useMediaPresentationStyle } from "./mediaPresentation";
import { deferredSurface, whenIdle } from "./deferredSurface";

// Loaded only when the chosen presentation uses the Journey Book or Stream.
const JourneyBook = lazy(() => import("./JourneyBook").then((module) => ({ default: module.JourneyBook })));
const JourneyStream = lazy(() => import("./JourneyStream").then((module) => ({ default: module.JourneyStream })));
const JourneyBook3d = lazy(() => import("./WebJourneyBook3d").then((module) => ({ default: module.JourneyBook3d })));
// Owner-only editing surfaces stay out of the entry chunk: they are fetched on
// idle once the Atlas can create or edit, and render synchronously from then on.
const { Surface: JourneyComposer, preload: preloadJourneyComposer } = deferredSurface(
  () => import("./JourneyComposer").then((module) => module.JourneyComposer),
  <div className="journey-reader-loading" role="status">正在打开旅程编辑…</div>,
);
const { Surface: ItineraryImportPanel, preload: preloadItineraryImportPanel } = deferredSurface(
  () => import("./ItineraryImportPanel").then((module) => module.ItineraryImportPanel),
  <p role="status">正在打开行程导入…</p>,
);
// Playback is reachable in every Atlas mode; it is fetched on idle and again
// when a playback starts, so its preparation phase covers any remaining wait.
const { Surface: JourneyPlaybackOverlay, preload: preloadJourneyPlaybackOverlay } = deferredSurface(
  () => import("./JourneyPlaybackOverlay").then((module) => module.JourneyPlaybackOverlay),
  <div className="journey-reader-loading" role="status">正在打开旅程回放…</div>,
);
// Story opens with a shared-element morph that needs its DOM in the same
// commit, which the idle preload provides; only an open that beats the preload
// shows the reader placeholder, and the morph then skips its missing target.
const { Surface: JourneyStory, preload: preloadJourneyStory } = deferredSurface(
  () => import("./JourneyStory").then((module) => module.JourneyStory),
  <div className="journey-reader-loading" role="status">正在打开旅程故事…</div>,
);
const { Surface: JourneyShareDialog, preload: preloadJourneyShareDialog } = deferredSurface(
  () => import("./JourneyShareDialog").then((module) => module.JourneyShareDialog),
  <div className="journey-reader-loading" role="status">正在打开分享…</div>,
);
/** A tap this recent is where the Journey was opened from (Stream's pour). */
const STORY_ORIGIN_MAX_AGE_MS = 1500;
import type { StoryLogicalObservation } from "./storyMediaPolicy";
import {
  cachedSoundtrackRead,
  prefetchSoundtrackRead,
} from "./soundtrackReadCache";
import { JourneyTrace } from "./JourneyTrace";
import { JourneyTimeline } from "./JourneyTimeline";
import { GlobeTimeScrubber, formatCursorDate } from "./GlobeTimeScrubber";
import { useGlobeTimeCursor } from "./useGlobeTimeCursor";
import { useModalFocus } from "./useModalFocus";
import { MobileSheetGrabber, useMobileSheetDetents } from "./mobileSheetDetents";
import { desktopHeaderMoreActions, desktopMoreMenuColumns, resolveDesktopRightSurface } from "./desktopAtlasChrome";
import { useAutoRouteRefresh } from "./useAutoRouteRefresh";
import { mergeAutoRouteRefresh } from "./autoRouteSnapping";
import { compactMobileLayoutMarker, useCompactMobileLayout } from "./mobileLayout";
import { useMobileSurfaceHistory } from "./useMobileSurfaceHistory";
import {
  mediaReadRefreshDelayMs,
  type MediaReadState,
} from "./mediaReadRefresh";
import {
  buildRoutePointContext,
  clearRoutePointContextSelection,
  emptyRoutePointContextSelection,
  requestRoutePointContextSelection,
  resolveRoutePointContextSelection,
  routePointContextTemporallyVisible,
  temporallyVisibleRoutePointContextRefs,
  type RoutePointContext,
  type RoutePointContextIntent,
} from "./routePointContext";
import {
  beginCrossPointReading,
  resolveCrossPointReading,
  resolveReadableCrossPointTarget,
  type CrossPointReadingIntent,
} from "./crossPointReading";
import {
  attachRecordedTrackSegments,
  currentRecordedTrackSnapshot,
  deriveJourneyStaySummaries,
  journeyOverviewRoutePointIds,
  journeyCover,
  journeySoundtrack,
  journeyVisualMedia,
  mergeJourney,
  routeSegmentSourceKey,
  sortJourneysChronologically,
  toJourneyRoutes,
  type RecordedTrackSnapshot,
} from "./journeyModel";
import { getLightEffectGradient } from "./lightEffects";
import "../styles/living-atlas-polish.css";
import type { Journey, JourneyRoute, MediaEvidenceRecord, MediaPreviewRead } from "./types";
import {
  resolvePlaceMediaObservationRect,
  selectPlaceMediaMarkerAnchor,
  selectPlaceMediaRepresentative,
  resolvePlaceMediaReturnRoutePointId,
} from "./placeMediaHandoff";

type AtlasView = "planet" | "timeline";

export function atlasEverydayEntryAvailable({
  hasClient,
  canCreate,
  canEdit,
  view,
  narrativeActive,
}: {
  hasClient: boolean;
  canCreate: boolean;
  canEdit: boolean;
  view: AtlasView;
  narrativeActive: boolean;
}) {
  return hasClient && (canCreate || canEdit) && view === "planet" && !narrativeActive;
}

export type CompactMoreAction = "journeys" | "everyday" | "import" | "share";

/**
 * The compact header holds the wordmark plus at most three icon controls:
 * account, 记录新旅程 and one overflow. The Atlas-level actions that used to
 * sit beside them as separate icons live in the 更多 sheet, in this order,
 * each under the same condition its icon had. Whether the overflow exists
 * follows the view mode, not the current rows, so an owner's header keeps the
 * same three controls in every state. A read-only view can only browse, so it
 * keeps its single 全部旅程 icon rather than a sheet with one row.
 */
export function compactHeaderOverflow({
  readOnly,
  journeyCount,
  everydayAvailable,
  canImport,
  canShare,
}: {
  readOnly: boolean;
  journeyCount: number;
  everydayAvailable: boolean;
  canImport: boolean;
  canShare: boolean;
}): { trigger: "more" | "journeys" | null; actions: CompactMoreAction[] } {
  if (readOnly) return { trigger: journeyCount > 0 ? "journeys" : null, actions: [] };
  const actions: CompactMoreAction[] = [];
  if (journeyCount > 0) actions.push("journeys");
  if (everydayAvailable) actions.push("everyday");
  if (canImport) actions.push("import");
  if (canShare && journeyCount > 0) actions.push("share");
  return { trigger: actions.length > 0 ? "more" : null, actions };
}

export function homeBaseContextActivationAvailable({
  hasHomeReader,
  view,
  storyActive,
  playbackActive,
  playbackMenuActive,
  globePickActive,
}: {
  hasHomeReader: boolean;
  view: AtlasView;
  storyActive: boolean;
  playbackActive: boolean;
  playbackMenuActive: boolean;
  globePickActive: boolean;
}) {
  return hasHomeReader
    && view === "planet"
    && !storyActive
    && !playbackActive
    && !playbackMenuActive
    && !globePickActive;
}

type AtlasNotice = { id: number; message: string };

export function atlasHomeEffectiveDate(now: Date) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function resolveOrdinaryAtlasHomePresence(
  periods: readonly HomeBasePeriod[],
  semanticZoom: GlobeSemanticZoom,
  effectiveDate: string,
): ResolvedHomeBasePresence[] {
  return resolveHomeBasePresence({
    periods,
    semanticZoom,
    timeline: { kind: "ordinary", date: effectiveDate },
  });
}

export function resolveAtlasHomeTimelineContext(input: {
  cursor: number;
  timeDomain: { minTime: number; maxTime: number } | null;
  timelineRevision: number;
  hasExplicitSelection: boolean;
  effectiveDate: string;
}): HomeBaseTimelineContext {
  if (!input.timeDomain) return { kind: "ordinary", date: input.effectiveDate };
  if (input.cursor < 1 || input.hasExplicitSelection) {
    return { kind: "date", date: formatCursorDate(input.cursor, input.timeDomain) };
  }
  if (input.timelineRevision > 0) {
    return { kind: "all-time", date: input.effectiveDate };
  }
  return { kind: "ordinary", date: input.effectiveDate };
}

export function explicitSelectedJourneyIdForHomeCamera(
  hasExplicitSelection: boolean,
  selectionJourneyId: string | null,
): string | null {
  return hasExplicitSelection ? selectionJourneyId : null;
}

export function nextInitialHomeCameraFocusRevision(current: number) {
  return current + 1;
}

export function resolveInitialAtlasHomeCameraIntent(input: {
  periods: readonly HomeBasePeriod[];
  effectiveDate: string;
  atlasIsFresh: boolean;
  hasManualCameraInteraction: boolean;
  selectedJourneyId: string | null;
}): HomeBaseCameraIntent | null {
  return resolveHomeBaseCameraIntent(input);
}

export function resolveInitialHomeOwnedFocusPoint(
  focusPoint: { lat: number; lon: number } | null,
  initialHomeCameraAnchor: { lat: number; lon: number } | null,
): { lat: number; lon: number } | null {
  return initialHomeCameraAnchor ? null : focusPoint;
}

export async function loadJourneyRowsWithOptionalHome({
  listJourneys,
  listHomeBasePeriods,
  listHomeBaseDismissals,
  isCurrent,
  onHomeBasePeriods,
  onHomeBaseDismissals,
}: {
  listJourneys: () => Promise<Journey[]>;
  listHomeBasePeriods?: (() => Promise<HomeBasePeriod[]>) | null;
  listHomeBaseDismissals?: (() => Promise<HomeBaseDismissal[]>) | null;
  isCurrent: () => boolean;
  onHomeBasePeriods: (periods: HomeBasePeriod[]) => void;
  onHomeBaseDismissals?: (dismissals: HomeBaseDismissal[]) => void;
}) {
  // Home history is optional private narrative context. Start it beside the
  // Journey read, but never await it before the Atlas can become usable.
  if (listHomeBasePeriods) {
    void Promise.resolve()
      .then(() => listHomeBasePeriods())
      .then((periods) => {
        if (isCurrent()) onHomeBasePeriods(periods);
      })
      .catch(() => undefined);
  } else if (isCurrent()) {
    onHomeBasePeriods([]);
  }
  // #232: the recorded answer to an earlier suggestion, read the same
  // non-blocking way. Until it arrives no card is shown, so a slow read can
  // never produce the nag the issue forbids.
  if (listHomeBaseDismissals && onHomeBaseDismissals) {
    const onDismissals = onHomeBaseDismissals;
    void Promise.resolve()
      .then(() => listHomeBaseDismissals())
      .then((dismissals) => {
        if (isCurrent()) onDismissals(dismissals);
      })
      .catch(() => undefined);
  }
  return listJourneys();
}


/**
 * #232: whether the quiet suggestion may be computed at all.
 *
 * The Home history and the recorded dismissal are both launched beside the
 * Journey read and neither blocks the Atlas, so they can land after it. Until
 * each read that exists has actually landed, no card is shown: inferring
 * against an unread period list would offer a first-time Home Base to a member
 * who already confirmed one, and inferring against an unread dismissal would
 * re-ask a question already answered. Both are the nag the issue forbids.
 */
export function homeBaseInferenceInputsReady(input: {
  periodsReader: boolean;
  periodsRead: boolean;
  dismissalReader: boolean;
  dismissalRead: boolean;
  journeyCount: number;
}): boolean {
  if (!input.periodsReader || input.journeyCount === 0) return false;
  if (!input.periodsRead) return false;
  return !input.dismissalReader || input.dismissalRead;
}

/**
 * #232: fold a just-confirmed period into the history already held locally.
 *
 * A confirmation that moves Home is a `move` write, and `classifyHomeBasePeriodWrite`
 * closes the previous open period at the new period's own `startedOn`. The
 * local list must mirror that rather than simply appending, because the
 * suggestion surface reads the open period out of this list: leaving the
 * previous one open would keep the card computing against the period that was
 * just replaced, and would leave the confirmed card enabled for a second click
 * that can only conflict.
 */
export function mergeConfirmedHomeBasePeriod(
  periods: readonly HomeBasePeriod[],
  confirmed: HomeBasePeriod,
): HomeBasePeriod[] {
  const others = periods.filter((period) => period.id !== confirmed.id);
  const reconciled = confirmed.endedOn === null
    ? others.map((period) => (period.endedOn === null
      ? { ...period, endedOn: confirmed.startedOn }
      : period))
    : others;
  return [...reconciled, confirmed];
}

type HomeBaseConfirmationDraft = NonNullable<ReturnType<typeof homeBaseConfirmationDraft>>;

export function homeBasePeriodMatchesConfirmationDraft(
  period: HomeBasePeriod,
  draft: HomeBaseConfirmationDraft,
): boolean {
  return period.label === draft.label
    && period.latitude === draft.latitude
    && period.longitude === draft.longitude
    && period.startedOn === draft.startedOn
    && period.endedOn === draft.endedOn
    && period.source === draft.source;
}

export async function reconcileHomeBaseConfirmationAfterFailure(
  listPeriods: (() => Promise<HomeBasePeriod[]>) | null | undefined,
  draft: HomeBaseConfirmationDraft,
): Promise<{ periods: HomeBasePeriod[]; confirmed: boolean } | null> {
  if (!listPeriods) return null;
  try {
    const periods = await listPeriods();
    return {
      periods,
      confirmed: periods.some((period) => homeBasePeriodMatchesConfirmationDraft(period, draft)),
    };
  } catch {
    return null;
  }
}

export function homeBaseSuggestionCanBeConfirmed(input: {
  decision: ReturnType<typeof resolveHomeBaseSuggestion>;
  result: HomeBaseInferenceResult;
  periods: readonly HomeBasePeriod[];
}): boolean {
  const draft = homeBaseConfirmationDraft(input.decision, input.result);
  if (!draft) return false;
  return classifyHomeBasePeriodWrite({
    existing: input.periods,
    candidate: draft,
  }).outcome !== "conflict";
}

export function capturePlaybackEntryForContext(
  journeyId: string,
  storyJourneyId: string | null,
  storyRoutePointId: string | null,
  observation: StoryLogicalObservation | null,
  intentRevision: number,
  atlasSource: "atlas" | "mobile-sheet" = "atlas",
): PlaybackEntry {
  const storyOwnsEntry = storyJourneyId === journeyId;
  // Entry surface and last observed Story media are deliberately independent.
  // A viewer may close Story after browsing A -> D and start Playback from the
  // Atlas card; D remains the session's logical observation even though the
  // Playback entry source is now Atlas.
  const currentObservation = observation?.journeyId === journeyId ? observation : null;
  return capturePlaybackEntry({
    journeyId,
    routePointId: currentObservation?.routePointId
      ?? (storyOwnsEntry ? storyRoutePointId : null),
    assetId: currentObservation?.assetId ?? null,
    intentRevision,
    source: storyOwnsEntry ? "story" : atlasSource,
    storySnapState: currentObservation?.storySnapState
      ?? (storyOwnsEntry ? "expanded" : "closed"),
  });
}

export function pendingPlaybackStoryRestore(entry: PlaybackEntry | null) {
  if (!entry || entry.source !== "story") return null;
  return {
    journeyId: entry.journeyId,
    routePointId: entry.routePointId,
    assetId: entry.assetId,
  };
}

export function nextAtlasNotice(current: AtlasNotice | null, message: string): AtlasNotice {
  return { id: (current?.id ?? 0) + 1, message };
}

export const ROUTE_POINT_MEDIA_EVIDENCE_CONCURRENCY = 4;

export async function readRoutePointMediaEvidenceBounded<T>(
  assetIds: readonly string[],
  readEvidence: (assetId: string) => Promise<T>,
  shouldContinue: () => boolean = () => true,
): Promise<Map<string, T>> {
  const evidenceByAssetId = new Map<string, T>();
  let nextIndex = 0;
  const workerCount = Math.min(ROUTE_POINT_MEDIA_EVIDENCE_CONCURRENCY, assetIds.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < assetIds.length && shouldContinue()) {
      const assetId = assetIds[nextIndex];
      nextIndex += 1;
      try {
        evidenceByAssetId.set(assetId, await readEvidence(assetId));
      } catch {
        // One missing evidence row must not prevent other media on the point
        // from contributing their recorded-coordinate precision.
      }
    }
  }));
  return evidenceByAssetId;
}

export function formatRoutePointMediaAccuracy(accuracyMeters: number | null): string {
  if (accuracyMeters === null) return "精度未知";
  const rounded = accuracyMeters > 0 && accuracyMeters < 1
    ? Math.ceil(accuracyMeters * 10) / 10
    : Math.round(accuracyMeters);
  const value = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `精度约 ${value} m`;
}

// #8: the root class/data contract for globe focus mode, kept pure so the
// layout toggle is unit-testable without mounting the full app.
export function globeFocusState(focused: boolean) {
  return {
    className: focused ? " is-globe-focus" : "",
    dataAttribute: focused ? "on" : "off",
  };
}

/**
 * #308: ordinary desktop keeps the small detail-stage control cluster plus one
 * keyboard-only semantic Dive affordance. Focus mode and compact mobile keep
 * that cluster out of the DOM, preserving the #253 quiet composition and the
 * mobile native-gesture surface without restoring renderer-mode chrome.
 */
export function showsGlobeDetailControls(
  compactMobileLayout: boolean,
  globeFocusMode: boolean,
): boolean {
  return !compactMobileLayout && !globeFocusMode;
}

/**
 * #253: one writer, both reasons. The account dock is isolated while playback
 * owns the stage *or* while globe focus mode owns the viewport, so leaving
 * playback inside focus mode cannot restore the dock into a quiet fullscreen.
 */
export function atlasCinematicIsolationActive(
  playbackActive: boolean,
  globeFocusMode: boolean,
): boolean {
  return playbackActive || globeFocusMode;
}

/**
 * #325: the desktop Journey Rail's isolation while Playback or point-picking
 * owns the stage. `inert` removes it from focus, the a11y tree and hit-testing,
 * and the matching CSS rule removes it visually with opacity and
 * pointer-events. Nothing here describes a rail `visibility`, because the rail
 * has a single `visibility` declaration in the whole product - the released
 * `visible` in its own rule - and no Atlas state may take that over. The
 * recorded recurrences all read the rail back released on opacity while the
 * lifecycle rule's `visibility: hidden` stayed behind on the very same node, so
 * an owner the release cannot reliably hand back is the state path itself, not
 * a symptom of one.
 *
 * `isolatedBy` names Globe Focus too, because the rail is `inert` there as well,
 * but the marker's CSS rule covers only Playback and point-picking: Globe Focus
 * keeps its own rule, which fades the whole layer on a transition.
 */
export function journeyRailIsolation(
  playbackActive: boolean,
  globePickActive: boolean,
  globeFocusMode: boolean,
): { inert: true | undefined; isolatedBy: readonly string[] } {
  const isolatedBy = [
    playbackActive ? "playback" : null,
    globePickActive ? "globe-pick" : null,
    globeFocusMode ? "globe-focus" : null,
  ].filter((owner): owner is string => owner !== null);
  return { inert: isolatedBy.length > 0 || undefined, isolatedBy };
}
export function synchronizeJourneyRailVisibility(
  rail: { style: { visibility: string } } | null,
): void {
  if (!rail) return;
  // The rail's one declared `visibility` owner is its own released rule. Clear
  // any inline value, whoever wrote it, so no second owner can outrank it.
  rail.style.visibility = "";
}


export function playbackEntryNeedsPreparation(
  journey: Journey | null,
  cachedRead: { url: string } | null,
) {
  return Boolean(journey && journeySoundtrack(journey) && !cachedRead);
}

export function resolvePlaybackOwnership(
  journeys: readonly Journey[],
  playbackJourneyId: string | null,
  journeysReady: boolean,
) {
  const journey = journeys.find((candidate) => candidate.id === playbackJourneyId) ?? null;
  return {
    journey,
    active: journey !== null,
    releaseStaleState: journeysReady && playbackJourneyId !== null && journey === null,
  };
}

export type PlaybackSessionState = {
  cover?: MemoryFrame;
  journeyId: string | null;
  soundtrackRead: { url: string } | null;
  cameraCommand: PlaybackCameraCommand | null;
};

export function releaseStalePlaybackSession(
  session: PlaybackSessionState,
  release: boolean,
): PlaybackSessionState {
  return release
    ? { journeyId: null, soundtrackRead: null, cameraCommand: null }
    : session;
}

// Use the same silhouettes and route order as the projected globe. Never
// substitute a nearby named stop for an anonymous endpoint.
function JourneyRouteCaption({ journey }: { journey: Journey }) {
  const points = journey.routePoints;
  const start = points[0]?.label?.trim();
  const end = points.at(-1)?.label?.trim();
  if (points.length === 1 && start) return <div className="living-atlas__route-caption"><span>{start}</span></div>;
  if (!start || !end) return null;
  return (
    <div className="living-atlas__route-caption">
      <span>{start}</span>
      <svg width="68" height="20" viewBox="0 0 68 20" fill="currentColor">
        <path d="M8 12Q34 -3 60 12" fill="none" stroke="currentColor" opacity=".52" />
        {(["origin", "destination"] as const).map((role) => (
          <g key={role} transform={role === "origin" ? "translate(8 12)" : "translate(60 12)"}>
            {waypointFacets[role].map(([opacity, d]) => <path key={d} d={d} opacity={opacity} />)}
            <circle r="1.8" />
          </g>
        ))}
      </svg>
      <span>{end}</span>
    </div>
  );
}

export function resolveMobilePlaybackPresentation(
  journeys: readonly Journey[],
  selection: { journeyId: string; pointIndex: number | null } | null,
  fallbackJourneyId: string | null | undefined = undefined,
) {
  const fallbackJourney = fallbackJourneyId === undefined
    ? journeys.at(-1) ?? null
    : fallbackJourneyId === null
      ? null
      : journeys.find((candidate) => candidate.id === fallbackJourneyId) ?? null;
  const journey = journeys.find((candidate) => candidate.id === selection?.journeyId)
    ?? fallbackJourney;
  const point = selection?.pointIndex === null || selection?.pointIndex === undefined
    ? null
    : journey?.routePoints[selection.pointIndex] ?? null;
  // A whole-Journey selection is owned by route fitting. Do not also publish
  // its middle point as a competing globe command for the same revision.
  const focusPoint = point
    ? { lat: point.latitude, lon: point.longitude }
    : null;
  const journeyIndex = journey
    ? Math.max(0, journeys.findIndex((candidate) => candidate.id === journey.id))
    : -1;
  return {
    journey,
    point,
    focusPoint,
    activeRouteId: journey?.id ?? null,
    focusRevision: journeyIndex >= 0
      ? (journeyIndex + 1) * 1000 + (selection?.pointIndex ?? 0)
      : 0,
  };
}


export type UnknownCreateObservationOwnership = {
  activeJourneyId: string | null;
  selection: { journeyId: string; pointIndex: number | null } | null;
  selectionRevision: number;
  timelineRevision: number;
};

export function resolveUnknownCreateObservationOwnership({
  journeys,
  timelineSelection,
  selectionRevision,
  timelineRevision,
  preserved,
}: {
  journeys: readonly Journey[];
  timelineSelection: { journeyId: string; pointIndex: number | null } | null;
  selectionRevision: number;
  timelineRevision: number;
  preserved: UnknownCreateObservationOwnership | null;
}) {
  const preservedStillOwns = preserved !== null
    && preserved.selectionRevision === selectionRevision
    && preserved.timelineRevision === timelineRevision;
  if (!preservedStillOwns) {
    return {
      activeJourneyId: timelineSelection?.journeyId ?? journeys.at(-1)?.id ?? null,
      selection: timelineSelection,
      fallbackJourneyId: undefined as string | null | undefined,
      observationOnly: false,
    };
  }
  const hasJourney = (journeyId: string | null | undefined) => Boolean(
    journeyId && journeys.some((journey) => journey.id === journeyId),
  );
  const activeJourneyId = hasJourney(preserved.activeJourneyId)
    ? preserved.activeJourneyId
    : null;
  const selection = hasJourney(preserved.selection?.journeyId)
    ? preserved.selection
    : null;
  return {
    activeJourneyId,
    selection,
    fallbackJourneyId: activeJourneyId,
    observationOnly: true,
  };
}

export function captureUnknownCreateObservationOwnership({
  semanticOwnership,
  selectionRevision,
  timelineRevision,
}: {
  semanticOwnership: Pick<
    ReturnType<typeof resolveUnknownCreateObservationOwnership>,
    "activeJourneyId" | "selection"
  >;
  selectionRevision: number;
  timelineRevision: number;
}): UnknownCreateObservationOwnership {
  return {
    activeJourneyId: semanticOwnership.activeJourneyId,
    selection: semanticOwnership.selection
      ? {
          journeyId: semanticOwnership.selection.journeyId,
          pointIndex: semanticOwnership.selection.pointIndex,
        }
      : null,
    selectionRevision,
    timelineRevision,
  };
}

type JourneyCardMediaRead =
  | { status: "idle" | "loading" | "error" }
  | { status: "ready"; url: string; preview?: MediaPreviewRead };

function useJourneyCoverRead(asset: ReturnType<typeof journeyCover> | null, readMedia: AtlasMediaRead) {
  const [read, setRead] = useState<JourneyCardMediaRead & { revision?: string }>({ status: "idle" });

  const revision = useMemo(
    () => asset ? JSON.stringify([asset.id, asset.contentHash, asset.contentHashVerified, asset.previewState]) : undefined,
    [asset?.id, asset?.contentHash, asset?.contentHashVerified, asset?.previewState],
  );

  useEffect(() => {
    let cancelled = false;
    let refreshTimer = 0;
    if (!asset) {
      setRead(previous => previous.status === "idle" ? previous : { status: "idle" });
      return;
    }

    const load = async () => {
      setRead(previous => previous.status === "ready" && previous.revision === revision
        ? previous : { status: "loading" });
      try {
        const issuedAt = Date.now();
        const next = await readMedia(asset.id);
        if (cancelled) return;
        setRead({ status: "ready", url: next.url, preview: next.preview, revision });
        // A guest read can be shorter-lived than the old fixed 30 s margin,
        // so the delay is derived from this read's own lifetime.
        refreshTimer = window.setTimeout(
          () => void load(),
          mediaReadRefreshDelayMs(issuedAt, Date.parse(next.expiresAt), Date.now()),
        );
      } catch {
        if (!cancelled) setRead({ status: "error" });
      }
    };

    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(refreshTimer);
    };
    // #379: keyed by the exact cover REVISION, not only by the asset id. The
    // asset id alone does not name the bytes — replacing the photograph behind
    // the same cover asset keeps the id and moves the verified stored-byte
    // identity — so a replaced cover is re-read rather than left showing the
    // previous revision's canonical bytes.
  }, [revision]);

  const current: JourneyCardMediaRead = read.status === "ready" && read.revision !== revision
    ? { status: "loading" } : read;
  return current;
}

function JourneyCardMedia({
  journey,
  reduceMotion,
  readMedia,
  provided,
}: {
  journey: Journey;
  reduceMotion: boolean;
  readMedia: AtlasMediaRead;
  provided?: ReturnType<typeof useJourneyCoverRead>;
}) {
  // #555: the Atlas card shows the canonical cover only. The Cover Reveal
  // belongs to Story's Journey cover opening, which owns it end to end.
  // #14: the card cover is the explicit coverMediaAssetId when set, else the
  // first visual media by sortOrder, else nothing. The soundtrack never
  // becomes a cover.
  const asset = journeyCover(journey);
  // A failed home read gets a fresh attempt on sheet open. A failed full
  // image belongs to this card only; its preview can still be valid.
  const shared = provided?.status === "error" ? undefined : provided;
  const own = useJourneyCoverRead(shared ? null : asset, readMedia);
  const signed = shared ?? own;
  const [failedRead, setFailedRead] = useState<JourneyCardMediaRead>();
  const read: JourneyCardMediaRead = failedRead === signed ? { status: "error" } : signed;
  const onError = () => setFailedRead(signed);
  if (!asset) return null;
  return (
    <figure className={`living-atlas__active-media is-${read.status}`} data-cover-stop={asset.routePointId ?? ""}>
      {read.status === "ready" && asset.mimeType.startsWith("video/") ? (
        <video
          src={read.url}
          data-atlas-cover-id={asset.id}
          aria-label={asset.fileName}
          onLoadedData={(event) => event.currentTarget.classList.add("is-loaded")}
          autoPlay={!reduceMotion}
          loop={!reduceMotion}
          muted
          playsInline
          preload={reduceMotion ? "metadata" : "auto"}
          onError={onError}
        />
      ) : null}
      {read.status === "ready" && !asset.mimeType.startsWith("video/") ? (
        <img
          src={read.url}
          data-atlas-cover-id={asset.id}
          alt={asset.fileName}
          onLoad={(event) => event.currentTarget.classList.add("is-loaded")}
          loading="eager"
          onError={onError}
        />
      ) : null}
      {read.status !== "ready" ? (
        <span className="living-atlas__active-media-state">
          <IconPhoto size={18} stroke={1.2} aria-hidden="true" />
          {read.status === "error" ? "媒体暂不可用" : "正在载入媒体"}
        </span>
      ) : null}
      <figcaption>{journeyVisualMedia(journey).length} 段影像</figcaption>
    </figure>
  );
}

type RoutePointContextMediaRead =
  | { status: "idle" | "loading" | "error" }
  | { status: "ready"; url: string; preview?: MediaPreviewRead };

function RoutePointContextRepresentative({
  journey,
  context,
  intent,
  readMedia,
}: {
  journey: Journey;
  context: RoutePointContext;
  intent: RoutePointContextIntent;
  readMedia: AtlasMediaRead;
}) {
  const asset = context.representativeAssetId
    ? journey.media.find((candidate) => candidate.id === context.representativeAssetId) ?? null
    : null;
  const imageAsset = asset?.mimeType.startsWith("image/") ? asset : null;
  const [read, setRead] = useState<RoutePointContextMediaRead>({ status: "idle" });

  useEffect(() => {
    let cancelled = false;
    if (!asset) {
      setRead({ status: "idle" });
      return () => {
        cancelled = true;
      };
    }
    setRead({ status: "loading" });
    void readMedia(asset.id).then((next) => {
      if (!cancelled) setRead({ status: "ready", url: next.url, preview: next.preview });
    }).catch(() => {
      if (!cancelled) setRead({ status: "error" });
    });
    return () => {
      cancelled = true;
    };
  }, [asset?.id, intent.revision, readMedia]);

  if (!asset) return null;
  const representativeUrl = read.status === "ready"
    ? read.preview?.url ?? (imageAsset ? read.url : null)
    : null;
  const presentationState = representativeUrl
    ? "ready"
    : imageAsset ? read.status : "video";
  return (
    <div
      className={`living-atlas__route-point-context-media is-${presentationState}`}
      data-route-point-context-media={presentationState}
      data-route-point-context-media-asset={asset.id}
      aria-label={`代表记录：${asset.fileName}`}
    >
      {representativeUrl ? (
        <img
          src={representativeUrl}
          alt={asset.fileName}
          data-route-point-context-representative={asset.id}
        />
      ) : null}
      {!representativeUrl && imageAsset ? (
        <span aria-hidden="true"><IconPhoto size={16} stroke={1.2} /></span>
      ) : null}
      {!representativeUrl && !imageAsset ? (
        <span aria-hidden="true"><IconPlayerPlay size={15} stroke={1.2} /></span>
      ) : null}
    </div>
  );
}


function journeyCoverElement() {
  return document.querySelector<HTMLElement>(".living-atlas__active-media [data-atlas-cover-id]")
    ?? document.querySelector<HTMLElement>(".mobile-horizon [data-atlas-cover-id]");
}

function liveRoutePointMarker(journeyId: string, routePointId: string) {
  if (typeof document === "undefined") return null;
  return [...document.querySelectorAll<SVGElement>(".particle-earth-route__point")].find((element) => {
    if (element.dataset.journeyRoute !== journeyId || element.dataset.routePointId !== routePointId) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return style.display !== "none"
      && style.visibility !== "hidden"
      && Number(style.opacity || "1") > 0
      && rect.right > 0
      && rect.bottom > 0
      && rect.left < window.innerWidth
      && rect.top < window.innerHeight;
  }) ?? null;
}

function routePointRepresentativeVisual(assetId: string) {
  if (typeof document === "undefined") return null;
  return selectPlaceMediaRepresentative(
    [...document.querySelectorAll<HTMLImageElement>("[data-route-point-context-representative]")]
      .map((element) => ({
        element,
        assetId: element.dataset.routePointContextRepresentative ?? "",
        painted: Boolean(element.currentSrc || element.src),
      })),
    assetId,
  );
}

/**
 * The geographic anchor for one aperture. liveRoutePointMarker stays the strict
 * "this marker is really on screen right now" predicate that return intent uses;
 * this one accepts the same projected marker while it is still ramping in, so a
 * click landing mid-transition does not silently suppress the handoff. Viewport
 * containment stays with resolvePlaceMediaObservationRect, whose refusal
 * predicate is the exact negation of liveRoutePointMarker's own.
 */
function projectedRoutePointMarker(journeyId: string, routePointId: string) {
  if (typeof document === "undefined") return null;
  const settled = liveRoutePointMarker(journeyId, routePointId);
  return selectPlaceMediaMarkerAnchor(
    [...document.querySelectorAll<SVGElement>(".particle-earth-route__point")]
      .filter((element) => element.dataset.journeyRoute === journeyId
        && element.dataset.routePointId === routePointId)
      .map((element) => ({
        element,
        settled: element === settled,
        rect: element.getBoundingClientRect(),
      })),
  );
}

function placeMediaSourceDimensions(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  if (element instanceof HTMLImageElement && element.naturalWidth && element.naturalHeight) {
    return { left: 0, top: 0, width: element.naturalWidth, height: element.naturalHeight };
  }
  if (element instanceof HTMLVideoElement && element.videoWidth && element.videoHeight) {
    return { left: 0, top: 0, width: element.videoWidth, height: element.videoHeight };
  }
  return { left: 0, top: 0, width: rect.width, height: rect.height };
}

/**
 * Build one short-lived observation aperture beside the CURRENT projected
 * Route Point. It carries no click target and no semantic state; the live SVG
 * marker remains the geographic source of truth.
 */
function createPlaceMediaObservationElement({
  journeyId,
  routePointId,
  mediaSource,
  compact,
  paintSource,
}: {
  journeyId: string;
  routePointId: string;
  mediaSource: HTMLElement;
  compact: boolean;
  paintSource: boolean;
}) {
  if (typeof document === "undefined") return null;
  const marker = projectedRoutePointMarker(journeyId, routePointId);
  if (!marker) return null;
  const markerRect = marker.getBoundingClientRect();
  const frame = resolvePlaceMediaObservationRect(
    { left: markerRect.left, top: markerRect.top, width: markerRect.width, height: markerRect.height },
    placeMediaSourceDimensions(mediaSource),
    { width: window.innerWidth, height: window.innerHeight },
    compact,
  );
  if (!frame) return null;

  const element = document.createElement("div");
  element.className = "living-atlas__place-media-observation";
  element.dataset.placeMediaObservation = `${journeyId}:${routePointId}`;
  element.setAttribute("aria-hidden", "true");
  element.inert = true;
  const imageUrl = paintSource && mediaSource instanceof HTMLImageElement
    ? mediaSource.currentSrc || mediaSource.src
    : "";
  Object.assign(element.style, {
    position: "fixed",
    zIndex: "71",
    pointerEvents: "none",
    left: `${frame.left}px`,
    top: `${frame.top}px`,
    width: `${frame.width}px`,
    height: `${frame.height}px`,
    boxSizing: "border-box",
    overflow: "hidden",
    borderRadius: compact ? "10px" : "12px",
    border: "1px solid rgba(180, 245, 228, 0.24)",
    backgroundColor: "rgba(5, 15, 14, 0.92)",
    backgroundImage: imageUrl ? `url(${JSON.stringify(imageUrl)})` : "none",
    backgroundSize: "cover",
    backgroundPosition: "center",
    boxShadow: "0 14px 38px rgba(0, 0, 0, 0.38)",
  });
  document.body.appendChild(element);
  return element;
}

export function playbackFocusPointForCameraTarget(
  journey: Journey | null,
  target: PlaybackCameraTarget,
): { lat: number; lon: number } | null {
  if (target.kind === "route") return null;
  if (target.kind === "home") return { lat: target.latitude, lon: target.longitude };
  const point = journey?.routePoints[target.pointIndex];
  return point ? { lat: point.latitude, lon: point.longitude } : null;
}

export function playbackCameraUsesPointFocus(target: PlaybackCameraTarget | null): boolean {
  return target?.kind === "point" || target?.kind === "home";
}

export type PlaybackCameraCommand = {
  target: PlaybackCameraTarget;
  revision: number;
};

export function nextPlaybackCameraCommand(
  current: PlaybackCameraCommand | null,
  target: PlaybackCameraTarget,
  baselineRevision = 0,
): PlaybackCameraCommand {
  return { target, revision: Math.max(current?.revision ?? 0, baselineRevision) + 1 };
}

export function nextPlaybackReleaseFocusRevision(
  currentReleaseRevision: number,
  playbackRevision: number,
  normalFocusRevision: number,
) {
  return Math.max(currentReleaseRevision, playbackRevision, normalFocusRevision) + 1;
}

export function playbackFocusRouteForCameraTarget(
  route: JourneyRoute | null,
  target: PlaybackCameraTarget,
): JourneyRoute | null {
  return target.kind === "route" ? route : null;
}

// ST-011: the Full-only overflow choice is derived from Quick Recap planning
// truth, which is narrower than the Journey object but broader than revision.
// Reuse the planner's own normalized digest + route geometry inputs so same-ID
// media edits cannot leave a stale derived choice behind.
export function quickRecapPlanningContentFingerprint(journey: Journey | null): string {
  if (!journey) return "";
  const digests = quickRecapDigestsForJourney(journey);
  const digestRoutePointIds = new Set(digests.map((digest) => digest.routePointId));
  const routePointIds = journey.routePoints
    .filter((point) => point.isStop || digestRoutePointIds.has(point.id))
    .map((point) => point.id);
  return JSON.stringify({
    journeyId: journey.id,
    journeyRevision: journey.revision,
    coverMediaAssetId: journey.coverMediaAssetId ?? null,
    routePointIds,
    digests,
    routePointGeometry: quickRecapRouteGeometry(journey, routePointIds),
  });
}

export async function closeUnknownCreateWithCurrentAtlasTruth({
  attempt,
  preserveAttempt,
  closeComposer,
  refreshAtlas,
}: {
  attempt: UnknownJourneyCreateAttempt | null;
  preserveAttempt: (attempt: UnknownJourneyCreateAttempt | null) => void;
  closeComposer: () => void;
  refreshAtlas: () => Promise<unknown>;
}) {
  preserveAttempt(attempt);
  closeComposer();
  if (attempt?.mode === "confirmation-required" || attempt?.mode === "ambiguous") {
    await refreshAtlas();
  }
}

export function LivingAtlasApp({
  lightweightGlobe = false,
  GlobeComponent = LivingAtlasGlobe,
  earthExperiencePolicy = "default",
}: {
  lightweightGlobe?: boolean;
  GlobeComponent?: ComponentType<LivingAtlasGlobeProps>;
  earthExperiencePolicy?: NonNullable<LivingAtlasGlobeProps["earthExperiencePolicy"]>;
} = {}) {
  // #200 phase D: the product mode. `capabilities` decides which affordances
  // exist; `mutations` is null in shared mode, so there is no client here that
  // could write and the owner-only surfaces below are never constructed.
  const {
    capabilities,
    listJourneys,
    listHomeBasePeriods,
    listHomeBaseDismissals,
    readRecordedTrackGeometry,
    readJourney,
    readMedia,
    mutations,
    everydayFragments,
  } = useAtlasView();
  const quickRecapAvailable = !isReadOnlyAtlasView(capabilities);
  const { canCreateJourney, canDeleteJourney, canEditJourney, canManageAtlas } = capabilities;
  useEffect(() => whenIdle(() => {
    preloadJourneyStory();
    preloadJourneyPlaybackOverlay();
  }), []);
  useEffect(() => {
    if (!canCreateJourney && !canEditJourney) return;
    return whenIdle(() => {
      preloadJourneyComposer();
      if (canCreateJourney) preloadItineraryImportPanel();
    });
  }, [canCreateJourney, canEditJourney]);
  // #200 phase E. Both halves must hold: the capability decides the affordance
  // exists, `mutations` decides a client capable of the call exists. In shared
  // mode both are false, so no share surface is ever constructed.
  const shareClient = capabilities.canShareAtlas ? mutations : null;
  useEffect(() => {
    if (!shareClient) return;
    return whenIdle(preloadJourneyShareDialog);
  }, [shareClient]);
  const setCinematicIsolation = useAtlasCinematicIsolation();
  const [journeys, setJourneys] = useState<Journey[]>([]);
  const [recordedTrackSnapshot, setRecordedTrackSnapshot] = useState<RecordedTrackSnapshot | null>(null);
  const [recordedTrackRevision, setRecordedTrackRevision] = useState(0);
  const journeysRef = useRef(journeys);
  journeysRef.current = journeys;
  const [homeBasePeriods, setHomeBasePeriods] = useState<HomeBasePeriod[]>([]);
  // The Home history read is non-blocking, so an empty list means "not read
  // yet" just as often as it means "no Home Base recorded". The suggestion
  // surface must tell those apart; the presence and camera layers below do not,
  // because an empty layer and an unread one render identically.
  const [homeBasePeriodsRead, setHomeBasePeriodsRead] = useState(false);
  // `null` means "no answer on record"; `undefined` means "not read yet", and
  // the card stays quiet until it is. A suggestion that flashed before the
  // recorded dismissal arrived would be exactly the nag the issue forbids.
  const [homeBaseDismissals, setHomeBaseDismissals] = useState<HomeBaseDismissal[] | undefined>(undefined);
  const [homeBaseSuggestionPending, setHomeBaseSuggestionPending] = useState(false);
  const [homeBaseSuggestionEvidenceRefreshPending, setHomeBaseSuggestionEvidenceRefreshPending] = useState(false);
  const [homeBaseContextPeriodId, setHomeBaseContextPeriodId] = useState<string | null>(null);
  const [atlasEverydayMode, setAtlasEverydayMode] = useState<EverydayFragmentsMode>(null);
  const atlasEverydayOpenerRef = useRef<HTMLButtonElement | null>(null);
  const [atlasSemanticZoom, setAtlasSemanticZoom] = useState<GlobeSemanticZoom>("planet");
  const [hasManualAtlasCameraInteraction, setHasManualAtlasCameraInteraction] = useState(false);
  const [exploringGlobe, setExploringGlobe] = useState(false);
  const [initialHomeCameraIntent, setInitialHomeCameraIntent] = useState<HomeBaseCameraIntent | null>(null);
  const [initialHomeCameraRevision, setInitialHomeCameraRevision] = useState(0);
  const atlasHomeCameraFreshRef = useRef(true);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState("");
  const [view, setView] = useState<AtlasView>("planet");
  const [storyJourneyId, setStoryJourneyId] = useState<string | null>(null);
  const [storyRoutePointId, setStoryRoutePointId] = useState<string | null>(null);
  const [storyInitialAssetId, setStoryInitialAssetId] = useState<string | null>(null);
  // #555: set only by a genuine "open the whole Journey" entry. Story then
  // starts on the Journey cover opening. Every other open path (Route Point or
  // asset deep links, Playback return, the classic-reader handoff) clears it,
  // because a Playback return can also name no Route Point and no asset.
  const [storyPresentsJourneyCoverOpening, setStoryPresentsJourneyCoverOpening] = useState(false);
  // #555: the Cover Reveal belongs only to Story's Journey cover opening; the
  // Atlas card shows the canonical cover. Its once-per-cover-revision ledger is
  // kept here, outside Story, so reopening Story never replays it.
  const storyCoverRevealPlayed = useRef<Set<string>>(new Set());
  const [storyInitialSnapState, setStoryInitialSnapState] = useState<Exclude<StorySnapState, "closed">>("in-context");
  const [storyFocusVisibleControlOnOpen, setStoryFocusVisibleControlOnOpen] = useState(false);
  const [storyGlobeCover, setStoryGlobeCover] = useState({ opaqueMediaCover: false, coverTransitionActive: false });
  const [playbackGlobeCover, setPlaybackGlobeCover] = useState({ opaqueMediaCover: false, coverTransitionActive: false });
  const [routePointContextSelection, setRoutePointContextSelection] = useState(
    () => emptyRoutePointContextSelection(),
  );
  // #514: opening a Route Point context selects the stay summary only. The
  // child Route Points usually need a separate, explicit stay detail intent.
  const [activeStayDetailId, setActiveStayDetailId] = useState<string | null>(null);
  const routePointContextSelectionRef = useRef(routePointContextSelection);
  const routePointMediaEvidenceRef = useRef(new Map<string, MediaEvidenceRecord>());
  type RoutePointContextReturnFocus = {
    element: Element & { focus: (options?: FocusOptions) => void };
    journeyId: string | null;
    routePointId: string | null;
  };
  const routePointContextReturnFocusRef = useRef<RoutePointContextReturnFocus | null>(null);
  const routePointContextFocusObserverRef = useRef<MutationObserver | null>(null);
  routePointContextSelectionRef.current = routePointContextSelection;
  const clearRoutePointContext = useCallback(() => {
    routePointContextFocusObserverRef.current?.disconnect();
    routePointContextFocusObserverRef.current = null;
    routePointMediaEvidenceRef.current.clear();
    const next = clearRoutePointContextSelection(routePointContextSelectionRef.current);
    routePointContextSelectionRef.current = next;
    setRoutePointContextSelection(next);
    setActiveStayDetailId(null);
  }, []);
  const closeRoutePointContext = useCallback((restoreFocus = true) => {
    const returnFocus = routePointContextReturnFocusRef.current;
    const sceneAtClose = document.querySelector(".particle-earth-scene");
    const contextAtClose = document.querySelector("[data-route-point-context]");
    const contextParentAtClose = contextAtClose?.parentElement ?? null;
    const layoutFrameAtClose = sceneAtClose?.getAttribute("data-place-label-layout-frame") ?? null;
    routePointContextReturnFocusRef.current = null;
    clearRoutePointContext();
    if (!restoreFocus || !returnFocus) return;

    const isVisibleFocusTarget = (candidate: Element) => {
      if (!candidate.isConnected) return false;
      const style = getComputedStyle(candidate);
      const rect = candidate.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && rect.width > 0
        && rect.height > 0;
    };
    const restoreCurrentTrigger = () => {
      // The close button can dispatch while the context is still mounted and
      // the scene is still publishing the selected-label layout. Route-label
      // focus is legal only after both boundaries have advanced: React removed
      // the context and Particle Earth published a post-close label layout.
      if (document.querySelector("[data-route-point-context]")) return false;
      if (
        returnFocus.journeyId
        && returnFocus.routePointId
        && sceneAtClose
        && layoutFrameAtClose !== null
        && sceneAtClose.getAttribute("data-place-label-layout-frame") === layoutFrameAtClose
      ) {
        return false;
      }
      const replacement = returnFocus.journeyId && returnFocus.routePointId
        ? [...document.querySelectorAll<SVGGElement>(
          ".particle-earth-route__label[data-journey-route][data-route-point-id]",
        )].find((candidate) => (
          candidate.dataset.journeyRoute === returnFocus.journeyId
          && candidate.dataset.routePointId === returnFocus.routePointId
          && isVisibleFocusTarget(candidate)
        )) ?? null
        : null;
      const target = replacement ?? (
        isVisibleFocusTarget(returnFocus.element) ? returnFocus.element : null
      );
      if (!target) return false;
      target.focus({ preventScroll: true });
      return document.activeElement === target;
    };

    // Non-route controls can restore immediately. Route labels cannot: React
    // still has to commit the context close, then the scene re-runs label
    // arbitration. Focusing the pre-commit node only makes focus fall back to
    // body when that node is removed a moment later.
    if (!returnFocus.journeyId || !returnFocus.routePointId) {
      restoreCurrentTrigger();
      return;
    }
    if (!sceneAtClose) return;
    const observer = new MutationObserver(() => {
      if (!restoreCurrentTrigger()) return;
      observer.disconnect();
      if (routePointContextFocusObserverRef.current === observer) {
        routePointContextFocusObserverRef.current = null;
      }
    });
    routePointContextFocusObserverRef.current = observer;
    observer.observe(sceneAtClose, {
      attributes: true,
      attributeFilter: ["data-place-label-layout-frame"],
    });
    if (contextParentAtClose) {
      observer.observe(contextParentAtClose, { childList: true, subtree: true });
    }
    // Cover the legal case where React committed synchronously before observer
    // registration and Particle Earth already published the corresponding
    // post-close layout frame. This is an evidence check, not a timed retry.
    if (restoreCurrentTrigger()) {
      observer.disconnect();
      routePointContextFocusObserverRef.current = null;
    }
  }, [clearRoutePointContext]);
  useEffect(() => () => {
    routePointContextFocusObserverRef.current?.disconnect();
  }, []);
  const [crossPointReadingIntent, setCrossPointReadingIntent] = useState<CrossPointReadingIntent | null>(null);
  const crossPointReadingRevisionRef = useRef(0);
  const closeCrossPointReading = useCallback(() => {
    setCrossPointReadingIntent(null);
    return true;
  }, []);
  const clearHomeBaseContext = useCallback(() => setHomeBaseContextPeriodId(null), []);
  const closeAtlasEveryday = useCallback((restoreFocus = false) => {
    const opener = atlasEverydayOpenerRef.current;
    setAtlasEverydayMode(null);
    atlasEverydayOpenerRef.current = null;
    if (restoreFocus && opener) {
      queueMicrotask(() => { if (opener.isConnected) opener.focus(); });
    }
  }, []);
  const storyObservationRef = useRef<StoryLogicalObservation | null>(null);
  // #19: cinematic journey playback. The globe stays mounted underneath; the
  // director drives phases and the overlay translates them into focus calls.
  const [playbackSession, setPlaybackSession] = useState<PlaybackSessionState>({
    journeyId: null,
    soundtrackRead: null,
    cameraCommand: null,
  });
  const mediaPresentation = useMediaPresentationStyle();
  // Leaving a presentation is navigation within this Story session, never a
  // replacement for the saved account/share presentation preference.
  const [storyEditor, setStoryEditor] = useState<{
    journeyId: string; preference: typeof mediaPresentation;
  } | null>(null);
  // Playback temporarily unmounts the reader. Preserve the classic session
  // that launched it so returning cannot start the preferred stream instead.
  const storyEditorOpen = Boolean(storyEditor && storyEditor.journeyId === (storyJourneyId ?? playbackSession.journeyId)
    && storyEditor.preference === mediaPresentation);
  if (storyEditor && !storyEditorOpen) setStoryEditor(null);
  const storyPresentation = storyEditorOpen ? "classic" : mediaPresentation;
  const [renderedPresentation, setRenderedPresentation] = useState(storyPresentation);
  if (renderedPresentation !== storyPresentation) {
    // Adjust this component's entry seed before React renders the new reader.
    // An effect would first mount it at the old opening, then jump to this page.
    setRenderedPresentation(storyPresentation);
    const isClassic = (value: typeof mediaPresentation) => value === "classic" || value === "note-overlay";
    const sameReader = isClassic(renderedPresentation) && isClassic(storyPresentation);
    const observation = storyObservationRef.current;
    if (!sameReader && observation?.journeyId === storyJourneyId) {
      setStoryRoutePointId(observation.routePointId);
      setStoryInitialAssetId(observation.assetId);
      setStoryPresentsJourneyCoverOpening(false);
      setStoryInitialSnapState("in-context");
    }
  }
  // The last tap, so a reader can open from where the person touched.
  const lastPointerRef = useRef<{ x: number; y: number; at: number } | null>(null);
  useEffect(() => {
    const remember = (event: PointerEvent) => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY, at: performance.now() };
    };
    window.addEventListener("pointerdown", remember, { capture: true, passive: true });
    return () => window.removeEventListener("pointerdown", remember, { capture: true });
  }, []);
  const storyReaderOrigin = useMemo(() => {
    const pointer = lastPointerRef.current;
    return storyJourneyId && pointer && performance.now() - pointer.at < STORY_ORIGIN_MAX_AGE_MS
      ? { x: pointer.x, y: pointer.y }
      : null;
  }, [storyJourneyId]);
  const storyReader = storyJourneyId
    && (storyPresentation === "book" || storyPresentation === "book-3d" || storyPresentation === "stream")
    ? storyPresentation
    : null;
  const playbackReturnIntentRevisionRef = useRef(0);
  const playbackEntryRef = useRef<PlaybackEntry | null>(null);
  // Signed visual reads survive an overlay close, but their actors do not. A
  // reopened Playback can seed a new owner actor from a still-fresh read and
  // the actor's normal lifetime policy re-signs it once expired.
  const playbackMediaReadCacheRef = useRef(new Map<string, Record<string, MediaReadState>>());
  const cachePlaybackMediaRead = useCallback((
    journeyId: string,
    assetId: string,
    read: MediaReadState | null,
  ) => {
    const current = playbackMediaReadCacheRef.current.get(journeyId) ?? {};
    if (read?.status === "ready") {
      playbackMediaReadCacheRef.current.set(journeyId, { ...current, [assetId]: read });
      return;
    }
    if (!(assetId in current)) return;
    const next = { ...current };
    delete next[assetId];
    if (Object.keys(next).length > 0) playbackMediaReadCacheRef.current.set(journeyId, next);
    else playbackMediaReadCacheRef.current.delete(journeyId);
  }, []);
  // Playback's content target can advance while the viewer explores the map.
  // Only a fresh explicit location choice or the return control restores
  // camera follow; timer, media and renderer readiness cannot do so.
  const [playbackCameraFollowing, setPlaybackCameraFollowing] = useState(true);
  const playbackCameraFollowingRef = useRef(true);
  const playbackCurrentCameraTargetRef = useRef<{
    journeyId: string;
    target: PlaybackCameraTarget;
  } | null>(null);
  const [playbackNarrativeTarget, setPlaybackNarrativeTarget] = useState<{
    journeyId: string;
    pointIndex: number;
  } | null>(null);
  const [playbackCameraSettledRevision, setPlaybackCameraSettledRevision] = useState<number | null>(null);
  const [playbackQuickRecap, setPlaybackQuickRecap] = useState<PreparedQuickRecapPlayback | null>(null);
  const [playbackModeMenuJourneyId, setPlaybackModeMenuJourneyId] = useState<string | null>(null);
  const [playbackPendingMode, setPlaybackPendingMode] = useState<{
    journeyId: string;
    mode: "full" | "quick-recap";
    fallbackMessage: string | null;
  } | null>(null);
  const [playbackOverBudgetChoice, setPlaybackOverBudgetChoice] = useState<{
    journeyId: string;
    planningContentFingerprint: string;
  } | null>(null);
  const playbackOverBudgetActionRef = useRef<HTMLButtonElement | null>(null);
  const playbackPreparationRevisionRef = useRef(0);
  const [playbackPreparationErrorId, setPlaybackPreparationErrorId] = useState<string | null>(null);
  const previousPlaybackPendingRef = useRef<typeof playbackPendingMode>(null);
  const [playbackFallbackMessage, setPlaybackFallbackMessage] = useState<string | null>(null);
  const [playbackReleaseFocusRevision, setPlaybackReleaseFocusRevision] = useState(0);
  // Review P1: when the soundtrack read is not cached yet, the first click
  // only starts the prefetch and the button shows 正在准备配乐…; the user
  // clicks again (now with a cached URL) to actually start, keeping play()
  // inside a real user gesture.
  const [playbackPreparingId, setPlaybackPreparingId] = useState<string | null>(null);
  const [draftPlaybackPreview, setDraftPlaybackPreview] = useState<DraftPlaybackPreviewSnapshot | null>(null);
  const draftPlaybackPreviewOwnerId = draftPlaybackPreview
    ? draftPlaybackPreviewOwnerKey(draftPlaybackPreview.sourceJourneyId)
    : null;
  const draftPlaybackOwnsSession = draftPlaybackPreviewOwnerId !== null
    && playbackSession.journeyId === draftPlaybackPreviewOwnerId;
  const playbackOwnership = resolvePlaybackOwnership(journeys, playbackSession.journeyId, status === "ready");
  const playbackSourceJourney = draftPlaybackOwnsSession
    ? draftPlaybackPreview!.journey
    : playbackOwnership.journey;
  const playbackJourney = playbackQuickRecap?.journey.id === playbackSession.journeyId
    ? playbackQuickRecap.journey
    : playbackSourceJourney;
  const playbackActive = playbackOwnership.active || draftPlaybackOwnsSession;
  const [composerOpen, setComposerOpen] = useState(false);
  const [importMounted, setImportMounted] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importSession, setImportSession] = useState(0);
  const [importStatus, setImportStatus] = useState({ busy: false, ready: false });
  const importDialogRef = useModalFocus<HTMLElement>(() => setImportOpen(false), importOpen);
  const [initialImport, setInitialImport] = useState<{
    points: RouteDraftPoint[];
    title: string | null;
    startedOn: string | null;
    endedOn: string | null;
  } | null>(null);
  const [pendingUnknownCreateAttempt, setPendingUnknownCreateAttempt] = useState<UnknownJourneyCreateAttempt | null>(null);
  const [unknownCreateObservationOwnership, setUnknownCreateObservationOwnership] = useState<UnknownCreateObservationOwnership | null>(null);
  const [editingJourneyId, setEditingJourneyId] = useState<string | null>(null);
  const [arrivalJourneyId, setArrivalJourneyId] = useState<string | null>(null);
  const [switchDirection, setSwitchDirection] = useState<"earlier" | "later">("later");
  const pendingArrivalSelection = useRef<string | null>(null);
  const [arrivalIsSwitch, setArrivalIsSwitch] = useState(false);
  // One-shot globe bloom for the first Journey of an empty Atlas. It lives no
  // longer than the arrival it belongs to; the revision lets the scene play it
  // at most once per request.
  const [firstArrivalBloom, setFirstArrivalBloom] = useState<RouteArrivalBloomRequest | null>(null);
  const [firstArrivalBloomScope] = useState(createArrivalBloomScope);
  const firstArrivalBloomRevision = useRef(0);
  const [notice, setNotice] = useState<AtlasNotice | null>(null);
  const [undoJourney, setUndoJourney] = useState<Journey | null>(null);
  const showNotice = useCallback((message: string) => {
    setNotice((current) => nextAtlasNotice(current, message));
  }, []);
  const updateImportStatus = useCallback((state: { busy: boolean; ready: boolean }) => {
    setImportStatus((current) => current.busy === state.busy && current.ready === state.ready
      ? current : state);
  }, []);
  const clearNotice = useCallback(() => setNotice(null), []);
  const handleStoryObservationChange = useCallback((observation: StoryLogicalObservation | null) => {
    storyObservationRef.current = observation;
  }, []);
  const [globePickActive, setGlobePickActive] = useState(false);
  const [draftRoute, setDraftRoute] = useState<JourneyRoute | null>(null);
  // #8: globe-only focus mode hides every sidebar/card and lets the globe take
  // the full viewport. It is a temporary viewing mode: refresh restores the
  // normal layout, and the Three scene is never remounted (camera/rotation/
  // focus survive through the class switch).
  const [globeFocusMode, setGlobeFocusMode] = useState(false);
  const isMobileV2 = useCompactMobileLayout();
  const journeyRailRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    synchronizeJourneyRailVisibility(journeyRailRef.current);
  });
  const [mobileSheetJourneyId, setMobileSheetJourneyId] = useState<string | null>(null);
  const [mobilePickerOpen, setMobilePickerOpen] = useState(false);
  // The compact header's 更多 sheet. Its trigger is the one stable header
  // control behind which the Atlas-level actions live, so it is also where focus
  // lands again once a surface opened from the sheet closes.
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const mobileMoreTriggerRef = useRef<HTMLButtonElement | null>(null);
  // The desktop header's 更多 menu: a non-modal disclosure anchored under its
  // trigger. That trigger is also where focus returns for every action living
  // in the menu, including 只看地球 and the Atlas Everyday panel.
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(false);
  const [desktopMoreAnchor, setDesktopMoreAnchor] = useState<{ top: number; right: number } | null>(null);
  const desktopMoreMenuRef = useRef<HTMLDivElement | null>(null);
  // #325: the rail is released by removing the Atlas lifecycle class, and the
  // released state must not depend on restoring a property that isolation took
  // over. Isolation therefore never touches `visibility`, and every layout commit
  // clears any inline value before paint. This is product state repair, not a QA
  // wait/retry.

  /**
   * The open share surface, and which Journey it is locked to.
   *
   * `null` is closed; `{ lockedJourneyId: null }` is the multi-Journey path.
   * This is deliberately its own state rather than a reuse of the media
   * multi-select: #200 says sharing Journeys is its own operation, and a
   * selection whose entries mean "asset" cannot also mean "Journey".
   */
  const [shareTarget, setShareTarget] = useState<{
    lockedJourneyId: string | null;
    /** From a command-bar card's 修改; each one remounts the dialog. */
    prefill?: ShareDialogPrefill;
    prefillKey?: number;
  } | null>(null);
  const shareCloseBlockedRef = useRef(false);
  const setShareMutationPending = useCallback((pending: boolean) => {
    shareCloseBlockedRef.current = pending;
  }, []);
  const requestShareClose = useCallback(() => {
    if (shareCloseBlockedRef.current) return false;
    setShareTarget(null);
    return true;
  }, []);
  const shareRestoreAtlasTriggerRef = useRef(false);
  const shareWasOpenRef = useRef(false);
  useEffect(() => {
    if (shareTarget) {
      shareWasOpenRef.current = true;
      return;
    }
    shareCloseBlockedRef.current = false;
    if (!shareWasOpenRef.current) return;
    shareWasOpenRef.current = false;
    if (!shareRestoreAtlasTriggerRef.current) return;
    shareRestoreAtlasTriggerRef.current = false;
    // The compact header has no share control of its own: the multi-Journey
    // entry is a row in the 更多 sheet, which is closed by now, so the 更多
    // trigger takes focus back. Each layout renders only one of the two.
    const target = document.querySelector<HTMLElement>(
      '[data-atlas-share-trigger="true"]:not([disabled]), [data-atlas-more-trigger="true"]:not([disabled])',
    );
    if (target?.isConnected && !target.closest("[inert]")) {
      target.focus({ preventScroll: true });
    }
  }, [shareTarget]);
  // The `isMobileV2` gate here is load-bearing, not an oversight, and an audit
  // that reads it as one is wrong.
  //
  // `qa-post-login-controls` asserts the opposite of "Back should close this on
  // every viewport": crossing the responsive boundary while the mobile
  // sheet → story → fullscreen stack is open must collapse every
  // Startrips-owned sentinel in ONE bounded history move, without navigating or
  // reloading the document. Those layers unmount at the desktop breakpoint, so a
  // registration that outlived them would leave an orphaned token that Back
  // consumes instead of doing anything meaningful.
  //
  // So desktop Back genuinely does leave the Atlas with an open Story — that is
  // the current contract, and closing it needs a desktop-side history owner that
  // is scoped like the mobile one, not a removed gate. Tracked in #586.
  useMobileSurfaceHistory(
    isMobileV2 && mobileSheetJourneyId !== null,
    "journey-sheet",
    closeMobileJourneySheet,
  );
  useMobileSurfaceHistory(
    isMobileV2 && mobilePickerOpen,
    "journey-picker",
    () => setMobilePickerOpen(false),
  );
  // A 更多 row closes the sheet and opens its surface in the same commit, so
  // the sheet's entry is gone before the next surface writes: that surface
  // replaces it instead of stacking on it, and owns exactly one entry.
  useMobileSurfaceHistory(
    isMobileV2 && mobileMoreOpen,
    "atlas-more",
    () => setMobileMoreOpen(false),
  );
  useMobileSurfaceHistory(
    isMobileV2 && storyJourneyId !== null,
    "journey-story",
    () => closeJourneyStory(isMobileV2
      ? document.querySelector<HTMLElement>('.journey-story [data-shared-journey-cover="true"]')
      : null),
  );
  useMobileSurfaceHistory(
    isMobileV2 && shareTarget !== null,
    "journey-share",
    requestShareClose,
  );
  const mobileSheetActive = isMobileV2 && mobileSheetJourneyId !== null;
  const mobileSheetStoryActive = storyJourneyId !== null;
  const mobilePickerDialogRef = useModalFocus<HTMLElement>(
    () => setMobilePickerOpen(false),
    isMobileV2 && mobilePickerOpen,
  );
  const mobileMoreStartY = useRef<number | null>(null);
  const mobileMoreDialogRef = useModalFocus<HTMLElement>(
    () => setMobileMoreOpen(false),
    isMobileV2 && mobileMoreOpen,
  );
  const globeFocusExitRef = useRef<HTMLButtonElement | null>(null);
  const globeFocusTriggerRef = useRef<HTMLButtonElement | null>(null);
  // Review P2: remember the focused element inside focus mode so Esc/exit can
  // restore focus to the trigger on the way out.
  const globeFocusActiveRef = useRef(false);
  globeFocusActiveRef.current = globeFocusMode;
  const loadRevision = useRef(0);
  const globePickAccept = useRef<((point: GlobePointPick) => void) | null>(null);
  const [reduceMotion, setReduceMotion] = useState(prefersReducedMotion);
  useEffect(() => onMotionPreferenceChange(setReduceMotion), []);
  // The wordmark moves only at a few meaningful nodes: entering the Atlas
  // once, waiting on a Journey mutation, and arriving after a save/restore.
  // The shell is not rendered while loading, so the first shell paint mounts
  // with `travel` already applied.
  const [brandMoment, setBrandMoment] = useState<AtlasBrandMoment | null>(
    () => reduceMotion ? null : "travel",
  );
  const [composerMutationPending, setComposerMutationPending] = useState(false);
  const [journeyMutationPending, setJourneyMutationPending] = useState(false);
  const brandMutationPending = composerMutationPending || journeyMutationPending;
  const brandState = resolveAtlasBrandState({
    reduceMotion,
    pending: brandMutationPending,
    moment: brandMoment,
  });
  useEffect(() => {
    if (brandMutationPending) {
      setBrandMoment((current) => consumeAtlasBrandMoment(current, true));
      return;
    }
    if (!brandMoment || status !== "ready") return;
    const timeout = globalThis.setTimeout(
      () => setBrandMoment(null),
      atlasBrandMomentDuration(brandMoment),
    );
    return () => globalThis.clearTimeout(timeout);
  }, [brandMoment, brandMutationPending, status]);

  // #21: the rewind cursor over the whole journey timeline. Only active while
  // the user is in globe focus mode; entering playback pauses rewind.
  const timeCursor = useGlobeTimeCursor(journeys);
  const routePointContextTemporalReveal = useMemo(() => isMobileV2 || globeFocusMode
    ? {
        journeys: timeCursor.reveal.journeyProgress,
        points: timeCursor.reveal.pointProgress,
        timestamp: timeCursor.timeDomain
          ? timeCursor.timeDomain.minTime
            + timeCursor.cursor * Math.max(0, timeCursor.timeDomain.maxTime - timeCursor.timeDomain.minTime)
          : undefined,
      }
    : undefined, [isMobileV2, globeFocusMode, timeCursor.reveal, timeCursor.timeDomain, timeCursor.cursor]);
  const unknownCreateSemanticOwnership = resolveUnknownCreateObservationOwnership({
    journeys,
    timelineSelection: timeCursor.selection,
    selectionRevision: timeCursor.selectionRevision,
    timelineRevision: timeCursor.timelineRevision,
    preserved: unknownCreateObservationOwnership,
  });
  const activeJourneyId = unknownCreateSemanticOwnership.activeJourneyId;
  const activeJourneyIdRef = useRef(activeJourneyId);
  activeJourneyIdRef.current = activeJourneyId;
  useAutoRouteRefresh(
    journeys.find((candidate) => candidate.id === activeJourneyId) ?? null,
    mutations ? readJourney : null,
    (fetched) => setJourneys((current) => current.map((journey) => (
      journey.id === fetched.id ? mergeAutoRouteRefresh(journey, fetched) : journey
    ))),
  );
  const selectedPointContext = routePointContextSelection.context;
  const routePointContextVisible = Boolean(
    view === "planet" && selectedPointContext && routePointContextSelection.intent
    && !storyJourneyId && !playbackActive
    && selectedPointContext.journeyId === activeJourneyId
    && journeys.some((candidate) => candidate.id === selectedPointContext.journeyId)
    && routePointContextTemporallyVisible(
      selectedPointContext.journeyId,
      selectedPointContext.routePointIndex,
      routePointContextTemporalReveal,
    ),
  );
  const mobileSheetChildActive = mobileSheetStoryActive || routePointContextVisible;
  const mobileSheetDialogRef = useModalFocus<HTMLElement>(
    closeMobileJourneySheet,
    mobileSheetActive,
    mobileSheetChildActive,
  );
  const mobileSheetDetents = useMobileSheetDetents(
    mobileSheetDialogRef,
    closeMobileJourneySheet,
    mobileSheetJourneyId,
  );
  const crossPointReading = resolveCrossPointReading(
    crossPointReadingIntent,
    activeJourneyId,
    routePointContextSelection.context,
    journeys,
  );
  const crossPointReadingDialogRef = useModalFocus<HTMLElement>(
    closeCrossPointReading,
    crossPointReading !== null,
    false,
    (root) => root.querySelector<HTMLElement>("[data-cross-point-reading-close]"),
  );
  useMobileSurfaceHistory(
    crossPointReading !== null,
    "cross-point-reading",
    closeCrossPointReading,
  );
  useEffect(() => {
    if (!crossPointReadingIntent || crossPointReading) return;
    setCrossPointReadingIntent(null);
  }, [crossPointReading, crossPointReadingIntent]);
  const selectedJourneyIdForHomeCamera = explicitSelectedJourneyIdForHomeCamera(
    timeCursor.hasExplicitSelection,
    timeCursor.selection?.journeyId ?? null,
  );
  const [homeEffectiveDate, setHomeEffectiveDate] = useState(() => atlasHomeEffectiveDate(new Date()));
  useEffect(() => {
    let timeoutId: number | undefined;
    const refreshAndSchedule = () => {
      const now = new Date();
      setHomeEffectiveDate(atlasHomeEffectiveDate(now));
      const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timeoutId = window.setTimeout(
        refreshAndSchedule,
        Math.max(1_000, nextDay.getTime() - now.getTime() + 250),
      );
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      refreshAndSchedule();
    };
    refreshAndSchedule();
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, []);
  const atlasHomeTimelineContext = useMemo(
    () => resolveAtlasHomeTimelineContext({
      cursor: timeCursor.cursor,
      timeDomain: timeCursor.timeDomain,
      timelineRevision: timeCursor.timelineRevision,
      hasExplicitSelection: timeCursor.hasExplicitSelection,
      effectiveDate: homeEffectiveDate,
    }),
    [
      homeEffectiveDate,
      timeCursor.cursor,
      timeCursor.hasExplicitSelection,
      timeCursor.timeDomain?.maxTime,
      timeCursor.timeDomain?.minTime,
      timeCursor.timelineRevision,
    ],
  );
  const ordinaryAtlasHomePresence = useMemo(
    () => listHomeBasePeriods
      ? resolveHomeBasePresence({
          periods: homeBasePeriods,
          semanticZoom: atlasSemanticZoom,
          timeline: atlasHomeTimelineContext,
        })
      : [],
    [atlasHomeTimelineContext, atlasSemanticZoom, homeBasePeriods, listHomeBasePeriods],
  );
  const homeBaseContext = useMemo(
    () => resolveHomeBaseContext({
      periodId: homeBaseContextPeriodId,
      periods: homeBasePeriods,
      presence: ordinaryAtlasHomePresence,
    }),
    [homeBaseContextPeriodId, homeBasePeriods, ordinaryAtlasHomePresence],
  );
  useEffect(() => {
    if (homeBaseContextPeriodId !== null && homeBaseContext === null) clearHomeBaseContext();
  }, [clearHomeBaseContext, homeBaseContext, homeBaseContextPeriodId]);
  useEffect(() => {
    clearHomeBaseContext();
  }, [clearHomeBaseContext, timeCursor.cursor, timeCursor.timelineRevision]);
  // #232: the quiet suggestion surface.
  //
  // The frozen V1 core in `homeBaseInference.ts` decides the state; this shell
  // only feeds it the Atlas the member already has and renders the answer. The
  // recompute is a `useMemo` over `journeys`, which is what the owner's
  // "saving a Journey may trigger a recompute but must not pop a dialog"
  // decision means in practice: a save refreshes `journeys`, the state is
  // recomputed, and at most a non-modal card appears beside the timeline.
  const currentHomeBasePeriod = useMemo(
    () => homeBasePeriods.find((period) => period.endedOn === null) ?? null,
    [homeBasePeriods],
  );
  const computeHomeBaseInference = useCallback((evaluationDate: string): HomeBaseInferenceResult | null => {
    if (homeBaseSuggestionEvidenceRefreshPending) return null;
    if (!homeBaseInferenceInputsReady({
      periodsReader: Boolean(listHomeBasePeriods),
      periodsRead: homeBasePeriodsRead,
      dismissalReader: Boolean(listHomeBaseDismissals),
      dismissalRead: homeBaseDismissals !== undefined,
      journeyCount: journeys.length,
    })) return null;
    const evidenceNotBefore = homeBaseInferenceEvidenceBoundaryAfterRecordedHistory(homeBasePeriods);
    return inferHomeBaseCandidateWithDismissals({
      journeys: journeys.map((journey) => ({
        id: journey.id,
        startedOn: journey.startedOn,
        endedOn: journey.endedOn,
        routePoints: journey.routePoints,
      })),
      confirmedPeriod: currentHomeBasePeriod,
      evaluationDate,
      evidenceNotBefore,
    }, homeBaseDismissals ?? []);
  }, [
    currentHomeBasePeriod,
    homeBaseDismissals,
    homeBasePeriods,
    homeBasePeriodsRead,
    homeBaseSuggestionEvidenceRefreshPending,
    journeys,
    listHomeBaseDismissals,
    listHomeBasePeriods,
  ]);
  const homeBaseInference = useMemo(
    () => computeHomeBaseInference(homeEffectiveDate),
    [computeHomeBaseInference, homeEffectiveDate],
  );
  const homeBaseSuggestion = useMemo(() => {
    if (!homeBaseInference) return null;
    const decision = resolveHomeBaseSuggestion({
      result: homeBaseInference,
      placeLabel: resolveHomeBasePlaceLabel(
        journeys,
        homeBaseInference.metroAnchor,
        homeBaseInference.evidenceDigest,
        homeBaseInferenceEvidenceSupport(homeBaseInference),
      ),
      confirmedPlaceLabel: currentHomeBasePeriod?.label ?? null,
      // Story and Playback own the screen while they are open, and Home Base
      // setup never interrupts either.
      narrativeSurfaceActive: storyJourneyId !== null || playbackActive,
    });
    if (!decision.visible) return decision;
    // A bounded historical Home can leave no open period while still owning
    // the evidence dates the inference core sees. Never offer a button whose
    // resulting period #231 would reject as overlap/already-open.
    return homeBaseSuggestionCanBeConfirmed({
      decision,
      result: homeBaseInference,
      periods: homeBasePeriods,
    }) ? decision : null;
  }, [currentHomeBasePeriod, homeBaseInference, homeBasePeriods, journeys, playbackActive, storyJourneyId]);

  const refreshHomeBasePeriods = useCallback(async () => {
    if (!listHomeBasePeriods) return;
    try {
      setHomeBasePeriods(await listHomeBasePeriods());
      setHomeBasePeriodsRead(true);
    } catch {
      // The confirmation itself already succeeded; a stale history refreshes
      // on the next load rather than being reported as a failed save.
    }
  }, [listHomeBasePeriods]);

  const refreshHomeBaseSuggestionEvidence = useCallback(async () => {
    const revision = ++loadRevision.current;
    // Suppress inference before detached private reads can complete. Journeys
    // intentionally remain rendered so a Home suggestion recovery never blanks
    // the Atlas while its authoritative Journey refresh is slow or unavailable.
    setHomeBaseSuggestionEvidenceRefreshPending(true);
    if (listHomeBasePeriods) {
      setHomeBasePeriodsRead(false);
    } else {
      setHomeBasePeriods([]);
      setHomeBasePeriodsRead(false);
    }
    setHomeBaseDismissals(listHomeBaseDismissals ? undefined : []);
    try {
      const journeyRows = await loadJourneyRowsWithOptionalHome({
        listJourneys,
        listHomeBasePeriods,
        listHomeBaseDismissals,
        isCurrent: () => revision === loadRevision.current,
        onHomeBasePeriods: (periods) => {
          setHomeBasePeriods(periods);
          setHomeBasePeriodsRead(true);
        },
        onHomeBaseDismissals: setHomeBaseDismissals,
      });
      if (revision !== loadRevision.current) return;
      setJourneys(sortJourneysChronologically(journeyRows));
      setHomeBaseSuggestionEvidenceRefreshPending(false);
    } catch {
      if (revision === loadRevision.current) {
        // Invalidate the detached Home reads launched above and remove the stale
        // Journey evidence the server just rejected. Even if a private read won
        // the race before this catch, zero Journey rows keeps inference unready.
        loadRevision.current += 1;
        setJourneys([]);
        setHomeBasePeriodsRead(false);
        setHomeBaseDismissals(listHomeBaseDismissals ? undefined : []);
      }
      // Keep the suggestion suppressed when an authoritative refresh cannot
      // complete; the original structured dismissal error remains visible.
    }
  }, [listHomeBaseDismissals, listHomeBasePeriods, listJourneys]);

  const confirmHomeBaseSuggestion = useCallback(async () => {
    if (!mutations || !homeBaseInference || !homeBaseSuggestion) return;
    const actionDate = atlasHomeEffectiveDate(new Date());
    let inferenceForAction = homeBaseInference;
    let suggestionForAction = homeBaseSuggestion;
    if (actionDate !== homeEffectiveDate) {
      const refreshedInference = computeHomeBaseInference(actionDate);
      setHomeEffectiveDate(actionDate);
      if (!refreshedInference) return;
      const refreshedSuggestion = resolveHomeBaseSuggestion({
        result: refreshedInference,
        placeLabel: resolveHomeBasePlaceLabel(
          journeys,
          refreshedInference.metroAnchor,
          refreshedInference.evidenceDigest,
          homeBaseInferenceEvidenceSupport(refreshedInference),
        ),
        confirmedPlaceLabel: currentHomeBasePeriod?.label ?? null,
        narrativeSurfaceActive: storyJourneyId !== null || playbackActive,
      });
      if (
        !refreshedSuggestion.visible
        || refreshedSuggestion.variant !== homeBaseSuggestion.variant
        || !homeBaseSuggestionSharesRegion(
          refreshedSuggestion.metroAnchor,
          homeBaseSuggestion.metroAnchor,
        )
        || !homeBaseSuggestionCanBeConfirmed({
          decision: refreshedSuggestion,
          result: refreshedInference,
          periods: homeBasePeriods,
        })
      ) return;
      inferenceForAction = refreshedInference;
      suggestionForAction = refreshedSuggestion;
    }
    const draft = homeBaseConfirmationRequest(
      suggestionForAction,
      inferenceForAction,
      currentHomeBasePeriod,
      actionDate,
    );
    if (!draft) return;
    setHomeBaseSuggestionPending(true);
    try {
      const confirmed = await mutations.confirmHomeBasePeriod(draft);
      // The returned period is the authority for the card coming down. The
      // refresh below is best effort and swallows its own failure, so a card
      // that waited for it would stay enabled after a successful save and
      // invite a second, conflicting click.
      setHomeBasePeriods((periods) => mergeConfirmedHomeBasePeriod(periods, confirmed));
      setHomeBasePeriodsRead(true);
      await refreshHomeBasePeriods();
      showNotice(`已把${draft.label}记为常住地，之后可以随时修改。`);
    } catch (error) {
      if (error instanceof JourneyApiError && error.code === "STALE_HOME_BASE_SUGGESTION") {
        await refreshHomeBaseSuggestionEvidence();
        showNotice("常住地建议已经更新，请按最新旅程记录再确认。");
        return;
      }
      const reconciliation = await reconcileHomeBaseConfirmationAfterFailure(listHomeBasePeriods, draft);
      if (reconciliation) {
        setHomeBasePeriods(reconciliation.periods);
        setHomeBasePeriodsRead(true);
        if (!reconciliation.confirmed) {
          showNotice(error instanceof Error && error.message
            ? error.message
            : "常住地暂时无法保存，请稍后再试。");
          return;
        }
        showNotice(`已把${draft.label}记为常住地，之后可以随时修改。`);
        return;
      }
      showNotice(error instanceof Error && error.message
        ? error.message
        : "常住地暂时无法保存，请稍后再试。");
    } finally {
      setHomeBaseSuggestionPending(false);
    }
  }, [computeHomeBaseInference, currentHomeBasePeriod, homeBaseInference, homeBasePeriods, homeBaseSuggestion, homeEffectiveDate, journeys, listHomeBasePeriods, mutations, playbackActive, refreshHomeBasePeriods, refreshHomeBaseSuggestionEvidence, showNotice, storyJourneyId]);

  const dismissHomeBaseSuggestion = useCallback(async (kind: HomeBaseDismissal["kind"]) => {
    if (!mutations || !homeBaseSuggestion?.evidenceDigest || !homeBaseSuggestion.metroAnchor) return;
    const actionDate = atlasHomeEffectiveDate(new Date());
    let evidenceDigest = homeBaseSuggestion.evidenceDigest;
    if (actionDate !== homeEffectiveDate) {
      const refreshedInference = computeHomeBaseInference(actionDate);
      setHomeEffectiveDate(actionDate);
      const expectedState = homeBaseSuggestion.variant === "move" ? "move_suggested" : "suggested";
      if (
        refreshedInference?.state !== expectedState
        || !refreshedInference.evidenceDigest
        || !homeBaseSuggestionSharesRegion(
          refreshedInference.metroAnchor,
          homeBaseSuggestion.metroAnchor,
        )
      ) return;
      evidenceDigest = refreshedInference.evidenceDigest;
    }
    setHomeBaseSuggestionPending(true);
    try {
      // The answer is persisted BEFORE the card is taken down. A dismissal that
      // only lived in component state would come back next session, which is
      // exactly the nag the issue forbids.
      const recorded = await mutations.recordHomeBaseDismissal({
        kind,
        evidenceDigest,
        // `actionDate` and `evidenceDigest` now come from the same render-owned
        // effective day; the server separately owns the persisted policy date.
        dismissedOn: actionDate,
      });
      setHomeBaseDismissals((current) => {
        const existing = current ?? [];
        return [...existing.filter((item) => item.digest !== recorded.digest), recorded];
      });
      // The server keeps this history bounded and may retire an older answer to
      // make room for this one. A local append would leave that retired answer
      // suppressing its own region for the rest of the session, so the
      // authoritative list is read back; if the read fails the optimistic fold
      // stands, which at worst delays the retirement until the next load.
      if (listHomeBaseDismissals) {
        try {
          setHomeBaseDismissals(await listHomeBaseDismissals());
        } catch {
          // Keep the optimistic fold; the card stays down either way.
        }
      }
    } catch (error) {
      if (error instanceof JourneyApiError && error.code === "INVALID_HOME_BASE_DISMISSAL") {
        await refreshHomeBaseSuggestionEvidence();
      }
      showNotice(error instanceof Error && error.message
        ? error.message
        : "这次选择暂时没有保存成功，请稍后再试。");
    } finally {
      setHomeBaseSuggestionPending(false);
    }
  }, [
    computeHomeBaseInference,
    homeBaseSuggestion,
    homeEffectiveDate,
    listHomeBaseDismissals,
    mutations,
    refreshHomeBaseSuggestionEvidence,
    showNotice,
  ]);

  const claimManualAtlasCamera = useCallback(() => {
    atlasHomeCameraFreshRef.current = false;
    setHasManualAtlasCameraInteraction(true);
    if (isMobileV2) setExploringGlobe(true);
    setInitialHomeCameraIntent(null);
    if (playbackActive) {
      playbackCameraFollowingRef.current = false;
      setPlaybackCameraFollowing(false);
    }
  }, [isMobileV2, playbackActive]);
  useEffect(() => {
    if (selectedJourneyIdForHomeCamera !== null || hasManualAtlasCameraInteraction || playbackActive || timeCursor.timelineRevision > 0) {
      atlasHomeCameraFreshRef.current = false;
      if (initialHomeCameraIntent) {
        // Releasing Home camera ownership is itself a camera-authority edge.
        // Advance the shared revision before publishing the Journey focus so
        // the controller cannot consume the selection while Home still masks
        // focusRoute and then reject the unmasked route as an older revision.
        setInitialHomeCameraRevision(nextInitialHomeCameraFocusRevision);
        setInitialHomeCameraIntent(null);
      }
      return;
    }
    if (!listHomeBasePeriods || !atlasHomeCameraFreshRef.current || initialHomeCameraIntent) return;
    const intent = resolveInitialAtlasHomeCameraIntent({
      periods: homeBasePeriods,
      effectiveDate: homeEffectiveDate,
      atlasIsFresh: true,
      hasManualCameraInteraction: false,
      selectedJourneyId: null,
    });
    if (!intent) return;
    atlasHomeCameraFreshRef.current = false;
    setInitialHomeCameraRevision(nextInitialHomeCameraFocusRevision);
    setInitialHomeCameraIntent(intent);
  }, [hasManualAtlasCameraInteraction, playbackActive, homeBasePeriods, homeEffectiveDate, initialHomeCameraIntent, listHomeBasePeriods, selectedJourneyIdForHomeCamera, timeCursor.timelineRevision]);
  useEffect(() => {
    const intent = routePointContextSelection.intent;
    if (!intent) return;
    const journey = journeys.find((candidate) => candidate.id === intent.journeyId) ?? null;
    const nextContext = journey
      ? buildRoutePointContext(journey, intent.routePointId, routePointMediaEvidenceRef.current)
      : null;
    if (!nextContext) {
      clearRoutePointContext();
      return;
    }
    const refreshed = resolveRoutePointContextSelection(
      routePointContextSelectionRef.current,
      intent,
      nextContext,
    );
    routePointContextSelectionRef.current = refreshed;
    setRoutePointContextSelection(refreshed);
  }, [clearRoutePointContext, journeys, routePointContextSelection.intent]);
  useEffect(() => {
    const intent = routePointContextSelection.intent;
    const readEvidence = mutations?.readMediaEvidence;
    if (!intent || !readEvidence) return;
    const journey = journeys.find((candidate) => candidate.id === intent.journeyId) ?? null;
    if (!journey) return;
    const assets = journeyVisualMedia(journey)
      .filter((asset) => asset.routePointId === intent.routePointId)
      .sort((left, right) => left.sortOrder - right.sortOrder);
    if (assets.length === 0) return;

    const controller = new AbortController();
    void readRoutePointMediaEvidenceBounded(
      assets.map((asset) => asset.id),
      (assetId) => readEvidence(assetId, undefined, controller.signal),
      () => !controller.signal.aborted,
    ).then((evidenceByAssetId) => {
      if (controller.signal.aborted) return;
      const activeIntent = routePointContextSelectionRef.current.intent;
      if (
        !activeIntent
        || activeIntent.revision !== intent.revision
        || activeIntent.journeyId !== intent.journeyId
        || activeIntent.routePointId !== intent.routePointId
      ) {
        return;
      }
      routePointMediaEvidenceRef.current = evidenceByAssetId;
      const nextContext = buildRoutePointContext(journey, intent.routePointId, evidenceByAssetId);
      const refreshed = resolveRoutePointContextSelection(
        routePointContextSelectionRef.current,
        intent,
        nextContext,
      );
      routePointContextSelectionRef.current = refreshed;
      setRoutePointContextSelection(refreshed);
    });
    return () => {
      controller.abort();
    };
  }, [journeys, mutations?.readMediaEvidence, routePointContextSelection.intent]);
  useEffect(() => {
    const context = routePointContextSelection.context;
    if (!context || context.journeyId === activeJourneyId) return;
    clearRoutePointContext();
  }, [
    activeJourneyId,
    clearRoutePointContext,
    routePointContextSelection.context?.journeyId,
  ]);
  useEffect(() => {
    const context = routePointContextSelection.context;
    if (!context || !routePointContextTemporalReveal) return;
    if (routePointContextTemporallyVisible(
      context.journeyId,
      context.routePointIndex,
      routePointContextTemporalReveal,
    )) return;
    clearRoutePointContext();
  }, [
    clearRoutePointContext,
    routePointContextSelection.context?.journeyId,
    routePointContextSelection.context?.routePointIndex,
    routePointContextTemporalReveal,
  ]);
  useEffect(() => {
    if (view !== "planet" && routePointContextSelection.intent) clearRoutePointContext();
  }, [clearRoutePointContext, routePointContextSelection.intent, view]);
  const atlasEverydayAvailable = atlasEverydayEntryAvailable({
    hasClient: Boolean(everydayFragments),
    canCreate: canCreateJourney,
    canEdit: canEditJourney,
    view,
    narrativeActive: storyJourneyId !== null
      || playbackActive
      || playbackModeMenuJourneyId !== null
      || routePointContextSelection.intent !== null
      || globePickActive,
  });
  const compactHeader = compactHeaderOverflow({
    readOnly: isReadOnlyAtlasView(capabilities),
    journeyCount: journeys.length,
    everydayAvailable: atlasEverydayAvailable,
    canImport: canCreateJourney,
    canShare: shareClient !== null,
  });
  // The desktop 更多 menu may open Everyday while a Route Point context is
  // showing: the panel replaces that context in the one right-hand column, so
  // only the Route Point term is dropped from the narrative guard here.
  const desktopEverydayAvailable = !isMobileV2 && atlasEverydayEntryAvailable({
    hasClient: Boolean(everydayFragments),
    canCreate: canCreateJourney,
    canEdit: canEditJourney,
    view,
    narrativeActive: storyJourneyId !== null
      || playbackActive
      || playbackModeMenuJourneyId !== null
      || globePickActive,
  });
  // The two context cards render from these exact conditions below, so the
  // compact empty-state hero can yield to them without a second copy.
  const homeBaseContextSurfaceVisible = Boolean(
    view === "planet" && homeBaseContext && !storyJourneyId && !playbackActive && !routePointContextSelection.context,
  );
  const atlasEverydaySurfaceVisible = Boolean(
    atlasEverydayMode !== null && atlasEverydayAvailable && everydayFragments && !homeBaseContext,
  );
  // Desktop has one right-hand column: the current-journey card rests there and
  // yields completely to whichever context surface is open.
  const desktopRightSurface = isMobileV2 ? null : resolveDesktopRightSurface({
    routePoint: routePointContextVisible,
    homeBase: homeBaseContextSurfaceVisible,
    everyday: atlasEverydaySurfaceVisible,
    journey: view === "planet" && journeys.some((journey) => journey.id === activeJourneyId),
  });
  const desktopMoreActions = desktopHeaderMoreActions({
    canImport: canCreateJourney,
    everydayAvailable: desktopEverydayAvailable,
  });
  // Escape closes the open Everyday or Home Base card the way it already
  // closes a Route Point context. Text fields keep Escape for themselves, and
  // a handler that already consumed the key (a menu, a dialog) wins.
  useEffect(() => {
    if (desktopRightSurface !== "everyday" && desktopRightSurface !== "home-base") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      // Escape from inside the fragments list must never unmount unsaved or
      // in-flight fragment work; only Escape from outside it closes the card.
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], [data-everyday-fragments]")) return;
      event.preventDefault();
      if (desktopRightSurface === "everyday") closeAtlasEveryday(true);
      else clearHomeBaseContext();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clearHomeBaseContext, closeAtlasEveryday, desktopRightSurface]);
  // The menu lives in the header, which turns inert under focus mode, globe
  // picking and Playback; any of those, or Story/Composer taking over, closes it.
  const desktopHeaderInert = globeFocusMode || globePickActive || playbackActive;
  useEffect(() => {
    if (isMobileV2 || desktopHeaderInert || storyJourneyId !== null || composerOpen || importOpen) {
      setDesktopMoreOpen(false);
    }
  }, [composerOpen, desktopHeaderInert, importOpen, isMobileV2, storyJourneyId]);

  // The command bar: the owner's desktop only (mobile is restructured
  // separately), and only while the deployment routes at least one intent.
  // Guests and shared views have no `mutations`, so it never exists there.
  const commandBarEligible = mutations !== null && !isReadOnlyAtlasView(capabilities) && !isMobileV2;
  const [commandIntents, setCommandIntents] = useState<CommandIntent[]>([]);
  const [commandCapabilityTick, setCommandCapabilityTick] = useState(0);
  const [commandBarOpen, setCommandBarOpen] = useState(false);
  const commandComposerBridgeRef = useRef<CommandBarComposerBridge | null>(null);
  const commandStoryBridgeRef = useRef<CommandBarStoryBridge | null>(null);
  const [composerSentence, setComposerSentence] = useState<string | null>(null);
  useEffect(() => {
    if (!commandBarEligible) {
      setCommandIntents([]);
      return;
    }
    let active = true;
    void readCommandRouterIntents().then((intents) => {
      if (active) setCommandIntents(intents);
    });
    return () => { active = false; };
  }, [commandBarEligible, commandCapabilityTick]);
  const commandSurface = composerOpen
    ? "composer"
    : shareTarget ? "share" : storyJourneyId !== null ? "story" : "atlas";
  const commandBarVisible = commandBarEligible && commandIntents.length > 0;
  // Over the Atlas only while its header is live; over the Composer and the
  // share dialog as an overlay inside their focus trap; over the Story (which
  // covers the header) by ⌘K only, portaled above it.
  const commandBarReachable = commandBarVisible && !globePickActive && !playbackActive && (
    commandSurface !== "atlas"
    || !(desktopHeaderInert || storyJourneyId !== null || importOpen)
  );
  useEffect(() => {
    setCommandBarOpen(false);
  }, [commandSurface]);
  const hostCommandBar = (bar: ReactNode) =>
    commandSurface === "story" && typeof document !== "undefined" ? createPortal(bar, document.body) : bar;
  useEffect(() => {
    if (!commandBarReachable) setCommandBarOpen(false);
  }, [commandBarReachable]);
  useEffect(() => {
    if (!commandBarReachable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      setCommandBarOpen(true);
      document.querySelector<HTMLInputElement>(".command-bar__input")?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandBarReachable]);
  useEffect(() => {
    if (!desktopMoreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (desktopMoreMenuRef.current?.contains(target) || globeFocusTriggerRef.current?.contains(target)) return;
      setDesktopMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // An open menu owns Escape outright: it must not also close the Route
      // Point or Everyday card underneath it.
      event.preventDefault();
      event.stopPropagation();
      setDesktopMoreOpen(false);
      globeFocusTriggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    // Capture, so the menu consumes Escape before a right-surface handler.
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [desktopMoreOpen]);
  useLayoutEffect(() => {
    if (!desktopMoreOpen) return;
    const place = () => {
      const trigger = globeFocusTriggerRef.current;
      const header = trigger?.closest(".living-atlas__header");
      if (!trigger || !header) return;
      const triggerRect = trigger.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      setDesktopMoreAnchor({
        top: Math.round(triggerRect.bottom - headerRect.top + 8),
        right: Math.round(headerRect.right - triggerRect.right),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [desktopMoreOpen]);
  function closeDesktopMore() {
    setDesktopMoreOpen(false);
    globeFocusTriggerRef.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (
      view !== "planet"
      || storyJourneyId !== null
      || playbackActive
      || playbackModeMenuJourneyId !== null
      || routePointContextSelection.intent !== null
      || globePickActive
    ) {
      clearHomeBaseContext();
    }
    if (atlasEverydayMode !== null && !atlasEverydayAvailable) {
      // A narrative or pick owner took over, and it owns focus now. On both
      // layouts the opener is a 更多 trigger, which stays mounted and would
      // otherwise pull focus away from that new owner.
      closeAtlasEveryday(false);
    }
  }, [
    atlasEverydayAvailable,
    atlasEverydayMode,
    clearHomeBaseContext,
    closeAtlasEveryday,
    globePickActive,
    playbackActive,
    playbackModeMenuJourneyId,
    routePointContextSelection.intent,
    storyJourneyId,
    view,
  ]);

  const cinematicIsolation = atlasCinematicIsolationActive(playbackActive, globeFocusMode);
  useEffect(() => {
    setCinematicIsolation(cinematicIsolation);
    return () => setCinematicIsolation(false);
  }, [cinematicIsolation, setCinematicIsolation]);

  // Mobile V2 is immersive by default: desktop focus-mode and timeline views
  // are never part of the mobile state machine.
  useEffect(() => {
    if (!isMobileV2) {
      closeMobileJourneySheet();
      setMobilePickerOpen(false);
      setMobileMoreOpen(false);
      return;
    }
    setView("planet");
    setGlobeFocusMode(false);
  }, [isMobileV2]);

  // #8 + review P2: entering focus mode moves keyboard focus to the restore
  // control so the invisible trigger never keeps it; exiting restores focus
  // to the trigger. Hidden regions become `inert`, so tab order skips them.
  useEffect(() => {
    if (globeFocusMode) {
      globeFocusExitRef.current?.focus();
    }
  }, [globeFocusMode]);

  const pauseTimeline = timeCursor.pause;
  const exitGlobeFocus = useCallback(() => {
    pauseTimeline();
    clearRoutePointContext();
    setGlobeFocusMode(false);
    globeFocusTriggerRef.current?.focus();
  }, [clearRoutePointContext, pauseTimeline]);

  useEffect(() => {
    if (
      !routePointContextSelection.context
      || !routePointContextSelection.intent
      || view !== "planet"
      || storyJourneyId
      || playbackActive
      || crossPointReading
    ) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      // #514: stay detail is one explicitly-entered layer inside the existing
      // Route Point surface. Escape backs out of only that layer first.
      if (activeStayDetailId !== null) {
        setActiveStayDetailId(null);
        return;
      }
      closeRoutePointContext();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeStayDetailId,
    closeRoutePointContext,
    crossPointReading,
    playbackActive,
    routePointContextSelection.context,
    routePointContextSelection.intent,
    storyJourneyId,
    view,
  ]);

  // Esc exits focus mode. The exit control is only visible inside focus mode,
  // so exiting returns focus to the trigger button in the header.
  useEffect(() => {
    if (!globeFocusMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape"
        && !event.defaultPrevented
        && !routePointContextSelectionRef.current.context
      ) {
        exitGlobeFocus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [globeFocusMode, exitGlobeFocus]);

  const load = useCallback(async (quiet = false, quietErrorNotice?: string) => {
    const revision = ++loadRevision.current;
    // Every refresh owns fresh private-read readiness. Keep the last rendered
    // Home history while its replacement is in flight, but never let that
    // stale snapshot drive a new suggestion. If this view no longer has an
    // owner reader, clear the private history outright.
    if (listHomeBasePeriods) {
      setHomeBasePeriodsRead(false);
    } else {
      setHomeBasePeriods([]);
      setHomeBasePeriodsRead(false);
    }
    setHomeBaseDismissals(listHomeBaseDismissals ? undefined : []);
    if (!quiet) setStatus("loading");
    try {
      const journeyRows = await loadJourneyRowsWithOptionalHome({
        listJourneys,
        listHomeBasePeriods,
        listHomeBaseDismissals,
        isCurrent: () => revision === loadRevision.current,
        onHomeBasePeriods: (periods) => {
          setHomeBasePeriods(periods);
          setHomeBasePeriodsRead(true);
        },
        onHomeBaseDismissals: setHomeBaseDismissals,
      });
      const loaded = sortJourneysChronologically(journeyRows);
      if (revision !== loadRevision.current) return;
      setJourneys(loaded);
      // A normal authoritative reload may supersede the dedicated suggestion
      // refresh. Its successful Journey snapshot is equally authoritative and
      // can release that refresh's suppression gate.
      setHomeBaseSuggestionEvidenceRefreshPending(false);
      setLoadError("");
      setStatus("ready");
      return loaded;
    } catch (error) {
      if (revision !== loadRevision.current) return;
      if (quiet) {
        showNotice(quietErrorNotice ?? "旅程已保存，但最新媒体列表暂时无法刷新。稍后重新进入即可重试。");
      } else {
        setLoadError(error instanceof Error ? error.message : "无法读取旅程");
        setStatus("error");
      }
      return null;
    }
  }, [listHomeBaseDismissals, listHomeBasePeriods, listJourneys, showNotice]);

  useEffect(() => {
    void load();
    return () => {
      loadRevision.current += 1;
    };
  }, [load]);

  useEffect(() => {
    if (!arrivalJourneyId) return;
    const timeout = globalThis.setTimeout(
      () => {
        setArrivalJourneyId(null);
        setFirstArrivalBloom(null);
      },
      reduceMotion ? 500 : 2600,
    );
    return () => globalThis.clearTimeout(timeout);
  }, [arrivalJourneyId, reduceMotion]);

  useEffect(() => {
    // Explicit switches already selected the journey synchronously. Only
    // newly arrived data needs to wait for the updated timeline.
    if (!arrivalJourneyId || pendingArrivalSelection.current !== arrivalJourneyId) return;
    if (!journeys.some((journey) => journey.id === arrivalJourneyId)) return;
    pendingArrivalSelection.current = null;
    timeCursor.selectJourney(arrivalJourneyId);
  }, [arrivalJourneyId, journeys, timeCursor.selectJourney]);


  // Plain notices (save confirmations etc.) settle and clear themselves; the
  // delete-undo notice stays until the user decides.
  useEffect(() => {
    if (!notice || undoJourney) return;
    const timer = globalThis.setTimeout(clearNotice, 8000);
    return () => globalThis.clearTimeout(timer);
  }, [notice, undoJourney, clearNotice]);

  const activeJourney = journeys.find((journey) => journey.id === activeJourneyId) ?? null;
  useEffect(() => {
    if (!activeJourney || !readRecordedTrackGeometry) return undefined;
    const requestedJourneyId = activeJourney.id;
    const requestedRevision = recordedTrackRevision;
    const controller = new AbortController();
    void readRecordedTrackGeometry(requestedJourneyId, { signal: controller.signal })
      .then((operations) => {
        if (controller.signal.aborted) return;
        const segments = operations.flatMap((operation) => (
          operation.segments
            .filter((segment) => segment.points.length >= 2)
            .map((segment) => ({
              id: `${operation.operationKey}:${segment.id}`,
              points: segment.points,
            }))
        ));
        // No recorded geometry means the same saved routes. Keep their
        // vector layer and labels alive across ordinary Journey switches.
        setRecordedTrackSnapshot(segments.length ? {
          journeyId: requestedJourneyId, revision: requestedRevision, segments,
        } : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRecordedTrackSnapshot(null);
        }
      });
    return () => controller.abort();
  }, [activeJourney?.id, readRecordedTrackGeometry, recordedTrackRevision]);
  const activeJourneyQuickRecapPlanningFingerprint = useMemo(
    () => quickRecapPlanningContentFingerprint(activeJourney),
    [activeJourney],
  );
  const editingJourney = journeys.find((journey) => journey.id === editingJourneyId) ?? null;
  // Review P1: prefetch the soundtrack read while the active card is visible
  // so 播放旅程 can start audio synchronously inside the click gesture.
  useEffect(() => {
    if (!activeJourney) return;
    void prefetchSoundtrackRead(activeJourney, readMedia).catch(() => undefined);
  }, [activeJourney?.id]);
  useEffect(() => {
    setPlaybackModeMenuJourneyId(null);
  }, [activeJourney?.id]);
  useEffect(() => {
    setPlaybackOverBudgetChoice((current) => {
      if (!current) return null;
      if (current.journeyId !== activeJourney?.id) return null;
      return current.planningContentFingerprint === activeJourneyQuickRecapPlanningFingerprint
        ? current
        : null;
    });
  }, [activeJourney?.id, activeJourneyQuickRecapPlanningFingerprint]);
  const playbackOverBudgetChoiceIsCurrent = Boolean(
    playbackOverBudgetChoice
      && playbackOverBudgetChoice.journeyId === activeJourney?.id
      && playbackOverBudgetChoice.planningContentFingerprint === activeJourneyQuickRecapPlanningFingerprint,
  );
  useEffect(() => {
    if (!playbackOverBudgetChoiceIsCurrent || storyJourneyId === activeJourney?.id) return;
    playbackOverBudgetActionRef.current?.focus();
  }, [playbackOverBudgetChoiceIsCurrent, storyJourneyId, activeJourney?.id]);

  const journeyRail = useMemo(() => [...journeys].reverse(), [journeys]);
  const effectiveDraftRoute = draftPlaybackOwnsSession ? draftPlaybackPreview!.route : draftRoute;
  // #514: derived stay summaries are presentation only. Canonical Journey and
  // Route Point identity stay untouched, while a stable real Route Point acts
  // as each summary's overview anchor.
  const staySummariesByJourney = useMemo(() => new Map(
    journeys.map((journey) => {
      const includedRoutePointIds = routePointContextTemporalReveal
        ? new Set(journey.routePoints.flatMap((point, routePointIndex) => (
            routePointContextTemporallyVisible(
              journey.id,
              routePointIndex,
              routePointContextTemporalReveal,
            ) ? [point.id] : []
          )))
        : undefined;
      return [journey.id, deriveJourneyStaySummaries(journey, { includedRoutePointIds })] as const;
    }),
  ), [journeys, routePointContextTemporalReveal]);
  const stayOverviewLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const summaries of staySummariesByJourney.values()) {
      for (const summary of summaries) {
        if (summary.overviewVisible) labels.set(summary.anchorRoutePointId, summary.label);
      }
    }
    return labels;
  }, [staySummariesByJourney]);
  const activeRecordedTrackSnapshot = currentRecordedTrackSnapshot(
    recordedTrackSnapshot,
    activeJourney?.id,
    recordedTrackRevision,
  );
  const routes = useMemo(() => {
    const trackOwnerId = activeRecordedTrackSnapshot?.journeyId;
    const trackSegments = activeRecordedTrackSnapshot?.segments ?? [];
    const savedRoutes = toJourneyRoutes(journeys, stayOverviewLabels).map((route) => (
      attachRecordedTrackSegments(route, trackOwnerId, trackSegments)
    ));
    if (!effectiveDraftRoute) return savedRoutes;
    const draftRoute = attachRecordedTrackSegments(
      effectiveDraftRoute,
      trackOwnerId,
      trackSegments,
    );
    return savedRoutes.some((route) => route.id === draftRoute.id)
      ? savedRoutes.map((route) => route.id === draftRoute.id ? draftRoute : route)
      : [...savedRoutes, draftRoute];
  }, [activeRecordedTrackSnapshot, effectiveDraftRoute, journeys, stayOverviewLabels]);
  const focusPresentation = resolveMobilePlaybackPresentation(
    journeys,
    unknownCreateSemanticOwnership.selection,
    unknownCreateSemanticOwnership.fallbackJourneyId,
  );
  const mobileJourney = focusPresentation.journey;
  const showMobileTrace = useMemo(() => isMobileV2 && mobileJourney && mobileJourney.routePoints.length > 1
    && mobileJourney.routePoints.every((_, index) =>
      routePointContextTemporallyVisible(mobileJourney.id, index, routePointContextTemporalReveal)
    ), [isMobileV2, mobileJourney, routePointContextTemporalReveal]);
  const narrativeSemanticSelection = unknownCreateSemanticOwnership.selection;
  const narrativeJourneyProgress = narrativeSemanticSelection
    ? timeCursor.reveal.journeyProgress.get(narrativeSemanticSelection.journeyId)
    : undefined;
  const narrativePointProgress = narrativeSemanticSelection && narrativeSemanticSelection.pointIndex !== null
    ? timeCursor.reveal.pointProgress.get(
        `${narrativeSemanticSelection.journeyId}:${narrativeSemanticSelection.pointIndex}`,
      )
    : undefined;
  const timelineNarrativeRoutePoint = (isMobileV2 || globeFocusMode)
    && !timeCursor.hasExplicitSelection
    && narrativeSemanticSelection
    && timeCursor.cursor < 1
    && narrativeJourneyProgress !== undefined
    && narrativeJourneyProgress > 0
    && narrativePointProgress !== undefined
    && narrativePointProgress > 0
    ? {
        journeyId: narrativeSemanticSelection.journeyId,
        routePointId: narrativeSemanticSelection.pointIndex !== null
          ? journeys.find((journey) => journey.id === narrativeSemanticSelection.journeyId)
            ?.routePoints[narrativeSemanticSelection.pointIndex]?.id ?? null
          : null,
        pointIndex: narrativeSemanticSelection.pointIndex,
      }
    : null;
  const currentPlaybackNarrativeTarget = playbackActive
    && playbackNarrativeTarget?.journeyId === playbackSession.journeyId
    ? playbackNarrativeTarget
    : null;
  const playbackNarrativePoint = currentPlaybackNarrativeTarget
    ? playbackJourney?.routePoints[currentPlaybackNarrativeTarget.pointIndex] ?? null
    : null;
  const playbackNarrativeRoutePoint = currentPlaybackNarrativeTarget && playbackNarrativePoint
    ? {
        journeyId: currentPlaybackNarrativeTarget.journeyId,
        routePointId: playbackNarrativePoint.id,
        pointIndex: currentPlaybackNarrativeTarget.pointIndex,
      }
    : null;
  // Playback's logical chapter and its camera-follow command are independent.
  // The current narrative owner alone promotes a geometry-only point to the map.
  const narrativeJourneyRoutePoint = playbackActive
    ? playbackNarrativeRoutePoint
    : timelineNarrativeRoutePoint;
  const selectedJourneyRoutePoint = routePointContextSelection.context
    ? {
        journeyId: routePointContextSelection.context.journeyId,
        routePointId: routePointContextSelection.context.routePointId,
        pointIndex: routePointContextSelection.context.routePointIndex,
      }
    : timeCursor.hasExplicitSelection && timeCursor.selection?.pointIndex !== null
      && timeCursor.selection?.pointIndex !== undefined
      ? {
          journeyId: timeCursor.selection.journeyId,
          routePointId: journeys.find((journey) => journey.id === timeCursor.selection?.journeyId)
            ?.routePoints[timeCursor.selection.pointIndex]?.id ?? null,
          pointIndex: timeCursor.selection.pointIndex,
        }
      : null;
  // #514: ordinary Atlas overview shows one real Route Point anchor per
  // derived stay. The full route remains in `routes`; non-stop records retain
  // their canonical content and Playback identity without becoming ordinary
  // overview destinations.
  const selectedStaySummary = routePointContextSelection.context
    ? staySummariesByJourney.get(routePointContextSelection.context.journeyId)
      ?.find((summary) => summary.routePointIds.includes(routePointContextSelection.context!.routePointId)) ?? null
    : null;
  const activeStaySummary = selectedStaySummary?.id === activeStayDetailId
    ? selectedStaySummary
    : null;
  const overviewRoutePointIds = useMemo(() => {
    const visible = new Set<string>();
    for (const journey of journeys) {
      const summaries = staySummariesByJourney.get(journey.id) ?? [];
      journeyOverviewRoutePointIds(journey, summaries).forEach((routePointId) => {
        visible.add(routePointId);
      });
    }
    // Composer and draft Playback still expose every editable point. Their
    // route geometry and point identity are independent of saved Journey data.
    if (effectiveDraftRoute) {
      effectiveDraftRoute.points.forEach((point, index) => {
        visible.add(point.id ?? `${effectiveDraftRoute.id}:${index}`);
      });
    }
    return visible;
  }, [journeys, effectiveDraftRoute, staySummariesByJourney]);
  const visibleRoutePointIds = useMemo(() => {
    // Keep overview anchors sparse. Only a close view of the selected Journey
    // adds lodging stops, and explicit detail visibility still takes precedence.
    const selectedId = selectedJourneyRoutePoint?.routePointId;
    const narrativeId = narrativeJourneyRoutePoint?.routePointId;
    const detailIds = activeStaySummary?.routePointIds ?? [];
    const lodgingIds = activeJourney && activeJourney.id === selectedJourneyIdForHomeCamera
      && (atlasSemanticZoom === "regional" || atlasSemanticZoom === "local")
      ? activeJourney.routePoints.filter(point => point.placeRole === "accommodation" && point.overviewVisibility !== "detail").map(point => point.id)
      : [];
    const expandedIds = [...detailIds, ...lodgingIds];
    const needsCopy = expandedIds.some((id) => !overviewRoutePointIds.has(id))
      || Boolean(selectedId && !overviewRoutePointIds.has(selectedId))
      || Boolean(narrativeId && !overviewRoutePointIds.has(narrativeId));
    if (!needsCopy) return overviewRoutePointIds;
    const visible = new Set(overviewRoutePointIds);
    expandedIds.forEach((id) => visible.add(id));
    if (selectedId) visible.add(selectedId);
    if (narrativeId) visible.add(narrativeId);
    return visible;
  }, [activeJourney, activeStaySummary, atlasSemanticZoom, overviewRoutePointIds, selectedJourneyIdForHomeCamera, selectedJourneyRoutePoint?.routePointId, narrativeJourneyRoutePoint?.routePointId]);
  // At the completed overview, the timeline's last reached point can be a
  // geometry-only non-stop. Frame the Journey route instead of an absent pin.
  const focusPointHiddenByOverview = Boolean(
    !timeCursor.hasExplicitSelection
    && focusPresentation.point
    && !visibleRoutePointIds.has(focusPresentation.point.id),
  );
  const mobilePoint = focusPointHiddenByOverview ? null : focusPresentation.point;
  const focusPoint = focusPointHiddenByOverview ? null : focusPresentation.focusPoint;
  const focusRoute = focusPointHiddenByOverview || !focusPresentation.point
    ? routes.find((route) => route.id === focusPresentation.activeRouteId) ?? null
    : null;
  const initialHomeCameraAnchor = initialHomeCameraIntent
    && selectedJourneyIdForHomeCamera === null
    && !hasManualAtlasCameraInteraction
    ? { lat: initialHomeCameraIntent.latitude, lon: initialHomeCameraIntent.longitude }
    : null;
  const focusRevision = focusPresentation.focusRevision + (timeCursor.selectionRevision + timeCursor.timelineRevision) * 100_000;
  useEffect(() => {
    if (!playbackOwnership.releaseStaleState || draftPlaybackOwnsSession) return;
    setPlaybackReleaseFocusRevision((current) => nextPlaybackReleaseFocusRevision(
      current,
      playbackSession.cameraCommand?.revision ?? 0,
      focusRevision,
    ));
    setPlaybackSession((current) => releaseStalePlaybackSession(current, true));
    playbackCameraFollowingRef.current = true;
    playbackCurrentCameraTargetRef.current = null;
    setPlaybackNarrativeTarget(null);
    setPlaybackCameraFollowing(true);
    setPlaybackCameraSettledRevision(null);
    setPlaybackQuickRecap(null);
    setPlaybackPendingMode(null);
    setPlaybackFallbackMessage(null);
  }, [draftPlaybackOwnsSession, focusRevision, playbackOwnership.releaseStaleState, playbackSession.cameraCommand?.revision]);
  useEffect(() => {
    if (!draftPlaybackPreview) return;
    if (draftPlaybackPreviewStillOwnsComposer(draftPlaybackPreview, composerOpen, editingJourneyId)) return;
    if (draftPlaybackOwnsSession) {
      setPlaybackReleaseFocusRevision((current) => nextPlaybackReleaseFocusRevision(
        current,
        playbackSession.cameraCommand?.revision ?? 0,
        focusRevision,
      ));
      setPlaybackSession({ journeyId: null, soundtrackRead: null, cameraCommand: null });
      playbackCameraFollowingRef.current = true;
      playbackCurrentCameraTargetRef.current = null;
      setPlaybackNarrativeTarget(null);
      setPlaybackCameraFollowing(true);
      setPlaybackCameraSettledRevision(null);
      setPlaybackQuickRecap(null);
      setPlaybackPendingMode(null);
      setPlaybackFallbackMessage(null);
    }
    setDraftPlaybackPreview(null);
  }, [
    composerOpen,
    draftPlaybackOwnsSession,
    draftPlaybackPreview,
    editingJourneyId,
    focusRevision,
    playbackSession.cameraCommand?.revision,
  ]);
  useEffect(() => {
    if (!playbackPendingMode || !activeJourneyId) return;
    if (activeJourneyId === playbackPendingMode.journeyId) return;
    // A selection change can arrive through more than one UI surface. Make the
    // newer-intent claim here too, at the ownership boundary, so a pending
    // soundtrack completion can never restore the Story that initiated it.
    if (playbackEntryRef.current?.intentRevision === playbackReturnIntentRevisionRef.current) {
      playbackReturnIntentRevisionRef.current += 1;
    }
    playbackPreparationRevisionRef.current += 1;
    setPlaybackPendingMode(null);
    setPlaybackFallbackMessage(null);
    setPlaybackPreparationErrorId(null);
    setPlaybackPreparingId((current) => current === playbackPendingMode.journeyId ? null : current);
  }, [activeJourneyId, playbackPendingMode]);

  useEffect(() => {
    const previous = previousPlaybackPendingRef.current;
    previousPlaybackPendingRef.current = playbackPendingMode;
    if (!previous || playbackPendingMode || playbackSession.journeyId !== null) return;
    const entry = playbackEntryRef.current;
    if (!entry || entry.journeyId !== previous.journeyId) return;
    const resolution = resolvePlaybackReturn({
      entry,
      committedPosition: null,
      reason: "exited",
      currentIntentRevision: playbackReturnIntentRevisionRef.current,
      journeys,
    });
    playbackEntryRef.current = null;
    if (resolution?.surface !== "story") return;
    timeCursor.selectJourney(resolution.journeyId);
    setStoryRoutePointId(resolution.routePointId);
    setStoryInitialAssetId(resolution.assetId);
    setStoryPresentsJourneyCoverOpening(false);
    setStoryInitialSnapState(
      resolution.storySnapState === "expanded" ? "expanded" : "in-context",
    );
    setStoryFocusVisibleControlOnOpen(true);
    setStoryJourneyId(resolution.journeyId);
  }, [journeys, playbackPendingMode, playbackSession.journeyId, timeCursor.selectJourney]);
  const mobileSheetJourney = journeys.find((journey) => journey.id === mobileSheetJourneyId) ?? null;
  // A single signed read follows the selected Journey into its sheet. The
  // globe never prefetches neighbours or asks for a full-size video.
  const showHorizon = isMobileV2 && view === "planet" && mobileJourney
    && !exploringGlobe && !routePointContextVisible && !playbackActive && !globePickActive
    && !timeCursor.playing && timeCursor.scrub === null && (timeCursor.hasExplicitSelection || timeCursor.cursor === 1);
  const previewJourney = mobileSheetJourney ?? (showHorizon ? mobileJourney : null);
  const mobileCover = useMemo(() => previewJourney ? journeyCover(previewJourney) : null, [previewJourney]);
  const mobileRead = useJourneyCoverRead(mobileSheetActive || canPreviewCover(mobileCover) ? mobileCover : null, readMedia);
  const sheetPlaybackPending = !storyJourneyId && playbackPendingMode?.journeyId === mobileSheetJourneyId
    ? playbackPendingMode : null;
  const sheetPlaybackOverBudget = !storyJourneyId && playbackOverBudgetChoiceIsCurrent
    && playbackOverBudgetChoice?.journeyId === mobileSheetJourneyId;

  const playbackCameraTarget = playbackSession.cameraCommand?.target ?? null;
  const playbackJourneyRoute = routes.find((route) => route.id === playbackSession.journeyId) ?? null;
  const playbackFocusPoint = playbackCameraTarget
    ? playbackFocusPointForCameraTarget(playbackJourney, playbackCameraTarget)
    : null;
  const playbackFocusRoute = playbackCameraTarget
    ? playbackFocusRouteForCameraTarget(playbackJourneyRoute, playbackCameraTarget)
    : null;

  function claimPlaybackReturnIntent() {
    playbackReturnIntentRevisionRef.current += 1;
    return playbackReturnIntentRevisionRef.current;
  }

  function selectMobileJourney(journeyId: string) {
    setExploringGlobe(false);
    claimPlaybackReturnIntent();
    clearHomeBaseContext();
    clearRoutePointContext();
    timeCursor.selectJourney(journeyId);
    setView("planet");
    setMobilePickerOpen(false);
  }

  const chipSwipe = useJourneyChipSwipe(
    stepMobileJourney,
    () => { if (mobileJourney) setMobileSheetJourneyId(mobileJourney.id); },
    Boolean(isMobileV2 && view === "planet" && mobileJourney && !routePointContextVisible && !mobileSheetActive && !playbackActive && !globePickActive),
  );

  const stopDeparture = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stopDeparture.current?.(), []);

  function stepMobileJourney(direction: -1 | 1) {
    if (!mobileJourney || journeys.length < 2) return;
    const currentIndex = journeys.findIndex((journey) => journey.id === mobileJourney.id);
    if (currentIndex < 0) return;
    const nextIndex = Math.min(journeys.length - 1, Math.max(0, currentIndex + direction));
    if (nextIndex === currentIndex) return;
    stopDeparture.current?.();
    stopDeparture.current = releaseHorizon();
    selectMobileJourney(journeys[nextIndex].id);
  }

  async function handleSaved(
    result: JourneySaveResult,
    callbackScope: JourneySaveCallbackScope,
  ) {
    const edited = editingJourneyId === result.journey.id;
    const arrivalHandoff = resolveJourneyArrivalHandoff({
      journeyId: result.journey.id,
      editingJourneyId,
      callbackScope,
    });
    const firstArrival = isFirstJourneyArrival({
      journeyCountBeforeSave: journeys.length,
      arrivalJourneyId: arrivalHandoff,
    });
    setJourneys((current) => mergeJourney(current, result.journey));
    if (callbackScope === "initial-save" && !reduceMotion) setBrandMoment("arrived");
    if (arrivalHandoff) {
      setArrivalIsSwitch(false);
      pendingArrivalSelection.current = arrivalHandoff;
      setArrivalJourneyId(arrivalHandoff);
      if (firstArrival && !reduceMotion) {
        firstArrivalBloomRevision.current += 1;
        setFirstArrivalBloom({
          scope: firstArrivalBloomScope,
          routeId: arrivalHandoff,
          revision: firstArrivalBloomRevision.current,
        });
      }
    }
    setDraftRoute(null);
    setUndoJourney(null);
    showNotice(callbackScope === "media-retry"
      ? result.mediaErrors.length > 0
        ? "媒体重试完成；仍有部分媒体未上传成功。"
        : "媒体重试已完成。"
      : edited
        ? result.mediaErrors.length > 0
          ? "旅程修改已保存；未上传成功的媒体仍可重试。"
          : "旅程修改已保存。"
        : result.mediaErrors.length > 0
          ? "旅程已抵达图谱；未上传成功的媒体已在创建器中列出。"
          : "旅程已抵达你的私人图谱。"
    );
    await load(true);
  }

  function openCreateComposer() {
    if (!canCreateJourney) return;
    closeAtlasEveryday(false);
    setInitialImport(null);
    setEditingJourneyId(null);
    setComposerSentence(null);
    setComposerOpen(true);
  }

  /** A command-bar card: the Composer opens reading this sentence. */
  function openCreateComposerWithSentence(sentence: string) {
    if (!canCreateJourney) return;
    openCreateComposer();
    setComposerSentence(sentence);
  }

  /** A command-bar card: the Story of this Journey, as its timeline card opens it. */
  function openJourneyStoryFromCommand(journeyId: string) {
    claimPlaybackReturnIntent();
    timeCursor.selectJourney(journeyId);
    setStoryRoutePointId(null);
    setStoryInitialAssetId(null);
    setStoryPresentsJourneyCoverOpening(true);
    setStoryInitialSnapState("in-context");
    setStoryFocusVisibleControlOnOpen(false);
    setStoryJourneyId(journeyId);
  }

  function openAtlasEveryday(
    mode: Exclude<EverydayFragmentsMode, null>,
    opener?: HTMLButtonElement,
    { replaceRoutePoint = false }: { replaceRoutePoint?: boolean } = {},
  ) {
    if (!(replaceRoutePoint ? desktopEverydayAvailable : atlasEverydayAvailable)) return;
    // Desktop 更多 → 日常 replaces an open Route Point context instead of
    // stacking beside it; its focus returns to the 更多 trigger, not the label.
    if (replaceRoutePoint && routePointContextSelection.intent !== null) closeRoutePointContext(false);
    atlasEverydayOpenerRef.current = opener ?? null;
    clearHomeBaseContext();
    setAtlasEverydayMode(mode);
  }

  function openImport() {
    if (!canCreateJourney) return;
    setImportMounted(true);
    setImportOpen(true);
  }

  function editJourney(journeyId: string) {
    if (!canEditJourney) return;
    cancelStoryPlaybackPreparation(journeyId);
    setInitialImport(null);
    timeCursor.selectJourney(journeyId);
    setStoryJourneyId(null);
    setStoryRoutePointId(null);
    setMobileSheetJourneyId(null);
    setEditingJourneyId(journeyId);
    setView("planet");
    setComposerOpen(true);
  }

  async function removeJourney(journeyId: string) {
    if (!mutations) return;
    const removed = journeys.find((journey) => journey.id === journeyId) ?? null;
    setJourneyMutationPending(true);
    try {
      await mutations.deleteJourney(journeyId);
    } finally {
      setJourneyMutationPending(false);
    }
    const remaining = journeys.filter((journey) => journey.id !== journeyId);
    setJourneys(remaining);
    setStoryJourneyId(null);
    setStoryRoutePointId(null);
    setMobileSheetJourneyId(null);
    setUndoJourney(removed);
    showNotice("旅程已从图谱移除；7 天内可以撤销，媒体尚未清理。");
  }

  async function undoRemovedJourney() {
    if (!undoJourney || !mutations) return;
    setJourneyMutationPending(true);
    try {
      const restored = await mutations.restoreJourney(undoJourney.id);
      setJourneys((current) => mergeJourney(current, restored));
      if (!reduceMotion) setBrandMoment("arrived");
      setArrivalIsSwitch(false);
      pendingArrivalSelection.current = restored.id;
      setArrivalJourneyId(restored.id);
      setUndoJourney(null);
      showNotice("旅程已恢复到图谱。");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "无法恢复这段旅程");
    } finally {
      setJourneyMutationPending(false);
    }
  }

  function selectJourney(journeyId: string, source?: HTMLElement | null) {
    claimPlaybackReturnIntent();
    clearHomeBaseContext();
    clearRoutePointContext();
    const switching = activeJourneyId !== null;
    morphJourneyCard(source ?? null, switching, () => {
      timeCursor.selectJourney(journeyId);
      if (switching) {
        setSwitchDirection(journeyRail.findIndex(({ id }) => id === journeyId)
          > journeyRail.findIndex(({ id }) => id === activeJourneyId) ? "earlier" : "later");
      }
      pendingArrivalSelection.current = null;
      setArrivalIsSwitch(switching);
      setArrivalJourneyId(journeyId);
      if (view === "timeline") setView("planet");
    });
  }

  function revealRoutePointContext(journeyId: string, routePointId: string) {
    const activeElement = document.activeElement;
    if (
      activeElement instanceof Element
      && activeElement !== document.body
      && typeof (activeElement as Element & { focus?: unknown }).focus === "function"
      && !activeElement.closest("[data-route-point-context]")
    ) {
      // SVG Route Point labels are legal keyboard triggers too. Preserve both
      // the current node and its stable identity because scene arbitration may
      // replace that node while the context is open.
      const routeLabel = activeElement.closest<SVGGElement>(
        ".particle-earth-route__label[data-journey-route][data-route-point-id]",
      );
      routePointContextReturnFocusRef.current = {
        element: activeElement as Element & {
          focus: (options?: FocusOptions) => void;
        },
        journeyId: routeLabel?.dataset.journeyRoute ?? null,
        routePointId: routeLabel?.dataset.routePointId ?? null,
      };
    }
    if (journeyId !== activeJourneyIdRef.current) {
      clearRoutePointContext();
      return;
    }
    clearHomeBaseContext();
    routePointMediaEvidenceRef.current.clear();
    const targetStayId = staySummariesByJourney.get(journeyId)
      ?.find((summary) => summary.routePointIds.includes(routePointId))?.id ?? null;
    if (activeStayDetailId !== null && activeStayDetailId !== targetStayId) {
      setActiveStayDetailId(null);
    }
    const requested = requestRoutePointContextSelection(
      routePointContextSelectionRef.current,
      journeyId,
      routePointId,
    );
    routePointContextSelectionRef.current = requested.selection;
    const journey = journeysRef.current.find((candidate) => candidate.id === journeyId) ?? null;
    const resolved = resolveRoutePointContextSelection(
      requested.selection,
      requested.intent,
      journey ? buildRoutePointContext(journey, routePointId, routePointMediaEvidenceRef.current) : null,
    );
    routePointContextSelectionRef.current = resolved;
    setRoutePointContextSelection(resolved);
  }

  function openCrossPointReading(targetRoutePointId: string) {
    const source = routePointContextSelectionRef.current.context;
    if (!source || source.journeyId !== activeJourneyIdRef.current) return;
    const journey = journeysRef.current.find((candidate) => candidate.id === source.journeyId) ?? null;
    if (!journey || !resolveReadableCrossPointTarget(journey, source, targetRoutePointId)) return;
    crossPointReadingRevisionRef.current += 1;
    setCrossPointReadingIntent(beginCrossPointReading(
      crossPointReadingRevisionRef.current,
      source,
      targetRoutePointId,
    ));
  }

  function escalateCrossPointReadingToStory() {
    if (!crossPointReading) return;
    const { journeyId, targetRoutePointId } = crossPointReading.intent;
    // Escalation is the explicit boundary where transient reading may become the
    // committed Route Point observation. Commit the logical context before Story
    // opens so note-only targets return to this record even when there is no
    // representative media element for a shared-element return morph.
    revealRoutePointContext(journeyId, targetRoutePointId);
    setCrossPointReadingIntent(null);
    openJourneyStory(journeyId, targetRoutePointId);
  }

  // The media shell is one presentation owner whether the user enters from a
  // Journey cover or a Route Point. Route Point entry gets one short-lived
  // observation aperture beside the CURRENT projected marker; no geographic
  // coordinate is persisted in React state.
  function openJourneyStory(journeyId: string, routePointId: string | null, presentJourneyCoverOpening = false) {
    setStoryEditor(null);
    claimPlaybackReturnIntent();
    setStoryInitialSnapState("in-context");
    setStoryFocusVisibleControlOnOpen(false);
    const targetJourney = journeys.find((candidate) => candidate.id === journeyId) ?? null;
    const routeContext = routePointId && targetJourney
      ? buildRoutePointContext(targetJourney, routePointId)
      : null;
    const sharedAssetId = routePointId === null
      ? targetJourney ? journeyCover(targetJourney)?.id ?? null : null
      : routeContext?.representativeAssetId ?? null;
    setStoryInitialAssetId(routePointId ? sharedAssetId : null);

    const representative = routePointId && sharedAssetId
      ? routePointRepresentativeVisual(sharedAssetId)
      : null;
    const observationSource = routePointId && representative
      ? createPlaceMediaObservationElement({
          journeyId,
          routePointId,
          mediaSource: representative,
          compact: isMobileV2,
          paintSource: true,
        })
      : null;
    const cover = journeyCoverElement();
    const sourceElement = routePointId === null
      ? cover?.dataset.atlasCoverId === sharedAssetId ? cover : null
      : observationSource;

    runSharedElementMorph({
      source: sourceElement,
      coverFlight: !routePointId && sharedAssetId && presentJourneyCoverOpening
        && (mediaPresentation === "classic" || mediaPresentation === "note-overlay")
        ? { assetId: sharedAssetId, direction: "open", scatter: isMobileV2 ? scatterStoryPhoto : undefined } : undefined,
      name: routePointId
        ? `place-media-${journeyId}-${routePointId}-${sharedAssetId ?? "media"}`
        : `journey-cover-${journeyId}`,
      update: () => {
        timeCursor.selectJourney(journeyId);
        setStoryRoutePointId(routePointId);
        setStoryPresentsJourneyCoverOpening(presentJourneyCoverOpening && routePointId === null);
        setStoryJourneyId(journeyId);
      },
      // Same-asset identity is mandatory. An image/video element is the best
      // destination; a ready persistent media page is the video-preview
      // fallback and still belongs to that exact asset.
      resolveTarget: () => {
        if (!sharedAssetId) return null;
        const stage = document.querySelector<HTMLElement>(".journey-story .journey-story__media");
        if (!stage) return null;
        const direct = [...stage.querySelectorAll<HTMLElement>("[data-shared-media-id]")]
          .find((element) => element.dataset.sharedMediaId === sharedAssetId);
        if (direct) return direct;
        // #555: one asset can be both the opening and the next page.
        // A ready neighbour must never become the landing rectangle.
        const page = stage.querySelector<HTMLElement>('[data-media-page="current"]');
        return page?.dataset.mediaPageId === sharedAssetId && page.dataset.mediaPageReady === "true"
          ? page : null;
      },
      // #489 C/V6: the page that will carry this asset exists in the opening
      // commit, well before its read/decode publishes readiness. Hand it to the
      // morph now so the picture cannot paint at its final size and then be
      // hidden again for the clone to fly in from the trigger's geometry.
      claimDestination: () => {
        if (!sharedAssetId) return null;
        const stage = document.querySelector<HTMLElement>(".journey-story .journey-story__media");
        const page = stage?.querySelector<HTMLElement>('[data-media-page="current"]');
        return page?.dataset.mediaPageId === sharedAssetId ? page : null;
      },
      // Signed reads/decode settle after the opening commit. Keep the source
      // only while the same asset remains the current Story intent.
      isTargetCurrent: () => {
        const stage = document.querySelector<HTMLElement>(".journey-story .journey-story__media");
        return Boolean(sharedAssetId && stage
          && stage.querySelector<HTMLElement>('[data-media-page="current"]')?.dataset.mediaPageId === sharedAssetId
          && !stage.querySelector('[data-media-incoming="true"], [role="alert"]')
          && !document.querySelector('.journey-story-fullscreen:not([hidden])'));
      },
      onCleanup: observationSource ? () => observationSource.remove() : undefined,
    });
  }

  function openShareSurface(lockedJourneyId: string | null, prefill?: ShareDialogPrefill) {
    shareRestoreAtlasTriggerRef.current = true;
    closeMobileJourneySheet();
    const target = prefill ? { lockedJourneyId, prefill, prefillKey: Date.now() } : { lockedJourneyId };
    if (storyJourneyId !== null) {
      closeJourneyStory(null, () => setShareTarget(target));
      return;
    }
    setShareTarget(target);
  }

  /**
   * A trial reader hands over to classic Story at the entry being read: its
   * asset when it has one, and always its Route Point, so a note-only point
   * opens where its note can be read and edited.
   */
  function openClassicStory(target: { routePointId: string | null; assetId: string | null }) {
    setStoryRoutePointId(target.routePointId);
    setStoryInitialAssetId(target.assetId);
    setStoryPresentsJourneyCoverOpening(false);
    setStoryInitialSnapState("in-context");
    if (storyJourneyId) setStoryEditor({ journeyId: storyJourneyId, preference: mediaPresentation });
  }

  function navigateStoryJourney(id: string) {
    setStoryEditor(null);
    claimPlaybackReturnIntent();
    timeCursor.selectJourney(id);
    setStoryRoutePointId(null);
    setStoryInitialAssetId(null);
    // #555: switching to another Journey inside Story opens that whole Journey
    // from its start, exactly like opening it from its card, so it presents
    // that Journey's cover opening.
    setStoryPresentsJourneyCoverOpening(true);
    setStoryInitialSnapState("in-context");
    setStoryFocusVisibleControlOnOpen(false);
    setStoryJourneyId(id);
  }

  function closeJourneyStory(source: HTMLElement | null, afterClose?: () => void) {
    const journeyId = storyJourneyId;
    const observation = storyObservationRef.current;
    const currentJourney = journeyId
      ? journeysRef.current.find((candidate) => candidate.id === journeyId) ?? null
      : null;
    const returnRoutePointId = resolvePlaceMediaReturnRoutePointId({
      storyJourneyId: journeyId,
      activeJourneyId: activeJourneyIdRef.current,
      observation,
      openingRoutePointId: storyRoutePointId,
      currentRoutePointIds: currentJourney?.routePoints.map((point) => point.id) ?? [],
    });
    // A Route Point can be the current Story observation without having a
    // presentable media frame. A frame from the previous point must not fly to
    // the new point merely because it was the last drawable Story source.
    const sourceMatchesReturnPoint = currentJourney?.media.some((asset) => (
      asset.id === source?.dataset.sharedMediaId && asset.routePointId === returnRoutePointId
    )) ?? false;
    const returnSource = returnRoutePointId && !sourceMatchesReturnPoint ? null : source;
    const observationTarget = returnSource && journeyId && returnRoutePointId
      ? createPlaceMediaObservationElement({
          journeyId,
          routePointId: returnRoutePointId,
          mediaSource: returnSource,
          compact: isMobileV2,
          paintSource: false,
        })
      : null;

    claimPlaybackReturnIntent();
    if (journeyId && playbackSession.journeyId === null) cancelStoryPlaybackPreparation(journeyId);
    runSharedElementMorph({
      // If no live Route Point aperture can be measured, close directly into
      // the semantic context instead of morphing its media into a Journey card.
      source: returnRoutePointId && !observationTarget ? null : returnSource,
      coverFlight: !returnRoutePointId && returnSource?.dataset.sharedMediaId
        ? { assetId: returnSource.dataset.sharedMediaId, direction: "return", scatter: isMobileV2 ? scatterStoryPhoto : undefined } : undefined,
      name: observationTarget && journeyId && returnRoutePointId
        ? `place-media-${journeyId}-${returnRoutePointId}-return`
        : `journey-cover-${journeyId ?? "story"}`,
      update: () => {
        setStoryEditor(null);
        setStoryJourneyId(null);
        setStoryRoutePointId(null);
        setStoryInitialAssetId(null);
        setStoryInitialSnapState("in-context");
        setStoryFocusVisibleControlOnOpen(false);
        afterClose?.();
        if (!afterClose && journeyId && returnRoutePointId) {
          revealRoutePointContext(journeyId, returnRoutePointId);
        }
      },
      resolveTarget: () => {
        if (observationTarget) return observationTarget;
        const cover = journeyCoverElement();
        return cover && cover.dataset.atlasCoverId === returnSource?.dataset.sharedMediaId ? cover : null;
      },
      isTargetCurrent: observationTarget && journeyId && returnRoutePointId
        ? () => {
            if (activeJourneyIdRef.current !== journeyId) return false;
            const latestJourney = journeysRef.current.find((candidate) => candidate.id === journeyId);
            if (!latestJourney?.routePoints.some((point) => point.id === returnRoutePointId)) return false;
            const latestObservation = storyObservationRef.current;
            return latestObservation?.journeyId === journeyId
              && latestObservation.routePointId === returnRoutePointId
              && Boolean(liveRoutePointMarker(journeyId, returnRoutePointId));
          }
        : undefined,
      onCleanup: observationTarget ? () => observationTarget.remove() : undefined,
    });
  }

  const homeNarrativeContextForJourney = useCallback((targetJourney: Journey | null): HomeNarrativeContext | null => {
    if (!targetJourney) return null;
    return resolveHomeNarrativeContext({
      startedOn: targetJourney.startedOn,
      endedOn: targetJourney.endedOn,
      firstRoutePoint: targetJourney.routePoints[0] ?? null,
      lastRoutePoint: targetJourney.routePoints.at(-1) ?? null,
      periods: homeBasePeriods,
      capabilities,
    });
  }, [capabilities, homeBasePeriods]);

  const playbackHomeNarrativeContext = useMemo(
    () => playbackQuickRecap?.homeNarrativeContext ?? homeNarrativeContextForJourney(playbackSourceJourney),
    [homeNarrativeContextForJourney, playbackQuickRecap?.homeNarrativeContext, playbackSourceJourney],
  );

  // Review P1: a network await does NOT preserve the click's transient user
  // activation. So: if the soundtrack read is already cached, start playback
  // synchronously (the overlay's first play() stays inside the gesture);
  // otherwise the first click only prefetches and the button switches to
  // 正在准备配乐… — the user clicks again once it is ready, and THAT click
  // starts playback with a cached URL. No silent first soundtrack.
  // Draft Playback Preview follows the same soundtrack user-activation rule as
  // persisted Playback, but it never saves or uploads to make a preview source.
  // Pending local Files stay in the Composer and are represented only by the
  // snapshot's excluded count; persisted media can keep using ordinary reads.
  function startDraftPlaybackPreview(snapshot: DraftPlaybackPreviewSnapshot) {
    preloadJourneyPlaybackOverlay();
    const ownerId = draftPlaybackPreviewOwnerKey(snapshot.sourceJourneyId);
    const cachedRead = cachedSoundtrackRead(snapshot.journey);
    if (playbackEntryNeedsPreparation(snapshot.journey, cachedRead)) {
      setPlaybackPreparingId(ownerId);
      void prefetchSoundtrackRead(snapshot.journey, readMedia)
        .catch(() => null)
        .finally(() => setPlaybackPreparingId((current) => current === ownerId ? null : current));
      return;
    }

    claimPlaybackReturnIntent();
    playbackEntryRef.current = null;
    clearHomeBaseContext();
    clearRoutePointContext();
    setDraftPlaybackPreview(snapshot);
    setPlaybackQuickRecap(null);
    setPlaybackFallbackMessage(null);
    setPlaybackPendingMode(null);
    setPlaybackOverBudgetChoice(null);
    setPlaybackModeMenuJourneyId(null);
    atlasHomeCameraFreshRef.current = false;
    setInitialHomeCameraIntent(null);
    setPlaybackSession({
      journeyId: ownerId,
      soundtrackRead: cachedRead,
      cameraCommand: null,
    });
    playbackCameraFollowingRef.current = true;
    playbackCurrentCameraTargetRef.current = null;
    setPlaybackNarrativeTarget(null);
    setPlaybackCameraFollowing(true);
    setPlaybackCameraSettledRevision(null);
  }

  function closeMobileJourneySheet() {
    if (mobileSheetJourneyId && !storyJourneyId) cancelStoryPlaybackPreparation(mobileSheetJourneyId);
    setMobileSheetJourneyId(null);
  }

  function cancelStoryPlaybackPreparation(journeyId: string) {
    if (playbackPendingMode?.journeyId !== journeyId
      && playbackOverBudgetChoice?.journeyId !== journeyId) return;
    playbackPreparationRevisionRef.current += 1;
    if (playbackEntryRef.current?.journeyId === journeyId) playbackEntryRef.current = null;
    setPlaybackPendingMode(null);
    setPlaybackOverBudgetChoice(null);
    setPlaybackModeMenuJourneyId(null);
    setPlaybackFallbackMessage(null);
    setPlaybackPreparationErrorId(null);
    setPlaybackPreparingId((current) => current === journeyId ? null : current);
  }

  function startPlayback(
    journeyId: string,
    requestedMode: "full" | "quick-recap" = "full",
    carriedFallbackMessage: string | null = null,
  ) {
    preloadJourneyPlaybackOverlay();
    clearHomeBaseContext();
    const journey = journeys.find((candidate) => candidate.id === journeyId) ?? null;
    if (!journey) return;
    // The sheet pins its Journey while the timeline behind it may keep
    // advancing. Claim that Journey only on an explicit playback request.
    const fromSheet = mobileSheetActive && mobileSheetJourneyId === journeyId && !storyJourneyId;
    if (fromSheet) timeCursor.selectJourney(journeyId);
    const preparationRevision = ++playbackPreparationRevisionRef.current;
    setPlaybackPreparationErrorId(null);
    setDraftPlaybackPreview(null);
    let mode = requestedMode;
    let quickRecap: PreparedQuickRecapPlayback | null = null;
    let fallbackMessage = carriedFallbackMessage;
    if (mode === "quick-recap") {
      // The opening plan is budgeted at PLAYBACK_INITIAL_TEMPO and the director
      // starts at the plan's tempo (the overlay seeds it from `plan.tempo`), so
      // the two agree even when the planner fell back to the faster tempo
      // because the Stops left no room for a transit via; a later change
      // re-plans below.
      const preparation = prepareQuickRecapPlaybackResult(journey, {
        generatedAt: new Date().toISOString(),
        tempo: PLAYBACK_INITIAL_TEMPO,
        tempoFallback: "fast",
        homeNarrativeContext: homeNarrativeContextForJourney(journey),
      });
      quickRecap = preparation.playback;
      if (!quickRecap && preparation.fallbackReason === "over-budget") {
        setPlaybackQuickRecap(null);
        setPlaybackFallbackMessage("当前回顾时长放不下所有必要的旅程点。");
        setPlaybackPendingMode(null);
        setPlaybackOverBudgetChoice({
          journeyId,
          planningContentFingerprint: quickRecapPlanningContentFingerprint(journey),
        });
        if (!fromSheet) setPlaybackModeMenuJourneyId(storyJourneyId === journeyId ? null : journeyId);
        return;
      }
      if (!quickRecap) {
        mode = "full";
        fallbackMessage = "这段旅程还没有可用于快速回顾的照片或视频，已切换为完整播放。";
      }
    } else if (!carriedFallbackMessage) {
      fallbackMessage = null;
    }
    setPlaybackOverBudgetChoice(null);

    const continuingPending = playbackPendingMode?.journeyId === journeyId
      && playbackEntryRef.current?.journeyId === journeyId;
    const entryRevision = continuingPending
      ? playbackEntryRef.current!.intentRevision
      : claimPlaybackReturnIntent();
    playbackEntryRef.current = capturePlaybackEntryForContext(
      journeyId,
      storyJourneyId,
      storyRoutePointId,
      storyObservationRef.current,
      entryRevision,
      fromSheet ? "mobile-sheet" : "atlas",
    );

    const cachedRead = cachedSoundtrackRead(journey);
    if (playbackEntryNeedsPreparation(journey, cachedRead)) {
      setPlaybackSession((current) => ({ ...current, soundtrackRead: null }));
      setPlaybackQuickRecap(null);
      setPlaybackFallbackMessage(fallbackMessage);
      setPlaybackPendingMode({ journeyId, mode, fallbackMessage });
      setPlaybackModeMenuJourneyId(null);
      setPlaybackPreparingId(journeyId);
      void prefetchSoundtrackRead(journey, readMedia)
        .then((url) => {
          if (preparationRevision === playbackPreparationRevisionRef.current && !url) {
            setPlaybackPreparationErrorId(journeyId);
          }
        }, () => {
          if (preparationRevision === playbackPreparationRevisionRef.current) {
            setPlaybackPreparationErrorId(journeyId);
          }
        })
        .finally(() => {
          if (preparationRevision === playbackPreparationRevisionRef.current) {
            setPlaybackPreparingId((current) => current === journeyId ? null : current);
          }
        });
      return;
    }
    setPlaybackQuickRecap(mode === "quick-recap" ? quickRecap : null);
    setPlaybackFallbackMessage(fallbackMessage);
    setPlaybackPendingMode(null);
    setPlaybackModeMenuJourneyId(null);
    setMobileSheetJourneyId(null);
    setStoryJourneyId(null);
    setStoryRoutePointId(null);
    setStoryInitialAssetId(null);
    setStoryInitialSnapState("in-context");
    setStoryFocusVisibleControlOnOpen(false);
    atlasHomeCameraFreshRef.current = false;
    setInitialHomeCameraIntent(null);
    setPlaybackSession({
      journeyId,
      soundtrackRead: cachedRead,
      cover: !reduceMotion && !storyJourneyId ? captureCover(journeyCover(journey)?.id, fromSheet) : undefined,
      // The overlay issues the intro route command after mount. Clearing any
      // previous command keeps camera ownership explicit across playback runs.
      cameraCommand: null,
    });
    playbackCameraFollowingRef.current = true;
    playbackCurrentCameraTargetRef.current = null;
    setPlaybackNarrativeTarget(null);
    setPlaybackCameraFollowing(true);
    setPlaybackCameraSettledRevision(null);
  }

  const playbackStepDurationResolver = useCallback((
    targetJourney: Journey,
    step: PlaybackStep,
    tempo: PlaybackTempo,
  ) => (
    playbackQuickRecap
      ? quickRecapStepDurationMs(targetJourney, step, playbackQuickRecap.plan, tempo)
      : undefined
  ), [playbackQuickRecap]);

  // #195 Phase 2: the Edit Plan owns the trim window, so the overlay reads it
  // from here the same way it reads a beat's length. Without a plan there is no
  // declared trim and Full Playback keeps its `ended` ownership.
  const playbackMediaTrimResolver = useCallback((
    targetJourney: Journey,
    step: PlaybackStep,
  ) => (
    playbackQuickRecap
      ? quickRecapStepTrim(targetJourney, step, playbackQuickRecap.plan)
      : null
  ), [playbackQuickRecap]);

  // Decision D1: in Quick Recap the target duration wins over tempo, so a tempo
  // change is a plan rebuild rather than a rescale — the recap keeps its ~45 s
  // promise at every tempo. The director still owns tempo state; it only
  // reports the change here, where the Edit Plan lives.
  //
  // A rebuild that no longer fits the budget keeps the plan that is playing:
  // dropping the viewer into Full Playback mid-recap would be a harsher answer
  // to a pacing control than leaving that one tempo without effect. The overlay
  // remaps the current step across the rebuild (`remapPlaybackStepIndex`).
  //
  // The rebuild reads the *source* journey, never the projected one already in
  // state: the projection carries only the previous plan's selection, so
  // re-planning from it could never bring an omitted asset back.
  const handlePlaybackTempoChange = useCallback((tempo: PlaybackTempo) => {
    if (!playbackSourceJourney || !playbackQuickRecap) return false;
    const rebuilt = prepareQuickRecapPlaybackResult(playbackSourceJourney, {
      generatedAt: new Date().toISOString(),
      tempo,
      homeNarrativeContext: homeNarrativeContextForJourney(playbackSourceJourney),
    });
    if (!rebuilt.playback) return false;
    setPlaybackQuickRecap(rebuilt.playback);
    // The overlay blocks prefetch at the tempo revision until this parent-owned
    // projection commit is observed by the director as its plan-scope revision.
    return true;
  }, [homeNarrativeContextForJourney, playbackQuickRecap, playbackSourceJourney]);

  function handlePlaybackClose(handoff: {
    reason: PlaybackReturnReason;
    position: PlaybackLogicalPosition | null;
  }) {
    const closingDraftPreview = draftPlaybackOwnsSession;
    const entry = playbackEntryRef.current;
    playbackEntryRef.current = null;
    setPlaybackReleaseFocusRevision((current) => nextPlaybackReleaseFocusRevision(
      current,
      playbackSession.cameraCommand?.revision ?? 0,
      focusRevision,
    ));
    setPlaybackSession({ journeyId: null, soundtrackRead: null, cameraCommand: null });
    playbackCameraFollowingRef.current = true;
    playbackCurrentCameraTargetRef.current = null;
    setPlaybackNarrativeTarget(null);
    setPlaybackCameraFollowing(true);
    setPlaybackCameraSettledRevision(null);
    setPlaybackQuickRecap(null);
    setPlaybackPendingMode(null);
    setPlaybackFallbackMessage(null);
    if (closingDraftPreview) {
      setDraftPlaybackPreview(null);
      return;
    }
    if (!entry) return;

    const resolution = resolvePlaybackReturn({
      entry,
      committedPosition: handoff.position,
      reason: handoff.reason,
      currentIntentRevision: playbackReturnIntentRevisionRef.current,
      journeys,
    });
    if (!resolution) return;
    if (resolution.journeyId) timeCursor.selectJourney(resolution.journeyId);
    if (resolution.surface === "atlas") {
      setStoryJourneyId(null);
      setStoryRoutePointId(null);
      setStoryInitialAssetId(null);
      setStoryInitialSnapState("in-context");
      setStoryFocusVisibleControlOnOpen(false);
      if (resolution.fallbackReason === "journey-unavailable") {
        showNotice("这段旅程已不在当前图谱中，已返回图谱。");
      }
      return;
    }
    setStoryRoutePointId(resolution.routePointId);
    setStoryInitialAssetId(resolution.assetId);
    setStoryPresentsJourneyCoverOpening(false);
    setStoryInitialSnapState(
      resolution.storySnapState === "expanded" ? "expanded" : "in-context",
    );
    setStoryFocusVisibleControlOnOpen(true);
    setStoryJourneyId(resolution.journeyId);
  }

  function startGlobePick(accept: (point: GlobePointPick) => void) {
    // Globe picking takes the pointer surface from Atlas. A Route Point detail
    // left open after Story would otherwise cover the pickable canvas on mobile.
    if (routePointContextSelectionRef.current.intent) closeRoutePointContext(false);
    globePickAccept.current = accept;
    setGlobePickActive(true);
    setView("planet");
  }

  function cancelGlobePick() {
    globePickAccept.current = null;
    setGlobePickActive(false);
  }

  function completeGlobePick(point: GlobePointPick) {
    const accept = globePickAccept.current;
    cancelGlobePick();
    accept?.(point);
  }

  if (status === "loading") {
    return (
      <main className="living-atlas is-loading" aria-busy="true">
        <StartripsBrandLoader message="正在读取你的私人星轨…" />
      </main>
    );
  }

  if (status === "error") {
    return (
      <main className="living-atlas is-error">
        <StartripsRecoverySurface
          kind="error"
          detail={loadError}
          onPrimaryAction={() => void load()}
        />
      </main>
    );
  }

  const railIsolation = journeyRailIsolation(playbackActive, globePickActive, globeFocusMode);
  // Compact mobile has one band between the header and the dock. The empty
  // hero and its CTA share it with every context card, so while any card is
  // open the hero yields: it stays mounted, so its signature clip does not
  // replay when the card closes, but it is unseen, inert and out of hit
  // testing, so its CTA can never sit over or under a card's controls.
  const compactContextSurfaceOpen = isMobileV2
    && (homeBaseContextSurfaceVisible || atlasEverydaySurfaceVisible || routePointContextVisible);

  return (
    <main
      className={`living-atlas${isMobileV2 ? " is-mobile-v2" : ""}${arrivalJourneyId ? " has-arrival" : ""}${globePickActive ? " is-globe-picking" : ""}${playbackActive ? " is-playback" : ""}${globeFocusState(globeFocusMode).className}`}
      data-mobile-v2={compactMobileLayoutMarker(isMobileV2)}
      data-globe-focus={globeFocusState(globeFocusMode).dataAttribute}
      data-arrival-journey={arrivalJourneyId ?? undefined}
      data-journey-count={journeys.length}
    >
      <div
        className="living-atlas__globe"
        aria-hidden={view !== "planet"}
        inert={view !== "planet" || undefined}
      >
        {lightweightGlobe ? (
          <div className="living-atlas__qa-globe" aria-hidden="true" />
        ) : (
          <GlobeComponent
            focusPoint={playbackCameraUsesPointFocus(playbackCameraTarget)
              ? playbackFocusPoint
              : resolveInitialHomeOwnedFocusPoint(focusPoint, initialHomeCameraAnchor)}
            focusRoute={playbackCameraTarget
              ? playbackFocusRoute
              : initialHomeCameraAnchor ? null : focusRoute}
            initialCameraAnchor={initialHomeCameraAnchor}
            focusRevision={playbackSession.cameraCommand?.revision
              ?? Math.max(
                focusRevision + initialHomeCameraRevision,
                playbackReleaseFocusRevision,
              )}
            focusEnabled={!playbackActive || playbackCameraFollowing}
            focusFlightPending={playbackActive && playbackCameraFollowing
              && playbackSession.cameraCommand?.target.kind === "point"
              && playbackCameraSettledRevision !== playbackSession.cameraCommand?.revision}
            onFocusSettled={(revision) => {
              if (playbackActive && revision === playbackSession.cameraCommand?.revision) {
                setPlaybackCameraSettledRevision(revision);
              }
            }}
            focusFlightProfile={playbackCameraTarget?.kind === "point"
              ? playbackCameraTarget.choreography ?? "nearby"
              : playbackCameraTarget?.kind === "route" ? "overview" : undefined}
            focusColor={draftPlaybackOwnsSession ? playbackSourceJourney?.lightColor : focusPresentation.journey?.lightColor}
            journeyRoutes={routes}
            routeEditingEnabled={canEditJourney && mutations !== null && !draftRoute && !playbackActive && !globePickActive && storyJourneyId === null}
            onRouteSegmentSaved={(journeyId, segment) => {
              setJourneys((current) => current.map((journey) => {
                if (journey.id !== journeyId) return journey;
                const points = journey.routePoints.map((point) => ({
                  id: point.id, lat: point.latitude, lon: point.longitude,
                }));
                const sources = new Set(points.slice(0, -1).map((_, index) => routeSegmentSourceKey(points, index)));
                if (!sources.has(segment.sourceKey)) return journey;
                return {
                  ...journey,
                  routeSegments: [
                    ...(journey.routeSegments ?? []).filter((entry) => entry.sourceKey !== segment.sourceKey),
                    segment,
                  ],
                  // A member decision ends automatic snapping for this segment.
                  ...(journey.autoRouteSegments ? {
                    autoRouteSegments: journey.autoRouteSegments.filter((entry) => entry.sourceKey !== segment.sourceKey),
                  } : {}),
                };
              }));
            }}
            visibleRoutePointIds={visibleRoutePointIds}
            routeArrivalBloom={firstArrivalBloom}
            activeJourneyRouteId={draftRoute?.id ?? (initialHomeCameraAnchor ? null : activeJourneyId)}
            selectedJourneyRoutePoint={draftRoute ? null : selectedJourneyRoutePoint}
            narrativeJourneyRoutePoint={draftRoute ? null : narrativeJourneyRoutePoint}
            mediaCoverHint={{
              opaqueMediaCover: storyGlobeCover.opaqueMediaCover || playbackGlobeCover.opaqueMediaCover,
              coverTransitionActive: storyGlobeCover.coverTransitionActive || playbackGlobeCover.coverTransitionActive,
            }}
            temporalReveal={routePointContextTemporalReveal}
            homeBasePresence={listHomeBasePeriods ? {
              resolved: ordinaryAtlasHomePresence,
              periods: homeBasePeriods,
              effectiveDate: homeEffectiveDate,
            } : undefined}
            activeHomeBaseContextPeriodId={homeBaseContext?.periodId ?? null}
            onHomeBaseActivate={homeBaseContextActivationAvailable({
              hasHomeReader: Boolean(listHomeBasePeriods),
              view,
              storyActive: storyJourneyId !== null,
              playbackActive,
              playbackMenuActive: playbackModeMenuJourneyId !== null,
              globePickActive,
            }) ? (periodId) => {
              clearRoutePointContext();
              closeAtlasEveryday(false);
              setHomeBaseContextPeriodId((current) => current === periodId ? null : periodId);
            } : undefined}
            onSemanticZoomChange={setAtlasSemanticZoom}
            onManualCameraInteraction={claimManualAtlasCamera}
            showControls={showsGlobeDetailControls(isMobileV2, globeFocusMode)}
            earthExperiencePolicy={earthExperiencePolicy}
            globeFocusMode={globeFocusMode}
            onJourneyRouteActivate={(id) => {
              if (playbackActive) return;
              if (id === "draft-route-preview") return;
              if (isMobileV2) selectMobileJourney(id);
              else selectJourney(id);
            }}
            onJourneyRoutePointActivate={globePickActive ? undefined : (journeyId, routePointId) => {
              // During Playback, a map marker cannot open Atlas context behind
              // the chapter surface. Chapter navigation remains the owner.
              if (playbackActive) return;
              if (journeyId === "draft-route-preview") return;
              // #291 review: Route Point context is subordinate to the Atlas'
              // single semantic Journey owner. Visible points on sibling routes
              // stay ineligible until that Journey is selected through the
              // existing owner path; revealing context must never create a
              // second semantic owner or advance camera/focus ownership.
              if (journeyId !== activeJourneyId) {
                clearRoutePointContext();
                return;
              }
              revealRoutePointContext(journeyId, routePointId);
            }}
            onGlobeBlankActivate={() => {
              if (routePointContextSelectionRef.current.context) closeRoutePointContext(false);
            }}
            onGlobePointPick={globePickActive ? completeGlobePick : undefined}
            onPickRequest={() => {
              setInitialImport(null);
              setEditingJourneyId(null);
              setComposerOpen(true);
            }}
            reduceMotion={reduceMotion}
            cinematicActive={playbackActive}
          />
        )}
      </div>

      {isMobileV2 ? (
        <header className="mobile-v2__header">
          <div className="mobile-v2__brand"><StartripsWordmarkSignatureButton size={27} state={brandState} /></div>
          <nav aria-label="移动端旅程操作">
            {canManageAtlas ? <MobileAccountActionSlot /> : null}
            {canCreateJourney ? <button type="button" onClick={openCreateComposer} aria-label="记录新旅程"><IconPlus size={18} stroke={1.4} aria-hidden="true" /></button> : null}
            {compactHeader.trigger === "more" ? (
              <button
                ref={mobileMoreTriggerRef}
                type="button"
                className="mobile-v2__more-trigger"
                data-atlas-more-trigger="true"
                // The collapsed Story is portaled above the whole Atlas, so a
                // sheet opened under it would be hidden behind it. The Atlas
                // multi-share entry was disabled for the same reason (#356).
                disabled={storyJourneyId !== null}
                aria-label={importStatus.busy ? "更多操作（行程导入处理中）" : "更多操作"}
                aria-haspopup="dialog"
                aria-expanded={mobileMoreOpen}
                aria-controls={mobileMoreOpen ? "mobile-v2-more-sheet" : undefined}
                onClick={(event) => {
                  // The sheet hands focus back to whatever held it when it
                  // opened. Safari does not focus a tapped button, so make
                  // that this trigger on every platform.
                  event.currentTarget.focus({ preventScroll: true });
                  setMobileMoreOpen(true);
                }}
              >
                <IconDots size={18} stroke={1.4} aria-hidden="true" />
                {importStatus.busy ? <span className="mobile-v2__more-status" aria-hidden="true" /> : null}
              </button>
            ) : compactHeader.trigger === "journeys" ? (
              <button type="button" onClick={() => setMobilePickerOpen(true)} aria-label="打开全部旅程"><IconTimeline size={18} stroke={1.4} aria-hidden="true" /></button>
            ) : null}
          </nav>
        </header>
      ) : (
        <header className={`living-atlas__header${desktopMoreOpen && !desktopHeaderInert ? " has-more-menu" : ""}`} inert={desktopHeaderInert || undefined}>
          <div className="living-atlas__brand"><StartripsWordmarkSignatureButton size={34} state={brandState} /><div><h1><ShinyText>把走过的路留在地球上</ShinyText></h1></div></div>
          <nav aria-label="图谱视图">
            {commandBarVisible ? (
              <button
                type="button"
                className="living-atlas__command-trigger"
                data-command-bar-trigger="true"
                aria-haspopup="dialog"
                aria-expanded={commandBarOpen}
                aria-label="一句话操作"
                aria-keyshortcuts="Meta+K Control+K"
                onClick={() => setCommandBarOpen((open) => !open)}
              >
                <IconCommand size={16} stroke={1.35} aria-hidden="true" />
                一句话
                <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd>
              </button>
            ) : null}
            <button type="button" className={view === "planet" ? "is-active" : ""} aria-current={view === "planet" ? "page" : undefined} onClick={() => setView("planet")}><IconWorld size={16} stroke={1.35} aria-hidden="true" />地球</button>
            <button type="button" className={view === "timeline" ? "is-active" : ""} aria-current={view === "timeline" ? "page" : undefined} onClick={() => setView("timeline")}><IconTimeline size={16} stroke={1.35} aria-hidden="true" />时间线</button>
            {canCreateJourney ? <button type="button" className="living-atlas__create" onClick={openCreateComposer}><IconPlus size={17} stroke={1.4} aria-hidden="true" />记录旅程</button> : null}
            {shareClient && journeys.length > 0 ? (
              <button type="button" className="living-atlas__share" data-atlas-share-trigger="true" onClick={() => openShareSurface(null)}><IconShare size={16} stroke={1.35} aria-hidden="true" />分享多段旅程</button>
            ) : null}
            {/* Secondary Atlas actions share one 更多 disclosure. Its trigger is
                also the focus return point for 只看地球 and Atlas Everyday. */}
            <button
              ref={globeFocusTriggerRef}
              type="button"
              className="living-atlas__more-trigger"
              data-atlas-desktop-more-trigger="true"
              aria-label={importStatus.busy
                ? "更多操作（行程导入处理中）"
                : importStatus.ready ? "更多操作（行程导入结果待查看）" : "更多操作"}
              aria-expanded={desktopMoreOpen}
              aria-controls={desktopMoreOpen ? "living-atlas-more-menu" : undefined}
              onClick={() => setDesktopMoreOpen((open) => !open)}
            >
              <IconDots size={16} stroke={1.35} aria-hidden="true" />
              更多
              {importStatus.busy || importStatus.ready ? <span className="living-atlas__more-status" aria-hidden="true" /> : null}
            </button>
          </nav>
          {desktopMoreOpen && !desktopHeaderInert ? (
            <div
              ref={desktopMoreMenuRef}
              id="living-atlas-more-menu"
              className="living-atlas__more-menu motion-fade-through"
              role="group"
              aria-label="更多操作"
              data-columns={desktopMoreMenuColumns(desktopMoreActions.length)}
              style={desktopMoreAnchor ? { top: desktopMoreAnchor.top, right: desktopMoreAnchor.right } : { visibility: "hidden" }}
            >
              {desktopMoreActions.map((action) => {
                switch (action) {
                  case "import":
                    return (
                      <button
                        key={action}
                        type="button"
                        className="living-atlas__import"
                        data-atlas-more-action={action}
                        onClick={() => {
                          closeDesktopMore();
                          openImport();
                        }}
                      >
                        <IconUpload size={16} stroke={1.35} aria-hidden="true" />
                        <span>{importStatus.busy ? "导入处理中" : importStatus.ready ? "查看导入结果" : "导入已有行程"}</span>
                      </button>
                    );
                  case "everyday":
                    return (
                      <button
                        key={action}
                        type="button"
                        data-atlas-more-action={action}
                        data-atlas-everyday-trigger
                        aria-pressed={atlasEverydaySurfaceVisible}
                        onClick={() => {
                          const opener = globeFocusTriggerRef.current ?? undefined;
                          closeDesktopMore();
                          if (atlasEverydaySurfaceVisible) closeAtlasEveryday(true);
                          else openAtlasEveryday("list", opener, { replaceRoutePoint: true });
                        }}
                      >
                        <IconPhoto size={16} stroke={1.35} aria-hidden="true" />
                        <span>日常</span>
                      </button>
                    );
                  case "globe-focus":
                    return (
                      <button
                        key={action}
                        type="button"
                        className="living-atlas__globe-focus"
                        data-atlas-more-action={action}
                        aria-pressed={globeFocusMode}
                        onClick={() => {
                          // Return focus to 更多 before the menu unmounts, so
                          // the focused control is not removed in the same
                          // commit that makes the header inert.
                          closeDesktopMore();
                          setView("planet");
                          setGlobeFocusMode(true);
                        }}
                      >
                        <IconWorld size={16} stroke={1.35} aria-hidden="true" />
                        <span>只看地球</span>
                      </button>
                    );
                }
              })}
            </div>
          ) : null}
        </header>
      )}

      {!isMobileV2 && view === "planet" && journeys.length > 0 ? (
        <nav
          ref={journeyRailRef}
          className="living-atlas__journey-rail motion-staged"
          aria-label={`全部旅程，共 ${journeys.length} 段`}
          inert={railIsolation.inert}
          data-rail-isolation={railIsolation.isolatedBy.join(" ") || undefined}
        >
          <div className="living-atlas__journey-rail-heading">
            <span>旅程</span>
            <small><CountUp value={journeys.length} initialValue={journeys.length} format={(value) => String(value).padStart(2, "0")} /></small>
          </div>
          <ol>
            {journeyRail.map((journey) => (
              <li key={journey.id}>
                <button
                  type="button"
                  className={journey.id === activeJourneyId ? "is-active" : ""}
                  aria-current={journey.id === activeJourneyId ? "true" : undefined}
                  style={{
                    "--journey-color": journey.lightColor,
                    "--journey-gradient": getLightEffectGradient(journey.lightEffect, journey.lightColor),
                  } as React.CSSProperties}
                  onClick={(event) => selectJourney(journey.id, event.currentTarget)}
                >
                  <span aria-hidden="true" />
                  <small>{journey.startedOn}</small>
                  <strong title={journey.title}>{journey.title}</strong>
                  <IconArrowRight className="living-atlas__journey-arrow" size={16} stroke={1.35} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      {!isMobileV2 && view === "timeline" ? (
        <JourneyTimeline
          journeys={journeys}
          activeJourneyId={activeJourneyId}
          onOpenStory={(id: string) => {
            claimPlaybackReturnIntent();
            timeCursor.selectJourney(id);
            setStoryRoutePointId(null);
            setStoryInitialAssetId(null);
            setStoryPresentsJourneyCoverOpening(true);
            setStoryInitialSnapState("in-context");
            setStoryFocusVisibleControlOnOpen(false);
            setStoryJourneyId(id);
          }}
          onCreate={canCreateJourney ? openCreateComposer : undefined}
        />
      ) : null}

      {/* #232: the quiet Home Base suggestion. Desktop places it beside the
          Atlas timeline; compact mobile has no timeline view, so the same
          non-modal answer sits above native planet chrome instead. No overlay,
          no `role="dialog"`, no focus trap and no `inert`: the Atlas remains
          usable and the member can simply never answer. Story/Playback
          suppression still belongs to `resolveHomeBaseSuggestion`. */}
      {homeBaseSuggestion?.visible && !homeBaseContext && ((!isMobileV2 && view === "timeline") || (isMobileV2 && view === "planet")) ? (
        <aside
          className="living-atlas__home-base-suggestion motion-fade-through"
          data-home-base-suggestion={homeBaseSuggestion.variant}
          data-home-base-surface={isMobileV2 ? "mobile-atlas" : "timeline"}
          data-home-base-place-label={homeBaseSuggestion.placeLabel ?? ""}
          aria-live="polite"
        >
          <p className="living-atlas__home-base-suggestion-kicker">常住地</p>
          <h2>{homeBaseSuggestion.headline}</h2>
          <p className="living-atlas__home-base-suggestion-evidence">{homeBaseSuggestion.evidenceCopy}</p>
          <p className="living-atlas__home-base-suggestion-question">{homeBaseSuggestion.question}</p>
          <div className="living-atlas__home-base-suggestion-actions">
            {homeBaseSuggestion.primaryAction ? (
              <button
                type="button"
                data-home-base-suggestion-action={homeBaseSuggestion.primaryAction.kind}
                disabled={homeBaseSuggestionPending}
                onClick={() => void confirmHomeBaseSuggestion()}
              >{homeBaseSuggestion.primaryAction.label}</button>
            ) : null}
            {homeBaseSuggestion.secondaryAction ? (
              <button
                type="button"
                className="is-quiet"
                data-home-base-suggestion-action={homeBaseSuggestion.secondaryAction.kind}
                disabled={homeBaseSuggestionPending}
                onClick={() => void dismissHomeBaseSuggestion("soft")}
              >{homeBaseSuggestion.secondaryAction.label}</button>
            ) : null}
            {homeBaseSuggestion.rejectAction ? (
              <button
                type="button"
                className="is-quiet"
                data-home-base-suggestion-action={homeBaseSuggestion.rejectAction.kind}
                disabled={homeBaseSuggestionPending}
                onClick={() => void dismissHomeBaseSuggestion("rejected")}
              >{homeBaseSuggestion.rejectAction.label}</button>
            ) : null}
          </div>
        </aside>
      ) : null}

      {view === "planet" && journeys.length === 0 ? (
        <StartripsRecoverySurface
          kind="empty"
          className="living-atlas__empty"
          headingLevel={2}
          onPrimaryAction={canCreateJourney ? openCreateComposer : undefined}
          yielded={compactContextSurfaceOpen}
        />
      ) : null}

      {!isMobileV2 && view === "planet" && activeJourney ? (
        <aside
          className={`living-atlas__active${journeyVisualMedia(activeJourney).length > 0 ? " has-media" : ""}${arrivalJourneyId === activeJourney.id && !arrivalIsSwitch ? " is-arriving" : ""}${playbackModeMenuJourneyId === activeJourney.id ? " has-playback-menu" : ""}`}
          hidden={desktopRightSurface !== "journey"}
          aria-hidden={desktopRightSurface !== "journey" || undefined}
          inert={desktopRightSurface !== "journey" || globeFocusMode || globePickActive || playbackActive || undefined}
          data-right-surface={desktopRightSurface ?? undefined}
          data-switch={arrivalJourneyId === activeJourney.id && arrivalIsSwitch ? switchDirection : undefined}
          style={{
            "--journey-color": activeJourney.lightColor,
            "--journey-gradient": getLightEffectGradient(activeJourney.lightEffect, activeJourney.lightColor),
          } as React.CSSProperties}
          aria-live="polite"
        >
          {/* The narrative/media region is one story-opening surface, while
              the explicit Story / Playback actions own a separate hit zone. */}
          <div className="living-atlas__active-main">
            <button
              type="button"
              className="living-atlas__active-hit-area"
              aria-label={`打开旅程：${activeJourney.title}`}
              aria-describedby="atlas-journey-summary"
              onClick={() => openJourneyStory(activeJourney.id, null, true)}
            />
            <div className="living-atlas__active-content" aria-hidden="true">
              <p>
                <AtlasNeedle className="living-atlas__active-marker" />
                {activeJourney.startedOn}{activeJourney.endedOn ? ` — ${activeJourney.endedOn}` : ""}
              </p>
              <h2
                key={activeJourney.id}
                className={activeJourney.title.length > 18 ? "is-long" : undefined}
                title={activeJourney.title}
              >{activeJourney.title}</h2>
              <JourneyRouteCaption journey={activeJourney} />
              <JourneyCardMedia
                key={`media-${activeJourney.id}`}
                journey={activeJourney}
                reduceMotion={reduceMotion}
                readMedia={readMedia}
              />
              {!journeyCover(activeJourney) && activeJourney.routePoints.length > 0 && !globeFocusMode ? (
                <JourneyTrace key={`trace-${activeJourney.id}`} journey={activeJourney} className="living-atlas__route-portrait" />
              ) : null}
              <div id="atlas-journey-summary" className="living-atlas__active-meta">
                <span>{activeJourney.routePoints.length} 个路线点</span>
                <span>{activeJourney.routePoints.filter(point => point.isStop).length} 次停靠</span>
                <span>{journeyVisualMedia(activeJourney).length} 段影像</span>
              </div>
              {activeJourney.note && <p className="living-atlas__active-note">{activeJourney.note}</p>}
            </div>
          </div>
          <div className="living-atlas__active-actions">
            <button type="button" onClick={() => openJourneyStory(activeJourney.id, null, true)}>
              <span>打开故事</span>
              <span className="living-atlas__active-action-icon" aria-hidden="true"><IconArrowRight size={17} stroke={1.35} /></span>
            </button>
            <button
              type="button"
              className="living-atlas__active-play"
              disabled={playbackPreparingId === activeJourney.id}
              aria-expanded={playbackModeMenuJourneyId === activeJourney.id}
              aria-controls={`playback-mode-options-${activeJourney.id}`}
              onClick={() => {
                // Opening Playback controls is already a newer presentation
                // intent than Home context; release Home before the mode menu
                // is exposed so it cannot cover/intercept that control.
                clearHomeBaseContext();
                if (playbackPendingMode?.journeyId === activeJourney.id) {
                  startPlayback(
                    activeJourney.id,
                    playbackPendingMode.mode,
                    playbackPendingMode.fallbackMessage,
                  );
                  return;
                }
                setPlaybackModeMenuJourneyId((current) => current === activeJourney.id ? null : activeJourney.id);
              }}
            >
              <IconPlayerPlay size={15} stroke={1.35} aria-hidden="true" />
              <span>{playbackPreparingId === activeJourney.id
                ? "正在准备配乐…"
                : playbackPendingMode?.journeyId === activeJourney.id
                  ? (playbackPendingMode.mode === "quick-recap" ? "继续快速回顾" : "继续完整播放")
                  : "播放旅程"}</span>
            </button>
            {playbackModeMenuJourneyId === activeJourney.id ? (
              <div
                id={`playback-mode-options-${activeJourney.id}`}
                className="living-atlas__playback-mode-menu"
                role="group"
                aria-label="选择播放方式"
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setPlaybackModeMenuJourneyId(null);
                    event.currentTarget.previousElementSibling instanceof HTMLButtonElement
                      && event.currentTarget.previousElementSibling.focus();
                  }
                }}
              >
                {playbackOverBudgetChoiceIsCurrent ? (
                  <>
                    <span role="status" data-quick-recap-fallback-message="over-budget">
                      当前回顾时长放不下所有必要的旅程点。
                    </span>
                    <button
                      ref={playbackOverBudgetActionRef}
                      type="button"
                      data-playback-mode-option="full"
                      data-quick-recap-fallback="over-budget"
                      aria-label="完整播放"
                      onClick={() => startPlayback(
                        activeJourney.id,
                        "full",
                      )}
                    >
                      <strong>完整播放</strong><span>保留全部媒体与章节</span>
                    </button>
                  </>
                ) : (
                  <>
                    {quickRecapAvailable ? <button
                      type="button"
                      data-playback-mode-option="quick-recap"
                      onClick={() => startPlayback(activeJourney.id, "quick-recap")}
                    >
                      <strong>快速回顾</strong><span>约 45 秒 · 照片优先</span>
                    </button> : null}
                    <button
                      type="button"
                      data-playback-mode-option="full"
                      onClick={() => startPlayback(activeJourney.id, "full")}
                    >
                      <strong>完整播放</strong><span>保留全部媒体与章节</span>
                    </button>
                  </>
                )}
              </div>
            ) : null}
          </div>
        </aside>
      ) : null}

      {isMobileV2 && view === "planet" && mobileJourney ? (
        <section
          className="mobile-v2__chrome"
          aria-label="当前旅程与时间轴"
          style={{
            "--journey-color": mobileJourney.lightColor,
            "--journey-gradient": getLightEffectGradient(mobileJourney.lightEffect, mobileJourney.lightColor),
          } as React.CSSProperties}
        >
          {showHorizon && mobileCover && mobileCover.journeyId === mobileJourney.id && (
            <MobileHorizon
              key={mobileCover.id}
              journey={mobileJourney}
              asset={mobileCover}
              read={mobileRead}
              sheet={mobileSheetActive}
              story={storyJourneyId !== null}
              onOpen={() => openJourneyStory(mobileJourney.id, null, true)}
              onStep={stepMobileJourney}
            />
          )}
          {timeCursor.scrub !== null ? (
            <div className="mobile-v2__scrub-bubble" aria-live="polite">
              <strong>{formatCursorDate(timeCursor.cursor, timeCursor.timeDomain)}</strong>
              <span>{mobilePoint?.label || mobileJourney.title}</span>
            </div>
          ) : null}
          <button
            type="button"
            className="mobile-v2__journey-chip"
            hidden={routePointContextVisible}
            inert={routePointContextVisible || undefined}
            aria-hidden={routePointContextVisible || undefined}
            aria-label={`查看当前旅程详情：${mobileJourney.title}。左右滑动切换旅程`}
            data-playback-journey={mobileJourney.id}
            {...chipSwipe.handlers}
          >
            {showMobileTrace ? (
              <JourneyTrace key={mobileJourney.id} journey={mobileJourney} className="mobile-v2__route-trace" />
            ) : (
              <AtlasNeedle className="mobile-v2__journey-light" />
            )}
            <span ref={chipSwipe.copyRef} className="mobile-v2__journey-copy">
              <small>{mobileJourney.startedOn}{mobileJourney.endedOn ? ` — ${mobileJourney.endedOn}` : ""}</small>
              <strong key={mobileJourney.id}>{mobileJourney.title}</strong>
              <span>{mobilePoint?.label || `${mobileJourney.routePoints.length} 个路线点`}</span>
            </span>
            <IconArrowRight size={17} stroke={1.35} aria-hidden="true" />
          </button>
          <div className="mobile-v2__timeline" data-scrubbing={timeCursor.scrub !== null ? "true" : "false"}>
            <GlobeTimeScrubber {...timeCursor} />
          </div>
        </section>
      ) : null}

      {mobileSheetActive && mobileSheetJourney ? (
        <div
          className="mobile-v2__sheet-layer"
          hidden={routePointContextVisible}
          inert={mobileSheetChildActive || undefined}
          aria-hidden={mobileSheetChildActive || undefined}
        >
          <button className="mobile-v2__sheet-backdrop" type="button" tabIndex={-1} aria-label="关闭旅程详情" onClick={closeMobileJourneySheet} />
          <section
            ref={mobileSheetDialogRef}
            tabIndex={-1}
            className="mobile-v2__sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-v2-sheet-title"
            {...mobileSheetDetents.sheetProps}
            style={{
              "--journey-color": mobileSheetJourney.lightColor,
              "--journey-gradient": getLightEffectGradient(mobileSheetJourney.lightEffect, mobileSheetJourney.lightColor),
            } as React.CSSProperties}
          >
            <MobileSheetGrabber
              detent={mobileSheetDetents.detent}
              onHandleClick={mobileSheetDetents.onHandleClick}
              toggle={mobileSheetDetents.toggle}
            />
            <div className="mobile-v2__sheet-heading">
              <p>{mobileSheetJourney.startedOn}{mobileSheetJourney.endedOn ? ` — ${mobileSheetJourney.endedOn}` : ""}</p>
              <h2 id="mobile-v2-sheet-title">{mobileSheetJourney.title}</h2>
              <span>{mobileSheetJourney.routePoints[0]?.label ?? "未命名起点"}{mobileSheetJourney.routePoints.length > 1 ? ` → ${mobileSheetJourney.routePoints.at(-1)?.label ?? "未命名终点"}` : ""}</span>
            </div>
            <div className="mobile-v2__sheet-cover">
              <JourneyCardMedia
                journey={mobileSheetJourney}
                provided={mobileRead}
                reduceMotion={reduceMotion}
                readMedia={readMedia}
              />
              <div className="mobile-v2__sheet-playback" role="group" aria-label="选择播放方式">
                {sheetPlaybackPending || sheetPlaybackOverBudget ? (
                  <>
                    <span role="status">{sheetPlaybackOverBudget
                      ? "当前回顾时长放不下所有必要的旅程点。"
                      : playbackPreparingId === mobileSheetJourney.id ? "正在准备配乐…"
                        : playbackPreparationErrorId === mobileSheetJourney.id ? "配乐暂时无法准备，请重试。"
                          : sheetPlaybackPending?.fallbackMessage ?? "配乐已准备好。"}</span>
                    <button type="button" onClick={() => cancelStoryPlaybackPreparation(mobileSheetJourney.id)}>
                      {sheetPlaybackOverBudget ? "取消" : "取消准备"}
                    </button>
                    <button
                      ref={sheetPlaybackOverBudget ? playbackOverBudgetActionRef : undefined}
                      type="button"
                      data-playback-mode-option={sheetPlaybackPending?.mode ?? "full"}
                      disabled={playbackPreparingId === mobileSheetJourney.id}
                      onClick={() => startPlayback(mobileSheetJourney.id, sheetPlaybackPending?.mode ?? "full",
                        sheetPlaybackPending?.fallbackMessage)}
                    >
                      {sheetPlaybackOverBudget ? "" : playbackPreparationErrorId === mobileSheetJourney.id
                        ? "重试" : "继续"}{sheetPlaybackPending?.mode === "quick-recap" ? "快速回顾" : "完整播放"}
                    </button>
                  </>
                ) : (
                  <>
                    {quickRecapAvailable ? (
                      <button type="button" data-playback-mode-option="quick-recap"
                        onClick={() => startPlayback(mobileSheetJourney.id, "quick-recap")}>
                        <IconPlayerPlay size={15} stroke={1.6} aria-hidden="true" />快速回顾
                      </button>
                    ) : null}
                    <button type="button" data-playback-mode-option="full"
                      onClick={() => startPlayback(mobileSheetJourney.id, "full")}>
                      <IconPlayerPlay size={15} fill="currentColor" stroke={1.6} aria-hidden="true" />完整播放
                    </button>
                  </>
                )}
              </div>
            </div>
            <dl className="mobile-v2__stats">
              <div><dt>路线点</dt><dd>{mobileSheetJourney.routePoints.length}</dd></div>
              <div><dt>媒体</dt><dd>{journeyVisualMedia(mobileSheetJourney).length}</dd></div>
              <div><dt>停靠</dt><dd>{mobileSheetJourney.routePoints.filter((point) => point.isStop).length}</dd></div>
            </dl>
            <p className={`mobile-v2__sheet-note${mobileSheetJourney.note ? "" : " is-empty"}`}>
              {mobileSheetJourney.note || "路线已经留在地球上，故事等待被打开。"}
            </p>
            <div className="mobile-v2__sheet-actions">
              <button
                type="button"
                className="is-primary"
                onClick={() => {
                  cancelStoryPlaybackPreparation(mobileSheetJourney.id);
                  openJourneyStory(mobileSheetJourney.id, null, true);
                }}
              >打开故事 <IconArrowRight size={17} stroke={1.35} aria-hidden="true" /></button>
              {canEditJourney ? (
                <button
                  type="button"
                  onClick={() => {
                    setMobileSheetJourneyId(null);
                    editJourney(mobileSheetJourney.id);
                  }}
                ><IconRoute size={16} stroke={1.35} aria-hidden="true" />管理旅程</button>
              ) : null}
              {shareClient ? (
                <button
                  type="button"
                  data-share-journey-trigger="true"
                  onClick={() => openShareSurface(mobileSheetJourney.id)}
                ><IconShare size={16} stroke={1.35} aria-hidden="true" />分享旅程</button>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}

      {isMobileV2 && mobilePickerOpen ? (
        <section ref={mobilePickerDialogRef} tabIndex={-1} className="mobile-v2__picker" role="dialog" aria-modal="true" aria-labelledby="mobile-v2-picker-title">
          <header>
            <h2 id="mobile-v2-picker-title">全部旅程</h2>
            <button type="button" onClick={() => setMobilePickerOpen(false)} aria-label="关闭全部旅程"><IconX size={19} stroke={1.4} aria-hidden="true" /></button>
          </header>
          <ol>
            {journeyRail.map((journey) => (
              <li key={journey.id}>
                <button
                  type="button"
                  className={journey.id === mobileJourney?.id ? "is-active" : ""}
                  aria-current={journey.id === mobileJourney?.id ? "true" : undefined}
                  style={{
                    "--journey-color": journey.lightColor,
                    "--journey-gradient": getLightEffectGradient(journey.lightEffect, journey.lightColor),
                  } as React.CSSProperties}
                  onClick={() => selectMobileJourney(journey.id)}
                >
                  <span className="mobile-v2__picker-thumb" aria-hidden="true"><IconRoute size={22} stroke={1.05} /></span>
                  <span className="mobile-v2__picker-copy">
                    <small>{journey.startedOn}{journey.endedOn ? ` — ${journey.endedOn}` : ""}</small>
                    <strong>{journey.title}</strong>
                    <span>{journey.routePoints[0]?.label ?? "未命名地点"}{journey.routePoints.length > 1 ? ` → ${journey.routePoints.at(-1)?.label ?? "终点"}` : ""}</span>
                  </span>
                  <IconArrowRight size={17} stroke={1.25} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
          {canCreateJourney ? (
            <button className="mobile-v2__picker-create" type="button" onClick={() => {
              setMobilePickerOpen(false);
              openCreateComposer();
            }}><IconPlus size={17} stroke={1.4} aria-hidden="true" />记录新旅程</button>
          ) : null}
        </section>
      ) : null}

      {/* Every row closes the sheet and opens its surface in one handler, the
          way 管理旅程 and the picker's create action chain today. The sheet's
          focus trap returns focus to the 更多 trigger during that commit,
          before the next surface records where to return focus, so closing that
          surface lands on 更多 again. */}
      {isMobileV2 && mobileMoreOpen ? (
        <div className="mobile-v2__more-layer">
          <button className="mobile-v2__more-backdrop" type="button" tabIndex={-1} aria-label="关闭更多操作" onClick={() => setMobileMoreOpen(false)} />
          <section
            ref={mobileMoreDialogRef}
            id="mobile-v2-more-sheet"
            tabIndex={-1}
            className="mobile-v2__more-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-v2-more-title"
          >
            <button
              className="mobile-v2__more-handle"
              type="button"
              aria-label="向下滑动或点击关闭更多操作"
              onClick={() => setMobileMoreOpen(false)}
              onPointerDown={(event) => {
                mobileMoreStartY.current = event.clientY;
              }}
              onPointerUp={(event) => {
                const start = mobileMoreStartY.current;
                mobileMoreStartY.current = null;
                if (start !== null && event.clientY - start > 64) setMobileMoreOpen(false);
              }}
              onPointerCancel={() => {
                mobileMoreStartY.current = null;
              }}
            ><span aria-hidden="true" /></button>
            <header className="mobile-v2__more-heading">
              <h2 id="mobile-v2-more-title">更多操作</h2>
            </header>
            <div className="mobile-v2__more-actions">
              {compactHeader.actions.map((action) => {
                switch (action) {
                  case "journeys":
                    return (
                      <button
                        key={action}
                        type="button"
                        data-atlas-more-action={action}
                        onClick={() => {
                          setMobileMoreOpen(false);
                          setMobilePickerOpen(true);
                        }}
                      >
                        <IconTimeline size={20} stroke={1.35} aria-hidden="true" />
                        <span>全部旅程</span>
                      </button>
                    );
                  case "everyday":
                    return (
                      <button
                        key={action}
                        type="button"
                        data-atlas-more-action={action}
                        data-atlas-everyday-trigger
                        aria-expanded={atlasEverydayMode !== null}
                        aria-controls={atlasEverydayMode ? "atlas-everyday-fragments-list" : undefined}
                        onClick={() => {
                          setMobileMoreOpen(false);
                          if (atlasEverydayMode !== null) closeAtlasEveryday(true);
                          else openAtlasEveryday("list", mobileMoreTriggerRef.current ?? undefined);
                        }}
                      >
                        <IconPhoto size={20} stroke={1.35} aria-hidden="true" />
                        <span>日常</span>
                      </button>
                    );
                  case "import":
                    return (
                      <button
                        key={action}
                        type="button"
                        data-atlas-more-action={action}
                        onClick={() => {
                          setMobileMoreOpen(false);
                          openImport();
                        }}
                      >
                        <IconUpload size={20} stroke={1.35} aria-hidden="true" />
                        <span>{importStatus.busy ? "查看正在处理的行程导入" : "导入已有行程"}</span>
                        {importStatus.busy ? <small>处理中，可随时回来继续</small> : null}
                      </button>
                    );
                  case "share":
                    return (
                      <button
                        key={action}
                        type="button"
                        data-atlas-more-action={action}
                        data-atlas-share-trigger="true"
                        disabled={storyJourneyId !== null}
                        onClick={() => {
                          setMobileMoreOpen(false);
                          openShareSurface(null);
                        }}
                      >
                        <IconShare size={20} stroke={1.35} aria-hidden="true" />
                        <span>分享多段旅程</span>
                      </button>
                    );
                }
              })}
            </div>
          </section>
        </div>
      ) : null}

      {atlasEverydaySurfaceVisible && everydayFragments && (isMobileV2 || desktopRightSurface === "everyday") ? (
        <aside
          className="living-atlas__everyday-context motion-fade-through"
          data-atlas-everyday-context
          aria-label="日常"
        >
          <header>
            <h2>日常片段</h2>
            <button type="button" onClick={() => closeAtlasEveryday(true)} aria-label="关闭日常">
              <IconX size={16} stroke={1.35} aria-hidden="true" />
            </button>
          </header>
          <EverydayFragments
            client={everydayFragments}
            canCreate={canCreateJourney}
            canEdit={canEditJourney}
            mode={atlasEverydayMode}
            onModeChange={(mode) => mode === null ? closeAtlasEveryday(true) : setAtlasEverydayMode(mode)}
            listId="atlas-everyday-fragments-list"
          />
        </aside>
      ) : null}

      {notice ? (
        <div className="living-atlas__notice" role="status" inert={globeFocusMode || globePickActive || playbackActive || undefined}>
          <span>{notice.message}</span>
          {undoJourney ? <button className="living-atlas__notice-undo" type="button" onClick={() => void undoRemovedJourney()}>撤销删除</button> : null}
          <button type="button" onClick={() => { clearNotice(); setUndoJourney(null); }} aria-label="关闭提示"><IconX size={17} stroke={1.4} aria-hidden="true" /></button>
        </div>
      ) : null}

      {homeBaseContextSurfaceVisible && homeBaseContext && (isMobileV2 || desktopRightSurface === "home-base") ? (
        <aside
          id="home-base-context"
          className="living-atlas__home-base-context motion-fade-through"
          data-home-base-context
          data-home-base-period-id={homeBaseContext.periodId}
          data-home-base-presence={homeBaseContext.presence}
          aria-live="polite"
        >
          <header>
            <h2>{homeBaseContext.heading}</h2>
            <button type="button" onClick={clearHomeBaseContext} aria-label="关闭常住地信息">
              <IconX size={16} stroke={1.35} aria-hidden="true" />
            </button>
          </header>
          <div className="living-atlas__home-base-context-facts">
            <span>{homeBaseContext.periodLabel}</span>
            <span>{homeBaseContext.statusLabel}</span>
          </div>
          {everydayFragments ? (
            <EverydayFragments
              key={homeBaseContext.periodId}
              client={everydayFragments}
              canCreate={canCreateJourney}
              canEdit={canEditJourney}
            />
          ) : null}
        </aside>
      ) : null}

      {routePointContextVisible && routePointContextSelection.context && routePointContextSelection.intent ? (() => {
        const context = routePointContextSelection.context;
        const intent = routePointContextSelection.intent;
        const contextJourney = journeys.find((candidate) => candidate.id === context.journeyId) ?? null;
        if (!contextJourney || context.journeyId !== activeJourneyId) return null;
        const staySummary = selectedStaySummary?.journeyId === context.journeyId ? selectedStaySummary : null;
        const stayDetailOpen = staySummary?.id === activeStayDetailId;
        const visibleStayRoutePoints = staySummary
          ? staySummary.routePointIds.flatMap((routePointId) => {
              const routePointIndex = contextJourney.routePoints.findIndex((point) => point.id === routePointId);
              if (routePointIndex < 0 || !routePointContextTemporallyVisible(
                context.journeyId,
                routePointIndex,
                routePointContextTemporalReveal,
              )) return [];
              return [{ point: contextJourney.routePoints[routePointIndex], routePointIndex }];
            })
          : [];
        const visibleStayRoutePointIds = new Set(visibleStayRoutePoints.map(({ point }) => point.id));
        const visibleStayMediaCount = staySummary
          ? contextJourney.media.filter((asset) => (
              asset.routePointId !== null && visibleStayRoutePointIds.has(asset.routePointId)
            )).length
          : 0;
        if (!routePointContextTemporallyVisible(
          context.journeyId,
          context.routePointIndex,
          routePointContextTemporalReveal,
        )) return null;
        const visibleSameCoordinateRoutePoints = temporallyVisibleRoutePointContextRefs(
          context.journeyId,
          context.sameCoordinateRoutePoints,
          routePointContextTemporalReveal,
        );
        const visiblePreviousRoutePoint = context.previousRoutePoint === null
          ? null
          : routePointContextTemporallyVisible(
              context.journeyId,
              context.previousRoutePoint.routePointIndex,
              routePointContextTemporalReveal,
            )
            ? context.previousRoutePoint
            : undefined;
        const visibleNextRoutePoint = context.nextRoutePoint === null
          ? null
          : routePointContextTemporallyVisible(
              context.journeyId,
              context.nextRoutePoint.routePointIndex,
              routePointContextTemporalReveal,
            )
            ? context.nextRoutePoint
            : undefined;
        const previousReadingTarget = visiblePreviousRoutePoint
          ? resolveReadableCrossPointTarget(contextJourney, context, visiblePreviousRoutePoint.routePointId)
          : null;
        const nextReadingTarget = visibleNextRoutePoint
          ? resolveReadableCrossPointTarget(contextJourney, context, visibleNextRoutePoint.routePointId)
          : null;
        return (
          <aside
            className="living-atlas__route-point-context motion-fade-through"
            data-route-point-context
            data-route-point-id={context.routePointId}
            data-route-point-context-intent={intent.revision}
            data-location-precision={context.location.precision.kind}
            data-location-source={context.location.precision.source ?? undefined}
            data-location-accuracy-meters={context.location.precision.accuracyMeters ?? undefined}
            style={{ "--journey-color": contextJourney.lightColor } as React.CSSProperties}
            aria-live="polite"
          >
            <header>
              <p>{String(context.routePointIndex + 1).padStart(2, "0")}/{String(context.routePointCount).padStart(2, "0")}</p>
              <h2>{context.routePointLabel}</h2>
              <span>{context.journeyTitle}</span>
              <button
                type="button"
                className="living-atlas__route-point-context-close"
                data-route-point-context-close
                aria-label="收起地点详情"
                onClick={() => closeRoutePointContext()}
              >
                <IconX size={17} stroke={1.35} aria-hidden="true" />
              </button>
            </header>
            {staySummary && visibleStayRoutePoints.length > 1 ? (
              <section
                className="living-atlas__route-point-context-switcher is-stay-summary"
                data-stay-summary={staySummary.id}
                data-stay-detail-open={stayDetailOpen ? "true" : "false"}
                aria-label={`${staySummary.label} 停留摘要`}
              >
                <p>{staySummary.label} · {visibleStayRoutePoints.length} 个地点 · {visibleStayMediaCount} 项影像</p>
                {!stayDetailOpen ? (
                  <button
                    type="button"
                    data-stay-detail-open={staySummary.id}
                    onClick={() => setActiveStayDetailId(staySummary.id)}
                  >
                    查看这里的详情
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      data-stay-detail-close={staySummary.id}
                      onClick={() => setActiveStayDetailId(null)}
                    >
                      返回旅程概览
                    </button>
                    <div role="group" aria-label="这一停留的路线点" data-stay-detail={staySummary.id}>
                      {visibleStayRoutePoints.map(({ point, routePointIndex }) => (
                        <button
                          key={point.id}
                          type="button"
                          data-stay-route-point={point.id}
                          aria-pressed={point.id === context.routePointId}
                          onClick={() => revealRoutePointContext(context.journeyId, point.id)}
                        >
                          <span>{String(routePointIndex + 1).padStart(2, "0")}</span>
                          <strong>{point.label}</strong>
                          <small>{point.placeRole === "accommodation" ? "住宿" : point.isStop ? "停靠点" : "途径点"}</small>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </section>
            ) : null}
            {visibleSameCoordinateRoutePoints.length > 1 ? (
              <>
                <section
                  className="living-atlas__route-point-context-switcher"
                  data-route-point-context-switcher
                  aria-label="同一坐标的路线点记录"
                >
                  <p>同一坐标 · {visibleSameCoordinateRoutePoints.length} 条路线点记录</p>
                  <div role="group" aria-label="切换路线点记录">
                    {visibleSameCoordinateRoutePoints.map((record) => (
                      <button
                        key={record.routePointId}
                        type="button"
                        data-route-point-context-switch={record.routePointId}
                        aria-pressed={record.routePointId === context.routePointId}
                        onClick={() => revealRoutePointContext(context.journeyId, record.routePointId)}
                      >
                        <span>{String(record.routePointIndex + 1).padStart(2, "0")}</span>
                        <strong>{record.routePointLabel}</strong>
                        <small>{record.isStop ? "停靠点" : "途径点"}</small>
                      </button>
                    ))}
                  </div>
                </section>
                <div className="living-atlas__route-point-context-order" data-route-point-context-order>
                  {visiblePreviousRoutePoint !== undefined ? (
                    <span>{visiblePreviousRoutePoint
                      ? `上一段 · ${visiblePreviousRoutePoint.routePointLabel}`
                      : "路线起点"}</span>
                  ) : null}
                  {visibleNextRoutePoint !== undefined ? (
                    <span>{visibleNextRoutePoint
                      ? `下一段 · ${visibleNextRoutePoint.routePointLabel}`
                      : "路线终点"}</span>
                  ) : null}
                </div>
              </>
            ) : null}
            {previousReadingTarget || nextReadingTarget ? (
              <nav className="living-atlas__route-point-context-reading-links" aria-label="阅读相邻路线点记录">
                {previousReadingTarget ? (
                  <button
                    type="button"
                    data-cross-point-reading-open={previousReadingTarget.routePointId}
                    data-cross-point-reading-direction="previous"
                    onClick={() => openCrossPointReading(previousReadingTarget.routePointId)}
                  >
                    <span>读上一段</span>
                    <strong>{previousReadingTarget.routePointLabel}</strong>
                  </button>
                ) : null}
                {nextReadingTarget ? (
                  <button
                    type="button"
                    data-cross-point-reading-open={nextReadingTarget.routePointId}
                    data-cross-point-reading-direction="next"
                    onClick={() => openCrossPointReading(nextReadingTarget.routePointId)}
                  >
                    <span>读下一段</span>
                    <strong>{nextReadingTarget.routePointLabel}</strong>
                  </button>
                ) : null}
              </nav>
            ) : null}
            <div className="living-atlas__route-point-context-facts">
              <span>{context.resolvedDate ? context.resolvedDate.slice(0, 10) : "日期未记录"}</span>
              <span>{context.visualMediaCount > 0 ? `${context.visualMediaCount} 项影像` : "仅文字记录"}</span>
            </div>
            {context.notePresent && context.note ? <blockquote>{context.note}</blockquote> : null}
            <RoutePointContextRepresentative
              key={`${context.routePointId}:${context.representativeAssetId ?? "none"}`}
              journey={contextJourney}
              context={context}
              intent={intent}
              readMedia={readMedia}
            />
            {/* Coordinates and their provenance are reference detail, not the
                reading of the point: one closed disclosure keeps them a tap
                away while the card leads with what the point is. */}
            <details className="living-atlas__route-point-context-location">
              <summary>位置详情</summary>
              <div className="living-atlas__route-point-context-location-facts">
                <span>路线点定位 · {context.location.latitude.toFixed(4)}, {context.location.longitude.toFixed(4)}</span>
                {context.location.precision.kind === "recorded-media-coordinate" ? (
                  <span data-route-point-media-location-precision>
                    媒体记录坐标 · {context.location.precision.source === "exif"
                      ? "EXIF"
                      : context.location.precision.source === "container-metadata"
                        ? "媒体元数据"
                        : "导入记录"} · {formatRoutePointMediaAccuracy(context.location.precision.accuracyMeters)}
                  </span>
                ) : null}
              </div>
            </details>
            <button
              type="button"
              className="living-atlas__route-point-context-entry"
              onClick={() => openJourneyStory(context.journeyId, context.routePointId)}
            >
              <span>打开这一站</span>
              <IconArrowRight size={16} stroke={1.35} aria-hidden="true" />
            </button>
          </aside>
        );
      })() : null}

      {crossPointReading ? (
        <div
          className="living-atlas__cross-point-reading-layer"
          data-cross-point-reading-layer
          data-reading-revision={crossPointReading.intent.revision}
        >
          <button
            type="button"
            tabIndex={-1}
            className="living-atlas__cross-point-reading-backdrop"
            aria-label={`返回 ${crossPointReading.source.routePointLabel}`}
            onClick={closeCrossPointReading}
          />
          <section
            ref={crossPointReadingDialogRef}
            tabIndex={-1}
            className="living-atlas__cross-point-reading"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cross-point-reading-title"
            data-cross-point-reading
            data-cross-point-reading-journey-id={crossPointReading.intent.journeyId}
            data-cross-point-reading-source={crossPointReading.intent.sourceRoutePointId}
            data-cross-point-reading-target={crossPointReading.intent.targetRoutePointId}
            data-cross-point-reading-media-count={crossPointReading.target.visualMediaCount}
          >
            <header>
              <div>
                <h2 id="cross-point-reading-title">{crossPointReading.target.routePointLabel}</h2>
                <span>{crossPointReading.target.journeyTitle}</span>
              </div>
              <button
                type="button"
                data-cross-point-reading-close
                onClick={closeCrossPointReading}
                aria-label={`返回 ${crossPointReading.source.routePointLabel}`}
              >
                <IconX size={16} stroke={1.35} aria-hidden="true" />
              </button>
            </header>
            <blockquote>{crossPointReading.target.note}</blockquote>
            <footer>
              <button
                type="button"
                data-cross-point-reading-escalate
                onClick={escalateCrossPointReadingToStory}
              >
                打开这一站
                <IconArrowRight size={16} stroke={1.35} aria-hidden="true" />
              </button>
            </footer>
          </section>
        </div>
      ) : null}

      {/* Desktop keeps an explicit focus-mode exit for keyboard discovery.
          Mobile V2 never renders this control: its globe is already the base
          immersive surface, so a stale desktop focus state cannot flash a
          prominent “restore page” button during a breakpoint transition. */}
      {!isMobileV2 ? (
        <button
          ref={globeFocusExitRef}
          type="button"
          className="living-atlas__globe-focus-exit"
          aria-label="返回图谱"
          aria-hidden={!globeFocusMode}
          tabIndex={globeFocusMode ? 0 : -1}
          onClick={exitGlobeFocus}
        >
          <IconArrowNarrowLeft size={16} stroke={1.4} aria-hidden="true" />
          返回图谱
        </button>
      ) : null}

      {/* #21: the rewind time axis, only in globe focus mode. */}
      {globeFocusMode ? <GlobeTimeScrubber {...timeCursor} accent={activeJourney?.lightColor} /> : null}

      {/* Keep the import workspace mounted while closed so reading and whole-plan
          review can finish as the member continues using the Atlas. */}
      {canCreateJourney && importMounted ? (
        <div className="living-atlas__import-backdrop" style={{ display: importOpen ? undefined : "none" }} aria-hidden={importOpen ? undefined : true}>
          <section ref={importDialogRef} className="living-atlas__import-dialog" role="dialog" aria-modal="true" aria-labelledby="living-atlas-import-title" tabIndex={-1}>
            <header>
              <h2 id="living-atlas-import-title">导入已有行程</h2>
              <button type="button" onClick={() => setImportOpen(false)} aria-label="关闭行程导入"><IconX size={20} stroke={1.4} aria-hidden="true" /></button>
            </header>
            <ItineraryImportPanel
              key={importSession}
              standalone
              mobileLayout={isMobileV2}
              onMessage={showNotice}
              onWorkStateChange={updateImportStatus}
              onApply={(imported, _insertAfter, details) => {
                setInitialImport({ points: imported.map(({ point }) => ({ ...point })), ...details });
                setImportOpen(false);
                setImportSession((current) => current + 1);
                setEditingJourneyId(null);
                setComposerOpen(true);
              }}
            />
          </section>
        </div>
      ) : null}

      {/* The composer is the only mutation-capable component in this tree.
          Shared mode never renders it, so its state, its handlers and the
          upload client it builds do not exist there. */}
      {composerOpen && (canCreateJourney || canEditJourney) ? (
        <JourneyComposer
          key={editingJourney?.id ?? "new-journey"}
          open
          journey={editingJourney}
          initialUnknownCreateAttempt={editingJourney ? null : pendingUnknownCreateAttempt}
          initialImport={editingJourney ? null : initialImport}
          initialSentence={editingJourney ? null : composerSentence}
          // Its own sentence entry gives way only where the bar reads
          // Journey sentences (desktop, with itinerary recognition).
          sentenceEntryRouted={commandIntents.includes("create-journey")}
          commandBarBridgeRef={commandComposerBridgeRef}
          onClose={(unknownCreateAttempt) => {
            cancelGlobePick();
            setDraftRoute(null);
            if (!editingJourney) {
              if (
                unknownCreateAttempt?.mode === "confirmation-required"
                || unknownCreateAttempt?.mode === "ambiguous"
              ) {
                setUnknownCreateObservationOwnership(captureUnknownCreateObservationOwnership({
                  semanticOwnership: unknownCreateSemanticOwnership,
                  selectionRevision: timeCursor.selectionRevision,
                  timelineRevision: timeCursor.timelineRevision,
                }));
              }
              void closeUnknownCreateWithCurrentAtlasTruth({
                attempt: unknownCreateAttempt ?? null,
                preserveAttempt: setPendingUnknownCreateAttempt,
                closeComposer: () => {
                  setEditingJourneyId(null);
                  setComposerOpen(false);
                  setInitialImport(null);
                },
                refreshAtlas: () => load(
                  true,
                  "Atlas 当前服务端旅程列表暂时无法刷新；这次创建结果仍未确认，请稍后在当前会话中重试核对。",
                ),
              });
              return;
            }
            setEditingJourneyId(null);
            setComposerOpen(false);
            setInitialImport(null);
          }}
          onSaved={handleSaved}
          onMutationPendingChange={setComposerMutationPending}
          onGlobePickRequest={startGlobePick}
          onGlobePickCancel={cancelGlobePick}
          onRoutePreviewChange={setDraftRoute}
          onRecordedTracksChanged={(journeyId) => {
            if (journeyId === activeJourney?.id) {
              setRecordedTrackRevision((current) => current + 1);
            }
          }}
          onPlaybackPreview={startDraftPlaybackPreview}
          playbackPreviewActive={draftPlaybackOwnsSession}
          playbackPreviewPreparing={playbackPreparingId === draftPlaybackPreviewOwnerKey(editingJourneyId)}
        />
      ) : null}

      {storyJourneyId && storyReader === "stream" ? (
        <Suspense fallback={(
          <div className="journey-reader-loading" role="status">正在打开旅程之流…</div>
        )}>
          <JourneyStream
            key={storyJourneyId}
            journeys={journeys}
            journeyId={storyJourneyId}
            routePointId={storyRoutePointId}
            initialAssetId={storyInitialAssetId}
            origin={storyReaderOrigin}
            onObservationChange={handleStoryObservationChange}
            onClose={() => closeJourneyStory(null)}
            onCloseAtPoint={(pointId) => closeJourneyStory(null, () => revealRoutePointContext(storyJourneyId, pointId))}
            onNavigate={navigateStoryJourney}
            onOpenClassic={openClassicStory}
            onJourneyUpdated={canEditJourney ? (updated) => setJourneys((current) => mergeJourney(current, updated)) : undefined}
          />
        </Suspense>
      ) : storyJourneyId && storyReader === "book-3d" ? (
        <Suspense fallback={(
          <div className="journey-reader-loading" role="status">正在打开立体之书…</div>
        )}>
          <JourneyBook3d
            key={storyJourneyId}
            journeys={journeys}
            journeyId={storyJourneyId}
            routePointId={storyRoutePointId}
            initialAssetId={storyInitialAssetId}
            onObservationChange={handleStoryObservationChange}
            onGlobeCoverChange={setStoryGlobeCover}
            onClose={() => closeJourneyStory(null)}
            onNavigate={navigateStoryJourney}
            onOpenClassic={openClassicStory}
          />
        </Suspense>
      ) : storyJourneyId && storyReader === "book" ? (
        <Suspense fallback={(
          <div className="journey-reader-loading" role="status">正在打开旅程之书…</div>
        )}>
          <JourneyBook
            key={storyJourneyId}
            journeys={journeys}
            journeyId={storyJourneyId}
            routePointId={storyRoutePointId}
            initialAssetId={storyInitialAssetId}
            onObservationChange={handleStoryObservationChange}
            onClose={() => closeJourneyStory(null)}
            onNavigate={navigateStoryJourney}
            onOpenClassic={openClassicStory}
          />
        </Suspense>
      ) : storyJourneyId ? (
        <JourneyStory
          commandBarStoryBridgeRef={commandStoryBridgeRef}
          journeys={journeys}
          journeyId={storyJourneyId}
          routePointId={storyRoutePointId}
          initialAssetId={storyInitialAssetId}
          initialSnapState={storyInitialSnapState}
          presentJourneyCoverOpening={storyPresentsJourneyCoverOpening}
          coverRevealPlayed={storyCoverRevealPlayed}
          focusVisibleControlOnOpen={storyFocusVisibleControlOnOpen}
          editorSession={storyEditorOpen}
          onOpenEditor={() => setStoryEditor({ journeyId: storyJourneyId, preference: mediaPresentation })}
          onReturnPresentation={() => setStoryEditor(null)}
          onObservationChange={handleStoryObservationChange}
          onGlobeCoverChange={setStoryGlobeCover}
          onClose={(source) => closeJourneyStory(source ?? null)}
          quickRecap={quickRecapAvailable ? {
            state: playbackOverBudgetChoiceIsCurrent
              && playbackOverBudgetChoice?.journeyId === storyJourneyId ? "over-budget"
              : playbackPendingMode?.journeyId === storyJourneyId
                ? playbackPreparingId === storyJourneyId ? "preparing"
                  : playbackPreparationErrorId === storyJourneyId ? "error" : "ready"
                : "idle",
            mode: playbackPendingMode?.journeyId === storyJourneyId
              ? playbackPendingMode.mode : "quick-recap",
            message: playbackPendingMode?.journeyId === storyJourneyId
              ? playbackPendingMode.fallbackMessage : null,
            onStart: () => {
              const pending = playbackPendingMode?.journeyId === storyJourneyId
                ? playbackPendingMode : null;
              startPlayback(storyJourneyId, pending?.mode ?? "quick-recap",
                pending?.fallbackMessage ?? null);
            },
            onFullPlayback: () => startPlayback(storyJourneyId, "full"),
            onCancel: () => cancelStoryPlaybackPreparation(storyJourneyId),
          } : undefined}
          onNavigate={navigateStoryJourney}
          onEdit={canEditJourney ? editJourney : undefined}
          onJourneyUpdated={mutations?.updateJourneyNotes
            ? (updated) => setJourneys((current) => mergeJourney(current, updated))
            : undefined}
          onDelete={canDeleteJourney && mutations ? removeJourney : undefined}
          onShare={shareClient
            ? (id) => openShareSurface(id)
            : undefined}
          onMediaAdded={async (id) => {
            const loaded = await load(true);
            return loaded?.find((journey) => journey.id === id) ?? null;
          }}
        />
      ) : null}

      {shareTarget && shareClient ? (
        <JourneyShareDialog
          key={shareTarget.prefillKey ?? "share"}
          journeys={journeyRail}
          lockedJourneyId={shareTarget.lockedJourneyId}
          prefill={shareTarget.prefill ?? null}
          mutations={shareClient}
          onClose={requestShareClose}
          onMutationPendingChange={setShareMutationPending}
        />
      ) : null}

      {playbackSession.journeyId ? (
        <JourneyPlaybackOverlay
          journey={playbackJourney}
          playbackRoute={playbackJourneyRoute}
          entrySource={playbackEntryRef.current?.source}
          projectedMarker={draftPlaybackOwnsSession ? undefined : projectedRoutePointMarker}
          initialCover={playbackSession.cover}
          homeNarrativeContext={playbackHomeNarrativeContext}
          onClose={handlePlaybackClose}
          cameraFollowing={playbackCameraFollowing}
          cameraFlight={playbackSession.cameraCommand ? {
            target: playbackSession.cameraCommand.target,
            revision: playbackSession.cameraCommand.revision,
            settled: lightweightGlobe
              || playbackCameraSettledRevision === playbackSession.cameraCommand.revision,
          } : null}
          onReturnToCurrentLocation={() => {
            const currentTarget = playbackCurrentCameraTargetRef.current;
            if (!currentTarget || currentTarget.journeyId !== playbackSession.journeyId) return;
            playbackCameraFollowingRef.current = true;
            setPlaybackCameraFollowing(true);
            setPlaybackSession((current) => current.journeyId === currentTarget.journeyId ? ({
              ...current,
              cameraCommand: nextPlaybackCameraCommand(
                current.cameraCommand,
                currentTarget.target,
                Math.max(focusRevision + initialHomeCameraRevision, playbackReleaseFocusRevision),
              ),
            }) : current);
          }}
          onCameraTargetChange={(target, explicitlySelected) => {
            const journeyId = playbackSession.journeyId;
            if (!journeyId) return;
            playbackCurrentCameraTargetRef.current = { journeyId, target };
            setPlaybackNarrativeTarget((current) => {
              if (target.kind !== "point") return null;
              return current?.journeyId === journeyId && current.pointIndex === target.pointIndex
                ? current
                : { journeyId, pointIndex: target.pointIndex };
            });
            if (explicitlySelected) {
              playbackCameraFollowingRef.current = true;
              setPlaybackCameraFollowing(true);
            }
            if (!playbackCameraFollowingRef.current) return;
            setPlaybackSession((current) => current.journeyId === journeyId ? ({
              ...current,
              cameraCommand: nextPlaybackCameraCommand(
                current.cameraCommand,
                target,
                Math.max(focusRevision + initialHomeCameraRevision, playbackReleaseFocusRevision),
              ),
            }) : current);
          }}
          initialSoundtrackRead={playbackSession.soundtrackRead}
          initialMediaReads={playbackSession.journeyId
            ? playbackMediaReadCacheRef.current.get(playbackSession.journeyId)
            : undefined}
          onMediaReadCacheChange={cachePlaybackMediaRead}
          stepDurationResolver={playbackStepDurationResolver}
          mediaTrimResolver={playbackMediaTrimResolver}
          onTempoChange={handlePlaybackTempoChange}
          onGlobeCoverChange={setPlaybackGlobeCover}
          playbackMode={playbackQuickRecap ? "quick-recap" : "full"}
          quickRecapPlan={playbackQuickRecap?.plan ?? null}
          quickRecapSourceJourney={playbackQuickRecap ? playbackSourceJourney : null}
          statusMessage={draftPlaybackOwnsSession
            ? draftPlaybackPreview!.excludedPendingMediaCount > 0
              ? `草稿预览 · ${draftPlaybackPreview!.excludedPendingMediaCount} 个本地未上传媒体未包含`
              : "草稿预览 · 尚未保存"
            : playbackFallbackMessage}
          reduceMotion={reduceMotion}
        />
      ) : null}

      {/* Last in the Atlas, so it is not inside the inert background of a
          Composer or share dialog opened before it; it is its own nested
          focus layer and hands focus back when it closes. Over the Story it is
          portaled after the body-level Story: the Atlas root isolates its
          stacking, so nothing inside it can paint above the Story. */}
      {commandBarOpen && commandBarReachable ? hostCommandBar(
        <CommandBar
          key={`${commandSurface}:${activeJourneyId ?? ""}`}
          routed={commandIntents}
          context={{
            surface: commandSurface,
            canCreateJourney,
            canShare: shareClient !== null,
            journeyCount: journeyRail.length,
          }}
          activeJourneyId={activeJourneyId}
          journeys={journeyRail}
          shareClient={shareClient}
          composerBridge={commandComposerBridgeRef}
          storyBridge={commandStoryBridgeRef}
          onCapabilitiesStale={() => setCommandCapabilityTick((tick) => tick + 1)}
          onClose={() => setCommandBarOpen(false)}
          onCreateJourney={(sentence) => {
            setCommandBarOpen(false);
            openCreateComposerWithSentence(sentence);
          }}
          onEditShare={(prefill) => {
            setCommandBarOpen(false);
            if (shareClient) openShareSurface(null, prefill);
          }}
          onNavigate={(journeyId) => {
            setCommandBarOpen(false);
            openJourneyStoryFromCommand(journeyId);
          }}
          onGlobeFocus={() => {
            setCommandBarOpen(false);
            setView("planet");
            setGlobeFocusMode(true);
          }}
        />,
      ) : null}
    </main>
  );
}

