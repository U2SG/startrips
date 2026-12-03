// ST-115 Route Point batch integration coverage
import { randomUUID } from "node:crypto";
import { count, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  atlases,
  journeys,
  journeyRoutePointBatchOperations,
  journeyRoutePoints,
  mediaAssets,
  mediaUploads,
} from "../db/app-schema";
import { db, pool } from "../db/client";
import {
  applyJourneyRoutePointBatchForAtlas,
  createJourneyForAtlas,
  getJourneyForAtlas,
  getJourneyRoutePointBatchForAtlas,
  JourneyRouteChangedError,
  JourneyRoutePointBatchError,
  undoJourneyRoutePointBatchForAtlas,
  updateJourneyForAtlas,
} from "../repositories/journey-repository";
import { parseJourneyInput } from "../routes/journeys";
import { writeRouteSegment } from "../repositories/route-segment-repository";
import { moveJourneyMediaForAtlas, undoJourneyMediaMoveForAtlas } from "../services/journey-media";
import { routeSegmentSourceKey } from "../../src/journey/journeyModel";
import { buildRoutePointBatchApplyBody, canAutoOrganizeRoutePointBatch, createRoutePointBatchDraft,
  editRoutePointBatchDraft, shouldAutoSubmitRoutePointBatch } from "../../src/journey/routePointBatchDraft";
import type { MediaPlacementProposalPlan, MediaPlacementReadResult } from "../../src/journey/mediaPlacement";
import type { Journey } from "../../src/journey/types";

const atlasIds: string[] = [];
let atlasA = "";
let atlasB = "";

const baseJourney = {
  title: "Route batch",
  startedOn: "2026-09-01",
  endedOn: "2026-09-03",
  note: "private",
  lightColor: "#6c8fb7",
  routePoints: [
    { latitude: 22.543096, longitude: 114.057865, label: "Shenzhen", isStop: true,
      occurredAt: new Date("2026-09-01T00:00:00Z") },
    { latitude: 22.3193, longitude: 114.1694, label: "Hong Kong", isStop: true,
      occurredAt: new Date("2026-09-02T00:00:00Z") },
  ],
};

beforeAll(async () => {
  const rows = await db.insert(atlases).values([
    { organizationId: `st115-a-${randomUUID()}`, title: "ST115 A" },
    { organizationId: `st115-b-${randomUUID()}`, title: "ST115 B" },
  ]).returning({ id: atlases.id });
  [atlasA, atlasB] = rows.map((row) => row.id);
  atlasIds.push(atlasA, atlasB);
});

afterAll(async () => {
  if (atlasIds.length) await db.delete(atlases).where(inArray(atlases.id, atlasIds));
  await pool.end();
});

async function journey(atlasId: string, title: string) {
  const result = await createJourneyForAtlas(atlasId, `user-${atlasId}`, {
    ...baseJourney,
    title,
  });
  if (!result) throw new Error("Journey fixture was not created");
  return result;
}

/** Server records carry Date instances; Story receives serialized owner JSON.
 * Keep real Journey/Route Point identities and revision while constructing
 * the exact browser-facing contract used by the upload draft. */
function asStoryJourney(record: Awaited<ReturnType<typeof journey>>): Journey {
  return {
    id: record.id, atlasId: record.atlasId, title: record.title,
    startedOn: "2026-09-01", endedOn: null, note: "", lightColor: "#6c8fb7",
    revision: record.revision, createdByUserId: `user-${record.atlasId}`,
    createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z",
    media: [],
    routePoints: record.routePoints.map((point) => ({
      id: point.id, journeyId: record.id, sortOrder: point.sortOrder,
      latitude: point.latitude, longitude: point.longitude, label: point.label,
      isStop: point.isStop, occurredAt: point.occurredAt?.toISOString() ?? null,
      createdAt: point.createdAt.toISOString(),
    })),
  };
}

