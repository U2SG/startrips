import { Hono } from "hono";
import { requireAtlasAccess } from "../authorization/atlas-access";
import {
  applyJourneyRoutePointBatchForAtlas,
  createJourneyForAtlas,
  getJourneyForAtlas,
  getJourneyRoutePointBatchForAtlas,
  JourneyRouteChangedError,
  JourneyRoutePointBatchError,
  JourneyRoutePointIdConflictError,
  listJourneysForAtlas,
  restoreJourneyForAtlas,
  setJourneyCoverForAtlas,
  undoJourneyRoutePointBatchForAtlas,
  updateJourneyForAtlas,
  type JourneyRoutePointBatchInput,
  type JourneyValues,
} from "../repositories/journey-repository";
import { markAutoRoutePriority } from "../routing/auto-route-status";
import { MAX_ROUTE_POINTS, parseRoutePointInput, UUID_PATTERN, validateRoutePoints } from "../routing/route-point-validation";
import { deleteJourneyWithStorage } from "../services/delete-journey";
import { isPersistedCalendarDate } from "../../src/journey/calendarDate";
import { coordinateValue, readJsonObject } from "./json-body";

const LIGHT_EFFECT_IDS = new Set(["rainbow", "aurora", "sunset", "nebula"]);
export const JOURNEY_CACHE_CONTROL = "private, no-store, max-age=0";

type JourneyInput = {
  title?: unknown;
  startedOn?: unknown;
  endedOn?: unknown;
  note?: unknown;
  lightColor?: unknown;
  lightEffect?: unknown;
  revision?: unknown;
  routePoints?: unknown;
};

const ROUTE_POINT_BATCH_OPERATION_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;
const MAX_ROUTE_POINT_BATCH_ATTACHMENTS = 1_000;

function parseRoutePointBatchInput(body: Record<string, unknown>): JourneyRoutePointBatchInput | null {
  const operationId = typeof body.operationId === "string" ? body.operationId.trim() : "";
  const baseRevision = typeof body.baseRevision === "number"
    && Number.isSafeInteger(body.baseRevision)
    && body.baseRevision >= 1
    ? body.baseRevision
    : null;
  if (!ROUTE_POINT_BATCH_OPERATION_PATTERN.test(operationId)
    || baseRevision === null
    || !Array.isArray(body.points)
    // An existing-point-only batch is atomic and receipt-backed when attachments are present.
    || body.points.length > MAX_ROUTE_POINTS
    || !Array.isArray(body.attachments)
    || body.attachments.length < 1
    || body.attachments.length > MAX_ROUTE_POINT_BATCH_ATTACHMENTS) return null;

  const points: JourneyRoutePointBatchInput["points"] = [];
  for (const rawPoint of body.points) {
    if (!rawPoint || typeof rawPoint !== "object") return null;
    const point = rawPoint as Record<string, unknown>;
    if ("sortOrder" in point) return null;
    const candidateId = typeof point.candidateId === "string" ? point.candidateId.trim() : "";
    const parsed = parseRoutePointInput({
      latitude: point.latitude, longitude: point.longitude, label: point.label,
      isStop: point.isStop, occurredAt: point.occurredAt ?? null,
    });
    if (!candidateId || candidateId.length > 128 || !parsed) return null;
    const { latitude, longitude, label, isStop, occurredAt } = parsed;
    points.push({ candidateId, latitude, longitude, label, isStop, occurredAt });
  }
  if (validateRoutePoints(points, true)) return null;

  const attachments: JourneyRoutePointBatchInput["attachments"] = [];
  for (const rawAttachment of body.attachments) {
    if (!rawAttachment || typeof rawAttachment !== "object") return null;
    const attachment = rawAttachment as Record<string, unknown>;
    const assetId = typeof attachment.assetId === "string" && UUID_PATTERN.test(attachment.assetId)
      ? attachment.assetId : undefined;
    const uploadId = typeof attachment.uploadId === "string" && UUID_PATTERN.test(attachment.uploadId)
      ? attachment.uploadId : undefined;
    const routePointId = typeof attachment.routePointId === "string" && UUID_PATTERN.test(attachment.routePointId)
      ? attachment.routePointId : undefined;
    const candidateId = typeof attachment.candidateId === "string" && attachment.candidateId.trim().length > 0
      && attachment.candidateId.trim().length <= 128
      ? attachment.candidateId.trim() : undefined;
    if ((assetId ? 1 : 0) + (uploadId ? 1 : 0) !== 1
      || (routePointId ? 1 : 0) + (candidateId ? 1 : 0) !== 1
      || (attachment.intentionalReuse !== undefined && typeof attachment.intentionalReuse !== "boolean")) return null;
    attachments.push({
      ...(assetId ? { assetId } : {}),
      ...(uploadId ? { uploadId } : {}),
      ...(routePointId ? { routePointId } : {}),
      ...(candidateId ? { candidateId } : {}),
      intentionalReuse: attachment.intentionalReuse === true,
    });
  }
  return { operationId, baseRevision, points, attachments };
}

