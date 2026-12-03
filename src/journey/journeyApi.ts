import type { CreativeCoverRecipeId } from "../reveal/creativeCoverRecipes";
import type { CoverRevealDisplayPayload } from "./coverRevealOpening";
import { MAX_PRIVATE_MEDIA_READ_BATCH, type PrivateMediaReadBatch } from "./mediaReadContract";
import type { HomeBasePeriod } from "./homeBase";
import type { EverydayFragment, EverydayFragmentValues } from "./everydayFragment";
import type { HomeBaseDismissal } from "./homeBaseInference";
import type { HomeBaseConfirmationRequest } from "./homeBaseSuggestion";
import type {
  CreatedShareGrant,
  Journey,
  JourneyInput,
  RoadProfile,
  RouteCandidate,
  RouteAccessPoints,
  RoutePointSuggestion,
  RoutingPoint,
  RouteSegmentRecord,
  RouteShapePoint,
  LocationSearchResponse,
  LocationSearchResult,
  MediaDisplayState,
  MediaEvidenceRecord,
  PrivateMediaRead,
  ShareGrantSummary,
} from "./types";
import { pollWhileRoutingPrepares, type RoutingPreparationPhase, type RoutingPreparing } from "./routingPreparation";

type Fetcher = typeof fetch;

type ApiErrorPayload = {
  error?: string;
  message?: string;
};