async function asset(options: {
  journeyId: string;
  routePointId?: string | null;
  sortOrder?: number;
  hash?: string | null;
  verified?: boolean;
  fileName?: string;
}) {
  const [result] = await db.insert(mediaAssets).values({
    journeyId: options.journeyId,
    routePointId: options.routePointId ?? null,
    storageDriver: "test",
    storageKey: `st115/${randomUUID()}`,
    fileName: options.fileName ?? "batch.jpg",
    mimeType: "image/jpeg",
    bytes: 128,
    contentHash: options.hash ?? null,
    contentHashVerified: options.verified ?? false,
    sortOrder: options.sortOrder ?? 0,
    uploadedByUserId: "st115-user",
  }).returning();
  return result;
}

async function upload(journeyId: string, status: string) {
  const [result] = await db.insert(mediaUploads).values({
    atlasId: atlasA,
    journeyId,
    routePointId: null,
    storageDriver: "test",
    storageKey: `st115-upload/${randomUUID()}`,
    providerUploadId: randomUUID(),
    fileName: "pending.jpg",
    mimeType: "image/jpeg",
    bytes: 128,
    partSize: 128,
    partCount: 1,
    status,
    createdByUserId: "st115-user",
  }).returning();
  return result;
}

function batch(
  operationId: string,
  baseRevision: number,
  attachment: { assetId?: string; uploadId?: string; intentionalReuse?: boolean },
  candidateId = "new-stop",
) {
  return {
    operationId,
    baseRevision,
    points: [{
      candidateId,
      latitude: 22.2855,
      longitude: 114.1577,
      label: "Batch stop",
      isStop: true,
      occurredAt: new Date("2026-09-03T00:00:00Z"),
    }],
    attachments: [{ intentionalReuse: false, ...attachment, candidateId }],
  };
}