function routePointBatchOperationId(value: string) {
  return ROUTE_POINT_BATCH_OPERATION_PATTERN.test(value) ? value : null;
}

function routePointBatchErrorResponse(error: unknown) {
  return error instanceof JourneyRoutePointBatchError
    ? { status: error.status, body: { error: error.code, message: error.message } }
    : error instanceof JourneyRouteChangedError
      ? { status: 409 as const, body: { error: "JOURNEY_ROUTE_CHANGED", message: "Journey route changed; reopen it before saving" } }
      : null;
}
export function parseJourneyInput(body: JourneyInput): JourneyValues | null {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const startedOn = typeof body.startedOn === "string" ? body.startedOn.trim() : "";
  const endedOn = body.endedOn === null || body.endedOn === ""
    ? null
    : typeof body.endedOn === "string"
      ? body.endedOn.trim()
      : "invalid";
  const note = typeof body.note === "string" ? body.note.trim() : "";
  const lightColor = typeof body.lightColor === "string"
    ? body.lightColor.trim()
    : "#f4ce73";
  const lightEffect = body.lightEffect === undefined || body.lightEffect === null || body.lightEffect === ""
    ? null
    : typeof body.lightEffect === "string" && LIGHT_EFFECT_IDS.has(body.lightEffect)
      ? body.lightEffect
      : undefined;
  const revision = body.revision === undefined
    ? undefined
    : typeof body.revision === "number"
      && Number.isSafeInteger(body.revision)
      && body.revision >= 1
      ? body.revision
      : null;
  if (
    !title
    || title.length > 80
    || !isPersistedCalendarDate(startedOn)
    || (endedOn !== null && !isPersistedCalendarDate(endedOn))
    || (endedOn !== null && endedOn < startedOn)
    || note.length > 2000
    || !/^#[0-9a-fA-F]{6}$/.test(lightColor)
    || (body.lightEffect !== undefined && lightEffect === undefined)
    || revision === null
    || !Array.isArray(body.routePoints)
    || body.routePoints.length > MAX_ROUTE_POINTS
  ) {
    return null;
  }

  const routePoints: JourneyValues["routePoints"] = [];
  for (const rawPoint of body.routePoints) {
    const point = parseRoutePointInput(rawPoint);
    if (!point) return null;
    routePoints.push(point);
  }
  if (validateRoutePoints(routePoints)) return null;

  return { title, startedOn, endedOn, note, lightColor, lightEffect, revision, routePoints };
}

export const journeyRoutes = new Hono();

journeyRoutes.get("/", async (context) => {
  const { atlas } = await requireAtlasAccess(context.req.raw, "read");
  context.header("Cache-Control", JOURNEY_CACHE_CONTROL);
  return context.json({ journeys: await listJourneysForAtlas(atlas.id) });
});

journeyRoutes.get("/:id", async (context) => {
  const { atlas } = await requireAtlasAccess(context.req.raw, "read");
  context.header("Cache-Control", JOURNEY_CACHE_CONTROL);
  const journey = await getJourneyForAtlas(context.req.param("id"), atlas.id);
  if (!journey) return context.json({ error: "JOURNEY_NOT_FOUND" }, 404);
  return context.json({ journey });
});

journeyRoutes.post("/", async (context) => {
  const { atlas, session } = await requireAtlasAccess(context.req.raw, "create");
  const body = await readJsonObject(() => context.req.json());
  const input = body && parseJourneyInput(body);
  if (!input) {
    return context.json(
      { error: "INVALID_JOURNEY", message: "Invalid journey data" },
      400,
    );
  }
  if (input.revision !== undefined) {
    return context.json(
      { error: "INVALID_JOURNEY", message: "New journeys cannot have a revision" },
      400,
    );
  }
  let journey;
  try {
    journey = await createJourneyForAtlas(atlas.id, session.user.id, input);
  } catch (error) {
    if (error instanceof JourneyRoutePointIdConflictError) {
      return context.json(
        { error: "JOURNEY_ROUTE_POINT_ID_CONFLICT", message: "Route Point id is already in use; reopen the composer and try again" },
        409,
      );
    }
    throw error;
  }
  if (!journey) return context.json({ error: "ATLAS_NOT_FOUND" }, 404);
  return context.json({ journey }, 201);
});

