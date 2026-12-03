import type { journeyRoutePoints } from "../db/app-schema";

export const MAX_ROUTE_POINTS = 64;
export const MAX_ROUTE_POINT_LABEL_LENGTH = 120;
export const MAX_ROUTE_POINT_REGION_CONTEXT_LENGTH = 120;
const MAX_ROUTE_POINT_NOTE_LENGTH = 2000;
const ROUTE_POINT_PLACE_ROLES = new Set(["accommodation", "attraction", "transport", "pure-transit", "activity"]);
const ROUTE_POINT_OVERVIEW_VISIBILITIES = new Set(["auto", "main", "detail"]);
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RoutePointValues = Pick<
  typeof journeyRoutePoints.$inferInsert,
  "id" | "latitude" | "longitude" | "label" | "isStop" | "occurredAt" | "note" |
  "regionContext" | "placeRole" | "overviewVisibility" | "stayAnchorRoutePointId"
>;

export function hasValidRoutePointCoordinates({ latitude, longitude }: { latitude: number; longitude: number }) {
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90
    && Number.isFinite(longitude) && Math.abs(longitude) <= 180;
}

function coordinateValue(value: unknown) {
  if (typeof value === "number" || (typeof value === "string" && value.trim())) return Number(value);
  return Number.NaN;
}

/** Decode JSON without losing the distinction between omitted and cleared fields. */
export function parseRoutePointInput(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const point = raw as Record<string, unknown>;
  const { id, note, regionContext, placeRole, overviewVisibility, stayAnchorRoutePointId, occurredAt } = point;
  if ((id !== undefined && typeof id !== "string")
    || (occurredAt !== null && typeof occurredAt !== "string")
    || (note != null && typeof note !== "string")
    || (regionContext != null && typeof regionContext !== "string")
    || (placeRole != null && typeof placeRole !== "string")
    || (overviewVisibility != null && typeof overviewVisibility !== "string")
    || (stayAnchorRoutePointId != null && typeof stayAnchorRoutePointId !== "string")) return null;
  return {
    id: id?.toLowerCase(),
    latitude: coordinateValue(point.latitude),
    longitude: coordinateValue(point.longitude),
    label: typeof point.label === "string" ? point.label.trim() : "",
    isStop: point.isStop === true,
    occurredAt: occurredAt ? new Date(occurredAt) : null,
    note: typeof note === "string" ? (note.trim() ? note : null) : note,
    regionContext: typeof regionContext === "string" ? regionContext.trim() || null : regionContext,
    placeRole: placeRole === "" ? null : placeRole,
    overviewVisibility: overviewVisibility === "" ? null : overviewVisibility,
    stayAnchorRoutePointId: stayAnchorRoutePointId === "" ? null : stayAnchorRoutePointId?.toLowerCase() ?? stayAnchorRoutePointId,
  };
}

/** Validate the full resulting route in persisted sort order. Undated points do not reset chronology. */
export function validateRoutePoints(points: readonly RoutePointValues[], allowEmpty = false) {
  if (points.length > MAX_ROUTE_POINTS || (!allowEmpty && points.length === 0)) return "count";
  let previousOccurredAt = -Infinity;
  let previousStopId: string | undefined;
  const ids = new Set<string>();
  for (const [index, point] of points.entries()) {
    const { id, label = "", isStop, note, regionContext, placeRole, overviewVisibility, stayAnchorRoutePointId } = point;
    if ((id !== undefined && (!UUID_PATTERN.test(id) || ids.has(id.toLowerCase())))
      || !hasValidRoutePointCoordinates(point)
      || label.length > MAX_ROUTE_POINT_LABEL_LENGTH
      || (isStop && !label.trim())
      || (note != null && note.length > MAX_ROUTE_POINT_NOTE_LENGTH)
      || (regionContext != null && regionContext.length > MAX_ROUTE_POINT_REGION_CONTEXT_LENGTH)
      || (placeRole != null && !ROUTE_POINT_PLACE_ROLES.has(placeRole))
      || (overviewVisibility != null && !ROUTE_POINT_OVERVIEW_VISIBILITIES.has(overviewVisibility))) return "point";
    if (id) ids.add(id.toLowerCase());
    if (point.occurredAt != null) {
      const occurredAt = point.occurredAt.valueOf();
      if (!Number.isFinite(occurredAt)) return "point";
      if (occurredAt < previousOccurredAt) return "order";
      previousOccurredAt = occurredAt;
    }
    if (stayAnchorRoutePointId != null) {
      // A child can belong only to the nearest Stop on either side.
      const nextStopId = points.slice(index + 1).find(candidate => candidate.isStop)?.id;
      const anchorId = stayAnchorRoutePointId.toLowerCase();
      if (isStop || !UUID_PATTERN.test(anchorId)
        || (anchorId !== previousStopId && anchorId !== nextStopId?.toLowerCase())) return "stay-anchor";
    }
    if (isStop) previousStopId = id?.toLowerCase();
  }
  return null;
}
