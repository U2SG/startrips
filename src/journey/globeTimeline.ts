// #21 Rewind — normalize journey/point timestamps into a temporal cursor.
//
// All time math is pure and unit-tested; the globe receives normalized
// progress values (0 = future/invisible, 0..1 = being revealed, 1 = visited)
// and never parses dates itself.

import type { Journey, RoutePoint } from "./types";

export type JourneyTimelineEntry = {
  journeyId: string;
  /** Normalized timestamp in [0, 1] over the full timeline. */
  started: number;
  /** Normalized timestamp in [0, 1]. */
  ended: number;
  /** Points with their own normalized reveal time. */
  points: Array<{
    pointIndex: number;
    /** Point's own timestamp in [0, 1]. */
    at: number;
    /** True when the point carried an explicit occurredAt. */
    explicit: boolean;
  }>;
};

/**
 * Build the global journey timeline. The cursor domain is [0, 1]: 0 is
 * before every dated journey, 1 is "now" (the latest dated moment).
 *
 * The normalization span covers EVERY time that participates in reveal —
 * startedOn, endedOn, and route-point occurredAt — so no value ever
 * normalizes beyond [0, 1] (review P2: a single journey with a 10-day range
 * previously clamped its endedOn/occurredAt points outside the domain).
 *
 * Point timestamps resolve to the finest available data:
 * - occurredAt when present;
 * - otherwise evenly interpolated across the journey's date range by index;
 * - a single-date journey reveals all its points at that date.
 */
export function buildJourneyTimeline(journeys: readonly Journey[]): {
  entries: JourneyTimelineEntry[];
  /** Earliest absolute ms across all dated journeys and their points. */
  minTime: number;
  /** Latest absolute ms across all dated journeys and their points. */
  maxTime: number;
  /** Journeys with no usable date (shown only at the final state). */
  undated: Journey[];
} {
  const dated = journeys.filter((journey) => journey.startedOn);
  const undated = journeys.filter((journey) => !journey.startedOn);

  // Collect every time that participates in reveal, then normalize over the
  // union so started/ended/occurredAt all land inside [0, 1].
  const resolvedByJourney = dated.map((journey) => ({
    journey,
    points: resolveRoutePointTimes(journey),
  }));
  const allTimes: number[] = [];
  for (const { journey, points } of resolvedByJourney) {
    const startedMs = Date.parse(journey.startedOn);
    if (Number.isFinite(startedMs)) allTimes.push(startedMs);
    if (journey.endedOn) {
      const endedMs = Date.parse(journey.endedOn);
      if (Number.isFinite(endedMs)) allTimes.push(endedMs);
    }
    for (const point of points) {
      if (Number.isFinite(point.timeMs)) allTimes.push(point.timeMs);
    }
  }
  if (allTimes.length === 0) {
    return { entries: [], minTime: 0, maxTime: 1, undated };
  }
  const minTime = Math.min(...allTimes);
  const maxTime = Math.max(...allTimes);
  const span = Math.max(1, maxTime - minTime);

  const normalize = (timeMs: number) => (timeMs - minTime) / span;

  const entries: JourneyTimelineEntry[] = resolvedByJourney.map(({ journey, points }) => {
    const started = normalize(Date.parse(journey.startedOn));
    const ended = journey.endedOn
      ? normalize(Date.parse(journey.endedOn))
      : started;
    const normalizedPoints = points.map((point) => ({
      pointIndex: point.index,
      at: normalize(point.timeMs),
      explicit: point.explicit,
    }));
    return { journeyId: journey.id, started, ended, points: normalizedPoints };
  });

  entries.sort((left, right) => left.started - right.started);
  return { entries, minTime, maxTime, undated };
}

type ResolvedPointTime = {
  index: number;
  timeMs: number;
  explicit: boolean;
};