journeyRoutes.patch("/:id", async (context) => {
  const { atlas } = await requireAtlasAccess(context.req.raw, "update");
  const body = await readJsonObject(() => context.req.json());
  const input = body && parseJourneyInput(body);
  if (!input) {
    return context.json(
      { error: "INVALID_JOURNEY", message: "Invalid journey data" },
      400,
    );
  }
  let journey;
  try {
    journey = await updateJourneyForAtlas(context.req.param("id"), atlas.id, input);
  } catch (error) {
    if (error instanceof JourneyRouteChangedError) {
      return context.json(
        { error: "JOURNEY_ROUTE_CHANGED", message: "Journey route changed; reopen it before saving" },
        409,
      );
    }
    throw error;
  }
  if (!journey) return context.json({ error: "JOURNEY_NOT_FOUND" }, 404);
  return context.json({ journey });
});

journeyRoutes.post("/:id/route-point-batches", async (context) => {
  const { atlas } = await requireAtlasAccess(context.req.raw, "update");
  const body = await readJsonObject(() => context.req.json());
  const input = body && parseRoutePointBatchInput(body);
  if (!input) {
    return context.json({ error: "INVALID_ROUTE_POINT_BATCH", message: "Invalid Route Point batch" }, 400);
  }
  try {
    const operation = await applyJourneyRoutePointBatchForAtlas(context.req.param("id"), atlas.id, input);
    if (!operation) return context.json({ error: "JOURNEY_NOT_FOUND" }, 404);
    markAutoRoutePriority([context.req.param("id")]);
    return context.json({ operation }, operation.status === "staged" ? 202 : 200);
  } catch (error) {
    const response = routePointBatchErrorResponse(error);
    if (response) return context.json(response.body, response.status);
    throw error;
  }
});

journeyRoutes.get("/:id/route-point-batches/:operationId", async (context) => {
  const { atlas } = await requireAtlasAccess(context.req.raw, "read");
  const operationId = routePointBatchOperationId(context.req.param("operationId"));
  if (!operationId) return context.json({ error: "INVALID_ROUTE_POINT_BATCH_ID" }, 400);
  const operation = await getJourneyRoutePointBatchForAtlas(context.req.param("id"), atlas.id, operationId);
  if (!operation) return context.json({ error: "ROUTE_POINT_BATCH_NOT_FOUND" }, 404);
  return context.json({ operation });
});

journeyRoutes.post("/:id/route-point-batches/:operationId/undo", async (context) => {
  const { atlas } = await requireAtlasAccess(context.req.raw, "update");
  const operationId = routePointBatchOperationId(context.req.param("operationId"));
  if (!operationId) return context.json({ error: "INVALID_ROUTE_POINT_BATCH_ID" }, 400);
  try {
    const operation = await undoJourneyRoutePointBatchForAtlas(context.req.param("id"), atlas.id, operationId);
    if (!operation) return context.json({ error: "ROUTE_POINT_BATCH_NOT_FOUND" }, 404);
    markAutoRoutePriority([context.req.param("id")]);
    return context.json({ operation });
  } catch (error) {
    const response = routePointBatchErrorResponse(error);
    if (response) return context.json(response.body, response.status);
    throw error;
  }
});

journeyRoutes.delete("/:id", async (context) => {
  const { atlas } = await requireAtlasAccess(context.req.raw, "delete");
  const journey = await deleteJourneyWithStorage(context.req.param("id"), atlas.id);
  if (!journey) return context.json({ error: "JOURNEY_NOT_FOUND" }, 404);
  return context.body(null, 204);
});

journeyRoutes.post("/:id/restore", async (context) => {
  const { atlas } = await requireAtlasAccess(context.req.raw, "delete");
  const journey = await restoreJourneyForAtlas(context.req.param("id"), atlas.id);
  if (!journey) return context.json({ error: "JOURNEY_NOT_FOUND" }, 404);
  return context.json({ journey });
});

// #14: set or clear the journey's explicit cover media. A dedicated lightweight
// endpoint avoids overwriting any other journey field through the full update.
// An omitted `coverMediaAssetId` clears the cover, so an unusable body has to
// be refused before that reading applies: a string or an array body used to
// yield `undefined` here and clear the cover the caller never asked about.
journeyRoutes.patch("/:id/cover", async (context) => {
  const { atlas } = await requireAtlasAccess(context.req.raw, "update");
  const body = await readJsonObject(() => context.req.json());
  const coverMediaAssetId = !body
    ? "invalid"
    : body.coverMediaAssetId === null || body.coverMediaAssetId === undefined
      ? null
      : typeof body.coverMediaAssetId === "string"
        && UUID_PATTERN.test(body.coverMediaAssetId)
        ? body.coverMediaAssetId
        : "invalid";
  if (coverMediaAssetId === "invalid") {
    return context.json(
      { error: "INVALID_COVER", message: "Invalid cover media asset" },
      400,
    );
  }
  const journey = await setJourneyCoverForAtlas(
    context.req.param("id"),
    atlas.id,
    coverMediaAssetId,
  );
  if (!journey) return context.json({ error: "JOURNEY_NOT_FOUND" }, 404);
  return context.json({ journey });
});