export class JourneyApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "JourneyApiError";
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(
  input: RequestInfo | URL,
  init: RequestInit = {},
  fetcher: Fetcher = fetch,
): Promise<T> {
  const response = await fetcher(input, {
    credentials: "include",
    ...init,
    headers: init.body
      ? { "content-type": "application/json", ...init.headers }
      : init.headers,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as ApiErrorPayload | null;
    throw new JourneyApiError(
      response.status,
      payload?.error ?? "REQUEST_FAILED",
      payload?.message ?? payload?.error ?? `请求失败 (${response.status})`,
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const everydayFragmentClient = {
  async list(signal: AbortSignal): Promise<EverydayFragment[]> {
    const payload = await requestJson<{ fragments: EverydayFragment[] }>(
      "/api/everyday-fragments", { cache: "no-store", signal },
    );
    return payload.fragments;
  },
  async create(values: EverydayFragmentValues, signal?: AbortSignal): Promise<EverydayFragment> {
    const createValues = {
      occurredOn: values.occurredOn,
      latitude: values.latitude,
      longitude: values.longitude,
      placeLabel: values.placeLabel,
      note: values.note,
      ...(values.homeBasePeriodId == null ? {} : { homeBasePeriodId: values.homeBasePeriodId }),
    };
    const payload = await requestJson<{ fragment: EverydayFragment }>(
      "/api/everyday-fragments", { method: "POST", body: JSON.stringify(createValues), signal },
    );
    return payload.fragment;
  },
  async update(id: string, values: EverydayFragmentValues, signal?: AbortSignal): Promise<EverydayFragment> {
    const payload = await requestJson<{ fragment: EverydayFragment }>(
      `/api/everyday-fragments/${encodeURIComponent(id)}`,
      { method: "PUT", body: JSON.stringify(values), signal },
    );
    return payload.fragment;
  },
  async remove(id: string, signal?: AbortSignal): Promise<void> {
    await requestJson<void>(`/api/everyday-fragments/${encodeURIComponent(id)}`, { method: "DELETE", signal });
  },
};

export type EverydayFragmentClient = typeof everydayFragmentClient;

export async function listHomeBasePeriods(fetcher: Fetcher = fetch): Promise<HomeBasePeriod[]> {
  const payload = await requestJson<{ periods: HomeBasePeriod[] }>(
    "/api/home-bases",
    { cache: "no-store" },
    fetcher,
  );
  return payload.periods;
}

/**
 * #232: the member's answer to a Home Base suggestion, and the answer already
 * on record. Both are Atlas-scoped on the server; nothing here sends an atlas
 * or organization id.
 */
export async function listHomeBaseDismissals(
  fetcher: Fetcher = fetch,
): Promise<HomeBaseDismissal[]> {
  const payload = await requestJson<{ dismissals: HomeBaseDismissal[] }>(
    "/api/home-bases/dismissal",
    { cache: "no-store" },
    fetcher,
  );
  return payload.dismissals;
}

export async function recordHomeBaseDismissal(
  input: { kind: HomeBaseDismissal["kind"]; evidenceDigest: string; dismissedOn: string },
  fetcher: Fetcher = fetch,
): Promise<HomeBaseDismissal> {
  const payload = await requestJson<{ dismissal: HomeBaseDismissal }>(
    "/api/home-bases/dismissal",
    { method: "POST", body: JSON.stringify(input) },
    fetcher,
  );
  return payload.dismissal;
}

/**
 * Confirming a suggestion. A move sends the inferred `startedOn`, and #231
 * closes the open period on that day in the same transaction rather than
 * rewriting it, so the previous period keeps its own bounded dates.
 */
export async function createHomeBasePeriod(
  input: HomeBaseConfirmationRequest,
  fetcher: Fetcher = fetch,
): Promise<HomeBasePeriod> {
  const payload = await requestJson<{ period: HomeBasePeriod }>(
    "/api/home-bases",
    { method: "POST", body: JSON.stringify(input) },
    fetcher,
  );
  return payload.period;
}

export async function listJourneys(fetcher: Fetcher = fetch): Promise<Journey[]> {
  const payload = await requestJson<{ journeys: Journey[] }>(
    "/api/journeys",
    { cache: "no-store" },
    fetcher,
  );
  return payload.journeys;
}

export async function getJourney(id: string, signal: AbortSignal, fetcher: Fetcher = fetch): Promise<Journey> {
  const payload = await requestJson<{ journey: Journey }>(
    `/api/journeys/${encodeURIComponent(id)}`,
    { cache: "no-store", signal },
    fetcher,
  );
  return payload.journey;
}

/**
 * #337 / ST-116: owner-only ST-115 batch API. A lost POST response must be
 * reconciled with GET using the same operationId, never a fresh create id.
 */
export type RoutePointBatchOperation = {
  operationId: string;
  status: "applied" | "staged" | "undone" | "partial" | string;
  baseRevision: number;
  appliedRevision: number | null;
  receipt: {
    pointMappings: Array<{ candidateId: string; routePointId: string }>;
    createdPoints: Array<{ id: string; sortOrder: number }>;
    placements: Array<{
      assetId: string;
      previousRoutePointId: string | null;
      previousSortOrder: number;
      targetRoutePointId: string;
    }>;
    appliedRevision: number;
  } | null;
  outcome: { status: string; mounted?: boolean; reason?: string } | null;
  undo: { eligible: boolean; expiresAt: string | null; reason: string | null };
};

export type RoutePointBatchRequest = {
  operationId: string;
  baseRevision: number;
  points: Array<{
    candidateId: string; latitude: number; longitude: number;
    label: string; isStop: boolean; occurredAt: string | null;
  }>;
  attachments: Array<{
    assetId: string; routePointId?: string; candidateId?: string;
    intentionalReuse: boolean;
  }>;
};

export async function applyRoutePointBatch(
  journeyId: string,
  input: RoutePointBatchRequest,
  fetcher: Fetcher = fetch,
): Promise<RoutePointBatchOperation> {
  const payload = await requestJson<{ operation: RoutePointBatchOperation }>(
    `/api/journeys/${encodeURIComponent(journeyId)}/route-point-batches`,
    { method: "POST", body: JSON.stringify(input) }, fetcher,
  );
  return payload.operation;
}

export async function readRoutePointBatch(
  journeyId: string,
  operationId: string,
  fetcher: Fetcher = fetch,
): Promise<RoutePointBatchOperation> {
  const payload = await requestJson<{ operation: RoutePointBatchOperation }>(
    `/api/journeys/${encodeURIComponent(journeyId)}/route-point-batches/${encodeURIComponent(operationId)}`,
    { cache: "no-store" }, fetcher,
  );
  return payload.operation;
}

export async function undoRoutePointBatch(
  journeyId: string,
  operationId: string,
  fetcher: Fetcher = fetch,
): Promise<RoutePointBatchOperation> {
  const payload = await requestJson<{ operation: RoutePointBatchOperation }>(
    `/api/journeys/${encodeURIComponent(journeyId)}/route-point-batches/${encodeURIComponent(operationId)}/undo`,
    { method: "POST" }, fetcher,
  );
  return payload.operation;
}

export type SignedRouteCandidate ={ candidate: RouteCandidate; confirmationToken: string };

function routeSegmentPath(journeyId: string, fromId: string, toId: string) {
  return `/api/journey-route-segments/journeys/${encodeURIComponent(journeyId)}`
    + `/segments/${encodeURIComponent(fromId)}/${encodeURIComponent(toId)}`;
}

export async function routeCandidateAvailability(fetcher: Fetcher = fetch): Promise<RoadProfile[]> {
  const response = await requestJson<{ profiles: RoadProfile[] }>(
    "/api/journey-route-segments/availability", { cache: "no-store" }, fetcher,
  );
  return response.profiles;
}

export async function requestRoutePointSuggestions(
  input: { coordinate: RoutingPoint; neighbors: { before?: RoutingPoint; after?: RoutingPoint }; profile: RoadProfile; allowFerries?: boolean },
  signal: AbortSignal,
  fetcher: Fetcher = fetch,
  onPreparing?: (phase: RoutingPreparationPhase) => void,
): Promise<RoutePointSuggestion[]> {
  const response = await pollWhileRoutingPrepares(() => requestJson<{ suggestions: RoutePointSuggestion[] } | RoutingPreparing>(
    "/api/journey-route-segments/point-suggestions",
    { method: "POST", body: JSON.stringify(input), signal }, fetcher,
  ), { signal, onPreparing });
  return response.suggestions;
}

export async function requestRouteCandidates(
  journeyId: string,
  fromId: string,
  toId: string,
  sourceKey: string,
  revision: number,
  profile: RoadProfile,
  signal: AbortSignal,
  fetcher: Fetcher = fetch,
  { onPreparing, ...options }: {
    allowFerries?: boolean;
    accessPoints?: RouteAccessPoints;
    onPreparing?: (phase: RoutingPreparationPhase) => void;
  } = {},
): Promise<{ sourceKey: string; revision: number; candidates: SignedRouteCandidate[] }> {
  return pollWhileRoutingPrepares(() => requestJson<
    { sourceKey: string; revision: number; candidates: SignedRouteCandidate[] } | RoutingPreparing
  >(
    `${routeSegmentPath(journeyId, fromId, toId)}/candidates`,
    { method: "POST", body: JSON.stringify({ sourceKey, revision, profile, alternativesCount: 3, ...options }), signal },
    fetcher,
  ), { signal, onPreparing });
}

export async function saveRouteSegment(
  journeyId: string,
  fromId: string,
  toId: string,
  input: {
    sourceKey: string;
    expectedRevision: number;
    action: "shape" | "none" | "confirm";
    shapePoints?: RouteShapePoint[];
    selected?: SignedRouteCandidate;
  },
  fetcher: Fetcher = fetch,
): Promise<RouteSegmentRecord> {
  const response = await requestJson<{ segment: RouteSegmentRecord }>(
    routeSegmentPath(journeyId, fromId, toId),
    {
      method: "PUT",
      body: JSON.stringify({
        sourceKey: input.sourceKey,
        expectedRevision: input.expectedRevision,
        action: input.action,
        ...(input.action === "shape" ? { shapePoints: input.shapePoints } : {}),
        ...(input.action === "confirm" ? {
          candidate: input.selected?.candidate,
          confirmationToken: input.selected?.confirmationToken,
        } : {}),
      }),
    },
    fetcher,
  );
  return response.segment;
}

export type CoverRevealRequestResult = {
  id: string;
  state: string;
  sourceMediaAssetId: string;
};

export async function enqueueCoverReveal(
  journeyId: string,
  fetcher: Fetcher = fetch,
  recipeId?: CreativeCoverRecipeId,
): Promise<CoverRevealRequestResult> {
  const payload = await requestJson<{ derivative: CoverRevealRequestResult }>(
    `/api/cover-reveal/journeys/${encodeURIComponent(journeyId)}`,
    { method: "POST", ...(recipeId ? { body: JSON.stringify({ recipeId }) } : {}) },
    fetcher,
  );
  return payload.derivative;
}

/**
 * #386: the ordinary authenticated read of what this Journey may display.
 *
 * `credentials: "include"` and nothing else — the same session cookie that
 * read the Journey. A worker credential is not a thing this client holds, and
 * a worker source-read URL is not a thing this client can ask for.
 *
 * `no-store` because the answer carries a short-lived signed capability pinned
 * to one cover revision, and a cached one outlives both.
 */
export async function readCoverRevealDisplay(
  journeyId: string,
  fetcher: Fetcher = fetch,
): Promise<CoverRevealDisplayPayload> {
  return requestJson<CoverRevealDisplayPayload>(
    `/api/cover-reveal/journeys/${encodeURIComponent(journeyId)}`,
    { cache: "no-store" },
    fetcher,
  );
}

export async function createJourney(
  input: JourneyInput,
  fetcher: Fetcher = fetch,
): Promise<Journey> {
  const payload = await requestJson<{ journey: Journey }>(
    "/api/journeys",
    { method: "POST", body: JSON.stringify(input) },
    fetcher,
  );
  return payload.journey;
}

export async function updateJourney(
  id: string,
  input: JourneyInput,
  fetcher: Fetcher = fetch,
): Promise<Journey> {
  const payload = await requestJson<{ journey: Journey }>(
    `/api/journeys/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify(input) },
    fetcher,
  );
  return payload.journey;
}

export async function deleteJourney(
  id: string,
  fetcher: Fetcher = fetch,
): Promise<void> {
  await requestJson<void>(
    `/api/journeys/${encodeURIComponent(id)}`,
    { method: "DELETE" },
    fetcher,
  );
}

export async function restoreJourney(
  id: string,
  fetcher: Fetcher = fetch,
): Promise<Journey> {
  const payload = await requestJson<{ journey: Journey }>(
    `/api/journeys/${encodeURIComponent(id)}/restore`,
    { method: "POST" },
    fetcher,
  );
  return payload.journey;
}

export function getSinglePrivateMediaRead(
  assetId: string,
  fetcher: Fetcher = fetch,
): Promise<PrivateMediaRead> {
  return requestJson<PrivateMediaRead>(
    `/api/uploads/assets/${encodeURIComponent(assetId)}/read-url`,
    {},
    fetcher,
  );
}

type QueuedMediaRead = {
  assetId: string;
  resolve: (read: PrivateMediaRead) => void;
  reject: (error: unknown) => void;
};

type MediaReadQueue = Map<string, QueuedMediaRead[]>;
const mediaReadQueues = new WeakMap<Fetcher, MediaReadQueue>();

async function readMediaChunk(chunk: [string, QueuedMediaRead[]][], fetcher: Fetcher) {
  try {
    if (chunk.length === 1) {
      const [, requests] = chunk[0];
      const read = await getSinglePrivateMediaRead(requests[0].assetId, fetcher);
      for (const request of requests) request.resolve(read);
      return;
    }
    const assetIds = chunk.map(([id]) => id);
    const { reads } = await requestJson<PrivateMediaReadBatch>(
      "/api/uploads/assets/read-urls",
      { method: "POST", body: JSON.stringify({ assetIds }) },
      fetcher,
    );
    for (const [id, requests] of chunk) {
      for (const request of requests) {
        if (Object.hasOwn(reads, id)) request.resolve(reads[id]);
        else request.reject(new JourneyApiError(404, "MEDIA_NOT_FOUND", "MEDIA_NOT_FOUND"));
      }
    }
  } catch (error) {
    for (const [, requests] of chunk) {
      for (const request of requests) request.reject(error);
    }
  }
}

export function getPrivateMediaRead(
  assetId: string,
  fetcher: Fetcher = fetch,
): Promise<PrivateMediaRead> {
  return new Promise((resolve, reject) => {
    let pending = mediaReadQueues.get(fetcher);
    if (!pending) {
      const queue: MediaReadQueue = new Map();
      pending = queue;
      mediaReadQueues.set(fetcher, queue);
      queueMicrotask(() => {
        mediaReadQueues.delete(fetcher);
        const entries = [...queue];
        for (let start = 0; start < entries.length; start += MAX_PRIVATE_MEDIA_READ_BATCH) {
          void readMediaChunk(entries.slice(start, start + MAX_PRIVATE_MEDIA_READ_BATCH), fetcher);
        }
      });
    }
    const id = assetId.toLowerCase();
    const read = { assetId, resolve, reject };
    const existing = pending.get(id);
    if (existing) existing.push(read);
    else pending.set(id, [read]);
  });
}

export async function readMediaEvidence(
  assetId: string,
  fetcher: Fetcher = fetch,
  signal?: AbortSignal,
): Promise<MediaEvidenceRecord> {
  const payload = await requestJson<{ evidence: MediaEvidenceRecord }>(
    `/api/media-evidence/${encodeURIComponent(assetId)}`,
    { cache: "no-store", signal },
    fetcher,
  );
  return payload.evidence;
}

export async function writeMediaDisplayState(
  assetId: string,
  expectedRevision: number,
  display: MediaDisplayState,
  fetcher: Fetcher = fetch,
): Promise<MediaEvidenceRecord> {
  const payload = await requestJson<{ evidence: MediaEvidenceRecord }>(
    `/api/media-evidence/${encodeURIComponent(assetId)}/display`,
    {
      method: "PUT",
      body: JSON.stringify({
        expectedRevision,
        hidden: display.hidden,
        correction: display.correction,
      }),
    },
    fetcher,
  );
  return payload.evidence;
}

export async function deleteMedia(
  assetId: string,
  fetcher: Fetcher = fetch,
): Promise<void> {
  await requestJson<void>(
    `/api/uploads/assets/${encodeURIComponent(assetId)}`,
    { method: "DELETE" },
    fetcher,
  );
}

export async function reorderJourneyMedia(
  journeyId: string,
  assetIds: readonly string[],
  fetcher: Fetcher = fetch,
): Promise<Journey> {
  const payload = await requestJson<{ journey: Journey }>(
    "/api/uploads/assets/reorder",
    { method: "POST", body: JSON.stringify({ journeyId, assetIds }) },
    fetcher,
  );
  return payload.journey;
}

// Batch-moves media onto a different route point (or `null`, back to the
// whole journey) — for fixing photos that landed on the wrong stop, without
// re-uploading. One request for the whole selection.
export async function moveJourneyMedia(
  journeyId: string,
  assetIds: readonly string[],
  routePointId: string | null,
  fetcher: Fetcher = fetch,
): Promise<Journey> {
  const payload = await requestJson<{ journey: Journey }>(
    "/api/uploads/assets/move",
    { method: "POST", body: JSON.stringify({ journeyId, assetIds, routePointId }) },
    fetcher,
  );
  return payload.journey;
}

export type MediaMoveUndo = {
  sourceJourneyId: string;
  targetJourneyId: string;
  assetIds: string[];
  targetRoutePointId: string | null;
  sourceOrder: string[];
  targetOrder: string[];
  sourceCoverMediaAssetId: string | null;
  placements: Array<{ assetId: string; routePointId: string | null }>;
};

export type CrossJourneyMediaMoveResult = {
  sourceJourney: Journey;
  destinationJourney: Journey;
  undo: MediaMoveUndo;
};

export async function moveMediaBetweenJourneys(
  sourceJourneyId: string,
  targetJourneyId: string,
  assetIds: readonly string[],
  routePointId: string | null,
  fetcher: Fetcher = fetch,
): Promise<CrossJourneyMediaMoveResult> {
  const payload = await requestJson<{
    sourceJourney: Journey;
    destinationJourney: Journey;
    undo: MediaMoveUndo;
  }>(
    "/api/uploads/assets/move",
    {
      method: "POST",
      body: JSON.stringify({
        journeyId: sourceJourneyId,
        targetJourneyId,
        assetIds,
        routePointId,
      }),
    },
    fetcher,
  );
  return payload;
}

export async function undoMediaMove(
  undo: MediaMoveUndo,
  fetcher: Fetcher = fetch,
): Promise<Pick<CrossJourneyMediaMoveResult, "sourceJourney" | "destinationJourney">> {
  return requestJson(
    "/api/uploads/assets/move/undo",
    { method: "POST", body: JSON.stringify(undo) },
    fetcher,
  );
}

export type JourneyMediaMoveUndo = {
  journeyId: string;
  expectedRoutePointId: string | null;
  assignments: Array<{
    assetId: string;
    routePointId: string | null;
  }>;
  assetOrder: string[];
};

export async function undoJourneyMediaMove(
  undo: JourneyMediaMoveUndo,
  fetcher: Fetcher = fetch,
): Promise<Journey> {
  const payload = await requestJson<{ journey: Journey }>(
    "/api/uploads/assets/move/undo",
    { method: "POST", body: JSON.stringify(undo) },
    fetcher,
  );
  return payload.journey;
}

// #14: set or clear the journey's explicit cover media.
export async function setJourneyCover(
  journeyId: string,
  coverMediaAssetId: string | null,
  fetcher: Fetcher = fetch,
): Promise<Journey> {
  const payload = await requestJson<{ journey: Journey }>(
    `/api/journeys/${encodeURIComponent(journeyId)}/cover`,
    { method: "PATCH", body: JSON.stringify({ coverMediaAssetId }) },
    fetcher,
  );
  return payload.journey;
}

export async function searchLocations(
  query: string,
  fetcher: Fetcher = fetch,
  hints?: {
    aliases?: readonly string[];
    searchArea?: string | null;
    countryCode?: string | null;
    /** #546: the Journey context the server may bias ranking towards. */
    focus?: { latitude: number; longitude: number } | null;
  },
): Promise<LocationSearchResponse> {
  const parameters = [
    `q=${encodeURIComponent(query.trim())}`,
    ...(hints?.aliases ?? []).map((alias) => alias.trim())
      .filter((alias) => alias.length >= 2 && alias.length <= 120)
      .slice(0, 3).map((alias) => `alias=${encodeURIComponent(alias)}`),
    ...(hints?.searchArea ? [`area=${encodeURIComponent(hints.searchArea.trim())}`] : []),
    ...(hints?.countryCode ? [`country=${encodeURIComponent(hints.countryCode.trim())}`] : []),
    ...(hints?.focus
      ? [`lat=${hints.focus.latitude}`, `lon=${hints.focus.longitude}`]
      : []),
  ];
  return requestJson<LocationSearchResponse>(
    `/api/locations/search?${parameters.join("&")}`,
    {},
    fetcher,
  );
}

export type ReverseGeocodeResponse = {
  result: LocationSearchResult | null;
  attribution: { label: string; url: string } | null;
};

export async function reverseGeocode(
  latitude: number,
  longitude: number,
  fetcher: Fetcher = fetch,
  timeoutMs = 8_000,
): Promise<ReverseGeocodeResponse> {
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await requestJson<ReverseGeocodeResponse>(
      `/api/locations/reverse?latitude=${encodeURIComponent(String(latitude))}&longitude=${encodeURIComponent(String(longitude))}`,
      { signal: controller.signal },
      fetcher,
    );
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

/**
 * #200 phase E owner share routes.
 *
 * These are owner-authorized writes and an owner-private read, so they reach
 * the browser only through `AtlasMutations`. A component importing them
 * directly would be the exact fall-through phase D removed: a share affordance
 * that keeps working after the capability that gates it is turned off.
 */
/**
 * `mediaAssetIds`, when given, is the link's whole media scope: only those
 * media are shown, and an empty list shows none. Leaving it out shares every
 * media of the Journeys, as before.
 */
export async function createShare(
  journeyIds: readonly string[],
  expiresAt: Date,
  fetcher: Fetcher = fetch,
  mediaAssetIds?: readonly string[],
): Promise<CreatedShareGrant> {
  return requestJson<CreatedShareGrant>(
    "/api/shares",
    {
      method: "POST",
      body: JSON.stringify({
        journeyIds: [...journeyIds],
        expiresAt: expiresAt.toISOString(),
        ...(mediaAssetIds ? { mediaAssetIds: [...mediaAssetIds] } : {}),
      }),
    },
    fetcher,
  );
}

export type ShareIntentProposal = {
  journeyIds: string[];
  expiry: "1d" | "7d" | "30d" | null;
  /** "只分享风景图": leave out photos with people. */
  mediaFilter: "no-people" | null;
  unmatched: string | null;
};

export type ShareIntentCapability = {
  configured: boolean;
  /** Whether this deployment can judge photos for the no-people filter. */
  mediaFilter: boolean;
};

/**
 * Whether this deployment can read a one-sentence share. Any failure reads as
 * "not configured": the sentence entry is optional, and an Atlas whose server
 * cannot answer this still shares by hand.
 */
export async function readShareIntentCapability(
  fetcher: Fetcher = fetch,
): Promise<ShareIntentCapability> {
  try {
    const payload = await requestJson<{ share?: { configured?: unknown; mediaFilter?: unknown } }>(
      "/api/intents/capabilities",
      { cache: "no-store" },
      fetcher,
    );
    const configured = payload?.share?.configured === true;
    return { configured, mediaFilter: configured && payload?.share?.mediaFilter === true };
  } catch {
    return { configured: false, mediaFilter: false };
  }
}

export type ShareMediaFilterResult = {
  /**
   * The media that may be shared: photos judged to show no person. Empty and
   * not shareable while `remaining > 0`.
   */
  assetIds: string[];
  /** Everything left out: people, photos that could not be judged, videos. */
  excludedCount: number;
  unclassifiedCount: number;
  /** Photos a later call still has to judge; the answer is final at 0. */
  remaining: number;
  /** Photos this call sent for judging. */
  checkedCount: number;
  /** Photos this call could not settle; send them back as `skipAssetIds`. */
  failedAssetIds: string[];
};

/**
 * Judges one batch only; it selects nothing and creates no share. The caller
 * repeats it with the failures so far as `skipAssetIds` until `remaining` is 0.
 */
export async function proposeShareMedia(
  journeyIds: readonly string[],
  skipAssetIds: readonly string[] = [],
  fetcher: Fetcher = fetch,
): Promise<ShareMediaFilterResult> {
  return requestJson<ShareMediaFilterResult>(
    "/api/intents/share/media",
    {
      method: "POST",
      body: JSON.stringify({
        journeyIds: [...journeyIds],
        ...(skipAssetIds.length > 0 ? { skipAssetIds: [...skipAssetIds] } : {}),
      }),
    },
    fetcher,
  );
}

/** A proposal only: it selects nothing on the server and creates no share. */
export async function proposeShareIntent(
  text: string,
  fetcher: Fetcher = fetch,
): Promise<{ proposal: ShareIntentProposal; model: string }> {
  return requestJson<{ proposal: ShareIntentProposal; model: string }>(
    "/api/intents/share",
    { method: "POST", body: JSON.stringify({ text }) },
    fetcher,
  );
}

export type RouteOrderIntentProposal = {
  /** Every sent id exactly once, in the proposed order; or no proposal. */
  order: string[] | null;
  unmatched: string | null;
};

/** The intents the command bar can route today (`POST /api/intents/route`). */
export type CommandIntent =
  | "create-journey"
  | "share"
  | "share-photos-filter"
  | "route-order"
  | "assign-photos"
  | "navigate"
  | "globe-focus";

const COMMAND_INTENTS: readonly CommandIntent[] = [
  "create-journey",
  "share",
  "share-photos-filter",
  "route-order",
  "assign-photos",
  "navigate",
  "globe-focus",
];

/**
 * The intents this deployment routes. Any failure reads as none: the command
 * bar is then not shown and every manual entry is unchanged.
 */
export async function readCommandRouterIntents(
  fetcher: Fetcher = fetch,
): Promise<CommandIntent[]> {
  try {
    const payload = await requestJson<{ router?: { configured?: unknown; intents?: unknown } }>(
      "/api/intents/capabilities",
      { cache: "no-store" },
      fetcher,
    );
    const intents = payload?.router?.configured === true && Array.isArray(payload.router.intents)
      ? payload.router.intents
      : [];
    return COMMAND_INTENTS.filter((intent) => intents.includes(intent));
  } catch {
    return [];
  }
}

export type CommandRouteContext = {
  surface: "atlas" | "composer" | "share" | "story";
  /** What the member's surface offers; the server narrows it again. */
  intents: CommandIntent[];
  activeJourneyId?: string | null;
  /** The Composer's draft, only when route-order is offered. */
  composerPoints?: readonly { id: string; label: string }[];
  /** How many media the open Story has selected; assign-photos needs one or more. */
  selectionCount?: number;
};

/** One place the Story's selected media may go; `routePointId: null` is the loose pages. */
export type AssignMediaTarget = { routePointId: string | null; label: string };

export type AssignMediaProposal = {
  target: AssignMediaTarget | null;
  alternatives: AssignMediaTarget[];
  unmatched: string | null;
};

type CommandRouteMeta = { unmatched: string | null; model: string };

export type CommandRouteAnswer = CommandRouteMeta & (
  | { intent: "share" | "share-photos-filter"; proposal: ShareIntentProposal }
  | { intent: "route-order"; proposal: RouteOrderIntentProposal }
  | { intent: "assign-photos"; proposal: AssignMediaProposal }
  | { intent: "create-journey"; proposal: { sentence: string } }
  | { intent: "navigate"; proposal: { journeyId: string | null; unmatched: string | null } }
  | { intent: "globe-focus"; proposal: Record<string, never> }
  | { intent: "unsupported"; proposal: null }
);

/** Ordinary command proposals have a deadline; durable journal jobs do not use it. */
export const COMMAND_ROUTE_TIMEOUT_MS = 65_000;

/** A proposal only: nothing is written until the member confirms the card. */
export async function routeCommand(
  text: string,
  context: CommandRouteContext,
  signal?: AbortSignal,
  fetcher: Fetcher = fetch,
): Promise<CommandRouteAnswer> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  try {
    return await new Promise<CommandRouteAnswer>((resolve, reject) => {
      abort = () => {
        reject(new DOMException("Aborted", "AbortError"));
        controller.abort();
      };
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => {
        reject(new JourneyApiError(504, "COMMAND_ROUTE_TIMEOUT", "Command request timed out"));
        controller.abort();
      }, COMMAND_ROUTE_TIMEOUT_MS);
      // Bound the entire promise, including success/error response bodies. A
      // non-cooperative transport cannot strand the caller after cancellation.
      requestJson<CommandRouteAnswer>("/api/intents/route", {
        method: "POST", body: JSON.stringify({ text, context }), signal: controller.signal,
      }, fetcher).then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export async function listShares(
  fetcher: Fetcher = fetch,
): Promise<ShareGrantSummary[]> {
  const payload = await requestJson<{ shares: ShareGrantSummary[] }>(
    "/api/shares",
    { cache: "no-store" },
    fetcher,
  );
  return payload.shares;
}

export async function revokeShare(
  shareId: string,
  fetcher: Fetcher = fetch,
): Promise<void> {
  await requestJson<unknown>(
    `/api/shares/${encodeURIComponent(shareId)}/revoke`,
    { method: "POST" },
    fetcher,
  );
}

export type CreativeCoverStatus = {
  state: "idle" | "queued" | "leased" | "ready" | "failed" | "unavailable";
  recipeId: CreativeCoverRecipeId | null;
  sourceMediaAssetId: string | null;
  derivativeId?: string | null;
};
export function listCreativeCoverRecipes(fetcher: Fetcher = fetch) {
  return requestJson<{ recipes: Array<{ id: CreativeCoverRecipeId; title: string }> }>(
    "/api/cover-reveal/recipes", { cache: "no-store" }, fetcher);
}
export function readCreativeCoverStatus(journeyId: string, fetcher: Fetcher = fetch) {
  return requestJson<CreativeCoverStatus>(`/api/cover-reveal/journeys/${encodeURIComponent(journeyId)}/status`, { cache: "no-store" }, fetcher);
}

export type CreativeCoverClient = {
  readRecipes: () => ReturnType<typeof listCreativeCoverRecipes>;
  readStatus: (journeyId: string) => ReturnType<typeof readCreativeCoverStatus>;
  readDisplay: (journeyId: string) => ReturnType<typeof readCoverRevealDisplay>;
  readSource: (assetId: string) => ReturnType<typeof getPrivateMediaRead>;
};