export function resolveRoutePointTimes(journey: Journey): ResolvedPointTime[] {
  const points = journey.routePoints;
  if (points.length === 0) return [];

  // Explicit occurredAt wins for each point.
  const explicit = points.map((point, index) => {
    const timeMs = point.occurredAt ? Date.parse(point.occurredAt) : Number.NaN;
    return {
      index,
      timeMs: Number.isFinite(timeMs) ? timeMs : Number.NaN,
      explicit: Number.isFinite(timeMs),
    };
  });

  const explicitCount = explicit.filter((point) => point.explicit).length;
  if (explicitCount === points.length) return explicit;

  // Interpolate points without explicit times across the journey range.
  const startedMs = Date.parse(journey.startedOn);
  const endedMs = journey.endedOn
    ? Date.parse(journey.endedOn)
    : startedMs;
  const rangeMs = Math.max(0, Number.isFinite(endedMs) ? endedMs - startedMs : 0);

  return explicit.map((point) => {
    if (point.explicit) return point;
    const fraction = points.length > 1 ? point.index / (points.length - 1) : 1;
    return {
      index: point.index,
      timeMs: Number.isFinite(startedMs)
        ? startedMs + rangeMs * fraction
        : Number.NaN,
      explicit: false,
    };
  });
}

/**
 * Temporal progress of one point at the given cursor (0..1):
 * 0 = future (invisible), 0..1 = currently being revealed, 1 = visited.
 */
export function getTemporalProgress(
  pointAt: number,
  cursor: number,
  revealWindow = 0.015,
): number {
  if (cursor >= pointAt) return 1;
  if (cursor + revealWindow <= pointAt) return 0;
  return (cursor + revealWindow - pointAt) / revealWindow;
}

/**
 * Temporal progress of one journey (its route reveals from started to ended).
 */
export function getJourneyTemporalProgress(
  entry: Pick<JourneyTimelineEntry, "started" | "ended">,
  cursor: number,
): number {
  if (cursor >= entry.ended) return 1;
  if (cursor <= entry.started) return 0;
  const span = Math.max(Number.EPSILON, entry.ended - entry.started);
  return Math.min(1, (cursor - entry.started) / span);
}

/**
 * Auto-play cursor positions: the sequence of moments at which anything
 * changes (each journey start/end and each explicit point time), plus the
 * final "now". Used to scrub the cursor deterministically.
 */
export function timelineCursorStops(
  entries: readonly JourneyTimelineEntry[],
  maxStops = 512,
): number[] {
  if (maxStops < 1) return [];
  const stops = new Set<number>();
  for (const entry of entries) {
    stops.add(entry.started);
    stops.add(entry.ended);
    for (const point of entry.points) stops.add(point.at);
  }
  const sorted = [...stops].filter((value) => value >= 0 && value <= 1).sort(
    (left, right) => left - right,
  );
  return thinTimelineStops(sorted, maxStops);
}

export function thinTimelineStops(sorted: number[], maxStops = 512): number[] {
  if (maxStops < 1) return [];
  if (sorted.length <= maxStops) return sorted;
  // Thin densely-clustered stops to the budget, keeping the endpoints.
  const stride = Math.ceil(sorted.length / maxStops);
  const thinned = sorted.filter((_, index) => index % stride === 0);
  if (thinned.at(-1) !== sorted.at(-1)) {
    // A stride that divides the count exactly leaves no extra endpoint slot.
    if (thinned.length === maxStops) thinned.pop();
    thinned.push(sorted.at(-1)!);
  }
  return thinned;
}

/** A short trip in a long Atlas must not light or activate future points
 * months early. Use the full event set, before thinning playback stops. */
export function pointRevealWindows(stops: readonly number[]) {
  return new Map(stops.map((at, index) => [
    at, index === 0 ? 0 : Math.min(0.015, (at - stops[index - 1]) / 4),
  ]));
}

/** Replay and the forward shortcut both visit the first strictly later stop. */
export function nextTimelineStop(stops: readonly number[], cursor: number) {
  return stops.find((stop) => stop > cursor);
}

/**
 * Give half the track to calendar time and half to the ordered replay moments.
 * This opens dense clusters without dropping any dates inside a long gap.
 * Only display and hit testing cross this boundary. Stops are the sorted,
 * unique cursor values returned by timelineCursorStops.
 */