describe("Route Point batch apply and undo", () => {
  it.each([
    { name: "before the stored tail", times: ["2026-09-01"], accepted: false },
    { name: "before the stored tail after an undated point", times: [null, "2026-09-01"], accepted: false },
    { name: "descending within the batch", times: ["2026-09-03", "2026-09-02"], accepted: false },
    { name: "equal to the stored tail after an undated point", times: [null, "2026-09-02"], accepted: true },
    { name: "ascending", times: ["2026-09-02", "2026-09-03"], accepted: true },
  ])("validates the combined chronology for $name", async ({ times, accepted }) => {
    const owned = await journey(atlasA, "Batch chronology");
    const assets = await Promise.all(times.map(() => asset({ journeyId: owned.id })));
    const base = batch("chronology", owned.revision, { assetId: assets[0].id });
    const apply = applyJourneyRoutePointBatchForAtlas(owned.id, atlasA, {
      ...base,
      points: times.map((time, index) => ({
        ...base.points[0], candidateId: `candidate-${index}`, occurredAt: time ? new Date(time) : null,
      })),
      attachments: assets.map((media, index) => ({
        candidateId: `candidate-${index}`, assetId: media.id, intentionalReuse: false,
      })),
    });
    if (accepted) {
      await expect(apply).resolves.toMatchObject({ status: "applied" });
    } else {
      await expect(apply).rejects.toMatchObject({ status: 400, code: "INVALID_ROUTE_POINT_BATCH" });
      expect(await getJourneyRoutePointBatchForAtlas(owned.id, atlasA, base.operationId)).toBeUndefined();
    }
    const stored = (await getJourneyForAtlas(owned.id, atlasA))!;
    expect(stored.routePoints).toHaveLength(owned.routePoints.length + (accepted ? times.length : 0));
    expect(parseJourneyInput(JSON.parse(JSON.stringify(stored)))).not.toBeNull();
  });

  it("validates revision/scope, replays lost responses, and stages incomplete uploads", async () => {
    const owned = await journey(atlasA, "Guard and replay");
    const foreign = await journey(atlasB, "Foreign");
    const localAsset = await asset({ journeyId: owned.id });
    const foreignAsset = await asset({ journeyId: foreign.id });

    await expect(applyJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      batch("stale", owned.revision + 1, { assetId: localAsset.id }),
    )).rejects.toBeInstanceOf(JourneyRouteChangedError);

    await expect(applyJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      batch("foreign", owned.revision, { assetId: foreignAsset.id }),
    )).rejects.toMatchObject({
      status: 404,
      code: "ROUTE_POINT_BATCH_MEDIA_NOT_FOUND",
    } satisfies Partial<JourneyRoutePointBatchError>);

    const request = batch("lost-response", owned.revision, { assetId: localAsset.id });
    const applied = await applyJourneyRoutePointBatchForAtlas(owned.id, atlasA, request);
    expect(applied).toMatchObject({ status: "applied", outcome: { status: "applied", mounted: true } });
    const replay = await applyJourneyRoutePointBatchForAtlas(owned.id, atlasA, request);
    expect(replay?.receipt).toEqual(applied?.receipt);
    expect(replay?.appliedRevision).toBe(applied?.appliedRevision);

    await expect(applyJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      { ...request, points: [{ ...request.points[0], latitude: 22.29 }] },
    )).rejects.toMatchObject({ status: 409, code: "ROUTE_POINT_BATCH_ID_REUSED" });

    const [pointCount] = await db.select({ value: count() })
      .from(journeyRoutePoints)
      .where(eq(journeyRoutePoints.journeyId, owned.id));
    expect(pointCount.value).toBe(3);

    const stagedJourney = await journey(atlasA, "Staged uploads");
    const preserved = await asset({
      journeyId: stagedJourney.id,
      routePointId: stagedJourney.routePoints[0].id,
    });
    const pending = await upload(stagedJourney.id, "initiated");
    const failed = await upload(stagedJourney.id, "aborted");
    const staged = await applyJourneyRoutePointBatchForAtlas(
      stagedJourney.id,
      atlasA,
      batch("pending-upload", stagedJourney.revision, { uploadId: pending.id }, "pending-point"),
    );
    expect(staged).toMatchObject({
      status: "staged",
      outcome: { status: "staged", mounted: false },
    });
    const partial = await applyJourneyRoutePointBatchForAtlas(
      stagedJourney.id,
      atlasA,
      batch("failed-upload", stagedJourney.revision, { uploadId: failed.id }, "failed-point"),
    );
    expect(partial).toMatchObject({
      status: "staged",
      outcome: { status: "partial", mounted: false },
    });
    const [stillThere] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, preserved.id));
    expect(stillThere.routePointId).toBe(stagedJourney.routePoints[0].id);
    const [stagedPointCount] = await db.select({ value: count() })
      .from(journeyRoutePoints)
      .where(eq(journeyRoutePoints.journeyId, stagedJourney.id));
    expect(stagedPointCount.value).toBe(2);
  });

  it("atomically handles existing-point-only batches with replay, readback and undo", async () => {
    const owned = await journey(atlasA, "Move-only batch");
    const first = await asset({ journeyId: owned.id, sortOrder: 0 });
    const second = await asset({ journeyId: owned.id, sortOrder: 1 });
    const targetOne = owned.routePoints[0].id;
    const targetTwo = owned.routePoints[1].id;
    const request = {
      operationId: "move-only-receipt", baseRevision: owned.revision, points: [],
      attachments: [
        { assetId: first.id, routePointId: targetOne, intentionalReuse: false },
        { assetId: second.id, routePointId: targetTwo, intentionalReuse: false },
      ],
    };
    // A bad second target must fail the whole transaction; the first attachment is never committed.
    await expect(applyJourneyRoutePointBatchForAtlas(owned.id, atlasA, {
      ...request, attachments: [request.attachments[0], { ...request.attachments[1], assetId: randomUUID() }],
    })).rejects.toMatchObject({ code: "ROUTE_POINT_BATCH_MEDIA_NOT_FOUND" });
    const afterFailed = await getJourneyForAtlas(owned.id, atlasA);
    expect(afterFailed?.media.map(({ routePointId }) => routePointId)).toEqual([null, null]);
    expect(afterFailed?.revision).toBe(owned.revision);

    const applied = await applyJourneyRoutePointBatchForAtlas(owned.id, atlasA, request);
    expect(applied).toMatchObject({ status: "applied", receipt: { createdPoints: [], placements: [
      { assetId: first.id, targetRoutePointId: targetOne, previousRoutePointId: null },
      { assetId: second.id, targetRoutePointId: targetTwo, previousRoutePointId: null },
    ] } });
    const readback = await getJourneyRoutePointBatchForAtlas(owned.id, atlasA, request.operationId);
    const replay = await applyJourneyRoutePointBatchForAtlas(owned.id, atlasA, request);
    expect(readback?.receipt).toEqual(applied?.receipt);
    expect(replay?.receipt).toEqual(applied?.receipt);
    expect((await getJourneyForAtlas(owned.id, atlasA))?.routePoints).toHaveLength(2);
    expect((await getJourneyForAtlas(owned.id, atlasA))?.media.map(({ routePointId }) => routePointId))
      .toEqual([targetOne, targetTwo]);
    const undone = await undoJourneyRoutePointBatchForAtlas(owned.id, atlasA, request.operationId);
    expect(undone?.status).toBe("undone");
    expect((await getJourneyRoutePointBatchForAtlas(owned.id, atlasA, request.operationId))?.status).toBe("undone");
    expect((await getJourneyForAtlas(owned.id, atlasA))?.media.map(({ routePointId }) => routePointId))
      .toEqual([null, null]);
  });
  it("connects the standard Story upload proposal to manual and authorized auto receipts", async () => {
    const owner = await journey(atlasA, "Story upload and review");
    const storyOwner = asStoryJourney(owner);
    const first = await asset({ journeyId: owner.id, sortOrder: 0 });
    const second = await asset({ journeyId: owner.id, sortOrder: 1 });
    const noGps = await asset({ journeyId: owner.id, sortOrder: 2 });
    const proposal: MediaPlacementProposalPlan = {
      algorithmVersion: "route-point-proposal-v1",
      scope: { batchId: "story-manual", journeyId: owner.id, routeRevision: owner.revision },
      matchExisting: [{ kind: "match-existing", journeyId: owner.id,
        routePointId: owner.routePoints[0].id, fileIndexes: [0],
        basis: { reason: "existing-route-point-evidence", evidence: ["gps"], uncertainty: [] } }],
      suggestNew: [{ kind: "suggest-new", candidateId: "new:one", fileIndexes: [1],
        representative: { fileIndex: 1, latitude: 25.03, longitude: 121.56 },
        basis: { reason: "spatiotemporal-cluster", evidence: ["gps", "time"], uncertainty: [] } }],
      pendingConfirmation: [{ kind: "pending-confirmation", fileIndexes: [2],
        basis: { reason: "missing-coordinate-evidence", evidence: [], uncertainty: ["unknown-location"] } }],
    };
    const reads: MediaPlacementReadResult[] = [
      { status: "signal", signal: { latitude: 22.54, longitude: 114.06, spatialSource: "exif",
        spatialGranularity: "coordinate", accuracyMeters: 12,
        capturedAt: "2026-09-01T10:00:00+08:00", timezoneState: "offset-known" } },
      { status: "signal", signal: { latitude: 25.03, longitude: 121.56, spatialSource: "exif",
        spatialGranularity: "coordinate", accuracyMeters: 15,
        capturedAt: "2026-09-02T10:00:00+08:00", timezoneState: "offset-known" } },
      { status: "no-evidence" },
    ];
    const draft = createRoutePointBatchDraft(proposal, storyOwner, reads, 3);
    expect(draft.groups.flatMap((group) => group.fileIndexes).sort()).toEqual([0, 1, 2]);
    expect(draft.autoOrganize).toBe(false);
    const optedButUnsafe = editRoutePointBatchDraft(draft, { type: "auto-organize", enabled: true }, storyOwner);
    expect(shouldAutoSubmitRoutePointBatch(optedButUnsafe, { type: "auto-organize", enabled: true })).toBe(false);
    const edited = editRoutePointBatchDraft(draft, { type: "rename", id: "new:one", value: "台北已核实" }, storyOwner);
    const request = buildRoutePointBatchApplyBody(edited, [first.id, second.id, noGps.id], "story-manual");
    expect(request?.attachments.map(({ assetId }) => assetId)).toEqual([first.id, second.id]);
    if (!request) throw new Error("Story manual batch request missing");
    const applied = await applyJourneyRoutePointBatchForAtlas(owner.id, atlasA, {
      ...request, points: request.points.map((point) => ({ ...point, occurredAt: point.occurredAt ? new Date(point.occurredAt) : null })),
    });
    expect(applied?.status).toBe("applied");
    expect((await getJourneyRoutePointBatchForAtlas(owner.id, atlasA, request.operationId))?.receipt)
      .toEqual(applied?.receipt);
    const after = await getJourneyForAtlas(owner.id, atlasA);
    expect(after?.routePoints).toHaveLength(owner.routePoints.length + 1);
    expect(after?.media.find((media) => media.id === noGps.id)?.routePointId).toBeNull();
    expect((await undoJourneyRoutePointBatchForAtlas(owner.id, atlasA, request.operationId))?.status).toBe("undone");
    expect((await getJourneyForAtlas(owner.id, atlasA))?.routePoints).toHaveLength(owner.routePoints.length);

    const automatic = await journey(atlasA, "Story authorized auto");
    const storyAutomatic = asStoryJourney(automatic);
    const autoA = await asset({ journeyId: automatic.id, sortOrder: 0 });
    const autoB = await asset({ journeyId: automatic.id, sortOrder: 1 });
    const safePlan: MediaPlacementProposalPlan = {
      ...proposal, scope: { batchId: "story-auto", journeyId: automatic.id, routeRevision: automatic.revision },
      matchExisting: [{ ...proposal.matchExisting[0], journeyId: automatic.id, routePointId: automatic.routePoints[0].id }],
      pendingConfirmation: [],
    };
    const safeDraft = createRoutePointBatchDraft(safePlan, storyAutomatic, reads.slice(0, 2), 2);
    expect(canAutoOrganizeRoutePointBatch(safeDraft)).toBe(false);
    const opted = editRoutePointBatchDraft(safeDraft, { type: "auto-organize", enabled: true }, storyAutomatic);
    expect(shouldAutoSubmitRoutePointBatch(opted, { type: "auto-organize", enabled: true })).toBe(true);
    const autoRequest = buildRoutePointBatchApplyBody(opted, [autoA.id, autoB.id], "story-auto");
    if (!autoRequest) throw new Error("Story authorized auto request missing");
    const autoApplied = await applyJourneyRoutePointBatchForAtlas(automatic.id, atlasA, {
      ...autoRequest, points: autoRequest.points.map((point) => ({ ...point,
        occurredAt: point.occurredAt ? new Date(point.occurredAt) : null })),
    });
    expect(autoApplied?.status).toBe("applied");
    expect((await getJourneyRoutePointBatchForAtlas(automatic.id, atlasA, "story-auto"))?.receipt)
      .toEqual(autoApplied?.receipt);
    expect((await undoJourneyRoutePointBatchForAtlas(automatic.id, atlasA, "story-auto"))?.status).toBe("undone");
  });
  it("uses verified identity and remains compatible with the canonical Journey update", async () => {
    const owned = await journey(atlasA, "Verified identity");
    const hash = "a".repeat(64);
    const placed = await asset({
      journeyId: owned.id,
      routePointId: owned.routePoints[0].id,
      hash,
      verified: true,
    });
    const reuploaded = await asset({
      journeyId: owned.id,
      sortOrder: 1,
      hash,
      verified: true,
    });

    await expect(applyJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      batch("automatic-duplicate", owned.revision, { assetId: reuploaded.id }),
    )).rejects.toMatchObject({
      status: 409,
      code: "ROUTE_POINT_BATCH_DUPLICATE_MEDIA",
    } satisfies Partial<JourneyRoutePointBatchError>);

    const intentional = await applyJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      batch("intentional-reuse", owned.revision, {
        assetId: placed.id,
        intentionalReuse: true,
      }),
    );
    expect(intentional?.status).toBe("applied");
    const targetId = intentional?.receipt?.pointMappings[0]?.routePointId;
    expect(targetId).toBeTruthy();
    const [moved] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, placed.id));
    expect(moved.routePointId).toBe(targetId);

    const live = await getJourneyForAtlas(owned.id, atlasA);
    if (!live) throw new Error("Applied Journey disappeared");
    const updated = await updateJourneyForAtlas(owned.id, atlasA, {
      title: "Verified identity renamed",
      startedOn: live.startedOn,
      endedOn: live.endedOn,
      note: live.note,
      lightColor: live.lightColor,
      lightEffect: live.lightEffect,
      revision: live.revision,
      routePoints: live.routePoints.map((point) => ({
        id: point.id,
        latitude: point.latitude,
        longitude: point.longitude,
        label: point.label,
        isStop: point.isStop,
        occurredAt: point.occurredAt,
        note: point.note,
        regionContext: point.regionContext,
        placeRole: point.placeRole,
        overviewVisibility: point.overviewVisibility,
        stayAnchorRoutePointId: point.stayAnchorRoutePointId,
      })),
    });
    expect(updated?.title).toBe("Verified identity renamed");
    expect(updated?.routePoints.some((point) => point.id === targetId)).toBe(true);

    await expect(undoJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      "intentional-reuse",
    )).rejects.toMatchObject({
      status: 409,
      code: "ROUTE_POINT_BATCH_UNDO_CONFLICT",
    } satisfies Partial<JourneyRoutePointBatchError>);
  });

  it("keeps the existing media move/undo contract intact after a batch-created point", async () => {
    const owned = await journey(atlasA, "Legacy media move");
    const originalPointId = owned.routePoints[0].id;
    const legacyAsset = await asset({
      journeyId: owned.id,
      routePointId: originalPointId,
      sortOrder: 0,
      fileName: "legacy.jpg",
    });
    const batchAsset = await asset({ journeyId: owned.id, sortOrder: 1, fileName: "batch.jpg" });
    const applied = await applyJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      batch("media-move-regression", owned.revision, { assetId: batchAsset.id }),
    );
    const createdPointId = applied?.receipt?.pointMappings[0]?.routePointId;
    expect(createdPointId).toBeTruthy();

    const beforeMove = await getJourneyForAtlas(owned.id, atlasA);
    if (!beforeMove) throw new Error("Batch Journey disappeared");
    const assetOrder = beforeMove.media.map((media) => media.id);
    const moved = await moveJourneyMediaForAtlas(atlasA, {
      journeyId: owned.id,
      assetIds: [legacyAsset.id],
      routePointId: createdPointId!,
    });
    expect(moved.status).toBe(200);

    const undone = await undoJourneyMediaMoveForAtlas(atlasA, {
      journeyId: owned.id,
      expectedRoutePointId: createdPointId!,
      assignments: [{ assetId: legacyAsset.id, routePointId: originalPointId }],
      assetOrder,
    });
    expect(undone.status).toBe(200);
    const afterUndo = await getJourneyForAtlas(owned.id, atlasA);
    expect(afterUndo?.media.map((media) => media.id)).toEqual(assetOrder);
    expect(afterUndo?.media.find((media) => media.id === legacyAsset.id)?.routePointId).toBe(originalPointId);
  });

  it("undoes from its receipt, exposes expiry, and compensates partially after later media", async () => {
    const owned = await journey(atlasA, "Undo batch");
    const originalPointId = owned.routePoints[0].id;
    const movedAsset = await asset({
      journeyId: owned.id,
      routePointId: originalPointId,
    });
    const applied = await applyJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      batch("undo-happy", owned.revision, {
        assetId: movedAsset.id,
        intentionalReuse: true,
      }),
    );
    const createdPointId = applied?.receipt?.pointMappings[0]?.routePointId;
    expect(createdPointId).toBeTruthy();
    expect((await getJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      "undo-happy",
    ))?.undo).toMatchObject({ eligible: true });

    const undone = await undoJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      "undo-happy",
    );
    expect(undone?.status).toBe("undone");
    expect((await undoJourneyRoutePointBatchForAtlas(
      owned.id,
      atlasA,
      "undo-happy",
    ))?.status).toBe("undone");
    const [restored] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, movedAsset.id));
    expect(restored.routePointId).toBe(originalPointId);
    expect((await db.select().from(journeyRoutePoints)
      .where(eq(journeyRoutePoints.id, createdPointId!)))).toHaveLength(0);

    const expiryJourney = await journey(atlasA, "Expiry batch");
    const expiryAsset = await asset({ journeyId: expiryJourney.id });
    await applyJourneyRoutePointBatchForAtlas(
      expiryJourney.id,
      atlasA,
      batch("undo-expired", expiryJourney.revision, { assetId: expiryAsset.id }),
    );
    await db.update(journeyRoutePointBatchOperations)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(journeyRoutePointBatchOperations.operationId, "undo-expired"));
    await expect(undoJourneyRoutePointBatchForAtlas(
      expiryJourney.id,
      atlasA,
      "undo-expired",
    )).rejects.toMatchObject({
      status: 410,
      code: "ROUTE_POINT_BATCH_UNDO_EXPIRED",
    } satisfies Partial<JourneyRoutePointBatchError>);
    expect((await getJourneyRoutePointBatchForAtlas(
      expiryJourney.id,
      atlasA,
      "undo-expired",
    ))?.undo).toMatchObject({ eligible: false, reason: "expired" });

    const editable = await getJourneyForAtlas(expiryJourney.id, atlasA);
    if (!editable) throw new Error("Expiry Journey disappeared");
    const afterExpiry = await updateJourneyForAtlas(expiryJourney.id, atlasA, {
      title: "Still editable",
      startedOn: editable.startedOn,
      endedOn: editable.endedOn,
      note: editable.note,
      lightColor: editable.lightColor,
      lightEffect: editable.lightEffect,
      revision: editable.revision,
      routePoints: editable.routePoints.map((point) => ({
        id: point.id,
        latitude: point.latitude,
        longitude: point.longitude,
        label: point.label,
        isStop: point.isStop,
        occurredAt: point.occurredAt,
        note: point.note,
        regionContext: point.regionContext,
        placeRole: point.placeRole,
        overviewVisibility: point.overviewVisibility,
        stayAnchorRoutePointId: point.stayAnchorRoutePointId,
      })),
    });
    expect(afterExpiry?.title).toBe("Still editable");

    const partialJourney = await journey(atlasA, "Partial undo");
    const partialAsset = await asset({ journeyId: partialJourney.id });
    const partialApply = await applyJourneyRoutePointBatchForAtlas(
      partialJourney.id,
      atlasA,
      batch("undo-partial", partialJourney.revision, { assetId: partialAsset.id }),
    );
    const partialPointId = partialApply?.receipt?.pointMappings[0]?.routePointId;
    expect(partialPointId).toBeTruthy();
    await asset({
      journeyId: partialJourney.id,
      routePointId: partialPointId!,
      sortOrder: 50,
      fileName: "later.jpg",
    });
    const partialUndo = await undoJourneyRoutePointBatchForAtlas(
      partialJourney.id,
      atlasA,
      "undo-partial",
    );
    expect(partialUndo).toMatchObject({
      status: "partially-undone",
      outcome: {
        status: "partial",
        conflicts: [{ kind: "route-point-referenced", id: partialPointId }],
      },
    });
    const [partialRestored] = await db.select().from(mediaAssets)
      .where(eq(mediaAssets.id, partialAsset.id));
    expect(partialRestored.routePointId).toBeNull();
    expect((await db.select().from(journeyRoutePoints)
      .where(eq(journeyRoutePoints.id, partialPointId!)))).toHaveLength(1);
  });

  it("allocates new points after the highest surviving order once a partial undo leaves a gap", async () => {
    const gapJourney = await journey(atlasA, "Order gap");
    const first = await asset({ journeyId: gapJourney.id, fileName: "first.jpg" });
    const second = await asset({ journeyId: gapJourney.id, sortOrder: 1, fileName: "second.jpg" });
    const twoPoints = batch("gap-apply", gapJourney.revision, { assetId: first.id }, "gap-first");
    const applied = await applyJourneyRoutePointBatchForAtlas(gapJourney.id, atlasA, {
      ...twoPoints,
      points: [...twoPoints.points, { ...twoPoints.points[0], candidateId: "gap-second", latitude: 22.3 }],
      attachments: [...twoPoints.attachments, { intentionalReuse: false, assetId: second.id, candidateId: "gap-second" }],
    });
    const secondPointId = applied?.receipt?.pointMappings
      .find((mapping) => mapping.candidateId === "gap-second")?.routePointId;
    expect(secondPointId).toBeTruthy();
    // Later media keeps the second created point alive, so undo removes only the
    // first one and leaves orders 0, 1, 3.
    await asset({ journeyId: gapJourney.id, routePointId: secondPointId!, sortOrder: 50, fileName: "later.jpg" });
    const undo = await undoJourneyRoutePointBatchForAtlas(gapJourney.id, atlasA, "gap-apply");
    expect(undo?.outcome).toMatchObject({ status: "partial" });
    const afterUndo = await getJourneyForAtlas(gapJourney.id, atlasA);
    expect(afterUndo?.routePoints.map((point) => point.sortOrder)).toEqual([0, 1, 3]);

    const third = await asset({ journeyId: gapJourney.id, sortOrder: 2, fileName: "third.jpg" });
    const next = await applyJourneyRoutePointBatchForAtlas(
      gapJourney.id,
      atlasA,
      batch("gap-next", afterUndo!.revision, { assetId: third.id }, "gap-third"),
    );
    expect(next?.receipt?.createdPoints.map((point) => point.sortOrder)).toEqual([4]);
  });

  it("drops saved route geometry for a leg the undo removes", async () => {
    const segmentJourney = await journey(atlasA, "Segment undo");
    const placed = await asset({ journeyId: segmentJourney.id });
    const applied = await applyJourneyRoutePointBatchForAtlas(
      segmentJourney.id,
      atlasA,
      batch("segment-apply", segmentJourney.revision, { assetId: placed.id }),
    );
    const createdPointId = applied?.receipt?.pointMappings[0]?.routePointId;
    expect(createdPointId).toBeTruthy();
    const points = await db
      .select({ id: journeyRoutePoints.id, lat: journeyRoutePoints.latitude, lon: journeyRoutePoints.longitude })
      .from(journeyRoutePoints)
      .where(eq(journeyRoutePoints.journeyId, segmentJourney.id))
      .orderBy(journeyRoutePoints.sortOrder);
    // Saving a leg's geometry does not bump the Journey revision, so undo is
    // still accepted afterwards.
    await writeRouteSegment(segmentJourney.id, atlasA, points[1].id, createdPointId!, {
      sourceKey: routeSegmentSourceKey(points, 1)!,
      expectedRevision: 0,
      action: "none",
    });
    const [withSegment] = await db.select({ routeSegments: journeys.routeSegments })
      .from(journeys).where(eq(journeys.id, segmentJourney.id));
    expect(withSegment.routeSegments).toHaveLength(1);

    const undo = await undoJourneyRoutePointBatchForAtlas(segmentJourney.id, atlasA, "segment-apply");
    expect(undo?.outcome).toMatchObject({ status: "undone", removedRoutePointIds: [createdPointId] });
    const [afterUndo] = await db.select({ routeSegments: journeys.routeSegments })
      .from(journeys).where(eq(journeys.id, segmentJourney.id));
    expect(afterUndo.routeSegments).toEqual([]);
  });
});