export function timelineScale(stops: readonly number[]) {
  const positions = stops.length < 3 || stops[0] !== 0 || stops.at(-1) !== 1
    ? stops
    : stops.map((stop, index) => (stop + index / (stops.length - 1)) / 2);

  const project = (value: number, from: readonly number[], to: readonly number[], hitRadius = 0) => {
    if (positions === stops || value <= 0 || value >= 1) return value;
    let left = 0;
    let right = from.length - 1;
    while (right - left > 1) {
      const middle = (left + right) >>> 1;
      if (from[middle] <= value) left = middle;
      else right = middle;
    }
    const span = from[right] - from[left];
    if (value === from[left]) return to[left];
    // A pointer just before a mark can otherwise select a different journey.
    // Compress the edge of the interval into the space next to the hit area,
    // so crossing its boundary never skips dates or jumps the thumb.
    const reach = Math.min(hitRadius * 2, span / 2);
    let offset = value - from[left];
    if (offset < reach) offset = Math.max(0, 2 * offset - reach);
    else if (span - offset < reach) offset = Math.min(span, 2 * offset - span + reach);
    if (offset === span) return to[right];
    const fraction = offset / span;
    return to[left] + fraction * (to[right] - to[left]);
  };
  return {
    positions,
    positionAt: (cursor: number) => project(cursor, stops, positions),
    cursorAt: (position: number) => project(position, positions, stops),
    pointerAt: (position: number, width: number) => project(position, positions, stops, 3 / width),
  };
}

export type JourneyTimelineSelection = {
  journeyId: string;
  pointIndex: number | null;
  cursor: number;
};

/**
 * Resolve one authoritative playback selection from the global cursor.
 *
 * The latest journey that has begun owns the cursor; inside that journey the
 * latest reached point owns the globe target. Before the first dated journey,
 * the first journey/point is used so the player never falls back to a stale
 * independently-selected card.
 */
export function resolveJourneyTimelineSelection(
  entries: readonly JourneyTimelineEntry[],
  cursor: number,
  preferredJourneyId: string | null = null,
): JourneyTimelineSelection | null {
  if (entries.length === 0) return null;
  const clamped = Math.min(1, Math.max(0, cursor));
  const epsilon = 1e-9;
  const preferredEntry = preferredJourneyId
    ? entries.find((candidate) => candidate.journeyId === preferredJourneyId) ?? null
    : null;
  let entry = preferredEntry ?? entries[0];
  if (!preferredEntry) {
    for (const candidate of entries) {
      if (candidate.started <= clamped + epsilon) entry = candidate;
      else break;
    }
  }

  let earliestPoint = entry.points[0] ?? null;
  let reachedPoint: JourneyTimelineEntry["points"][number] | null = null;
  for (const point of entry.points) {
    if (!earliestPoint || point.at < earliestPoint.at) earliestPoint = point;
    if (point.at > clamped + epsilon) continue;
    if (
      !reachedPoint
      || point.at > reachedPoint.at + epsilon
      || (Math.abs(point.at - reachedPoint.at) <= epsilon && point.pointIndex > reachedPoint.pointIndex)
    ) {
      reachedPoint = point;
    }
  }
  const pointIndex = (reachedPoint ?? earliestPoint)?.pointIndex ?? null;
  return { journeyId: entry.journeyId, pointIndex, cursor: clamped };
}

/** Cursor anchor used by chip/picker journey selection. */
export function cursorForJourney(
  entries: readonly JourneyTimelineEntry[],
  journeyId: string,
): number | null {
  const entry = entries.find((candidate) => candidate.journeyId === journeyId);
  if (!entry) return null;
  const latestPoint = entry.points.reduce<number | null>(
    (latest, point) => latest === null || point.at > latest ? point.at : latest,
    null,
  );
  return Math.min(1, Math.max(0, latestPoint ?? entry.ended ?? entry.started));
}
