import { createHash, randomUUID } from "node:crypto";
import { createEmailVerificationToken } from "better-auth/api";
import { count, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { serverConfig } from "../config";
import { atlases, journeys, mediaAssets, mediaUploads } from "../db/app-schema";
import {
  member as authMembers,
  organization as authOrganizations,
  user as authUsers,
} from "../db/auth-schema";
import { db, pool } from "../db/client";
import {
  createJourneyForAtlas,
  getJourneyDeletionCandidateForAtlas,
  getJourneysForAtlas,
  JOURNEY_DELETION_GRACE_MS,
  JourneyRouteChangedError,
  listJourneysPendingDeletion,
  listJourneysForAtlas,
  markJourneyForDeletionForAtlas,
  restoreJourneyForAtlas,
  setJourneyCoverForAtlas,
  updateJourneyForAtlas,
} from "../repositories/journey-repository";
import { finalizeUpload as finalizeVerifiedUpload } from "../services/multipart-uploads";
import { MAX_MOVE_UNDO_ORDER, type MediaMoveUndo } from "../media/upload-protocol";
import { resolveJourneySaveRecovery } from "../../src/journey/journeySaveRecovery";
import { MAX_PRIVATE_MEDIA_READ_BATCH } from "../../src/journey/mediaReadContract";
import { createS3CompatibleStorage } from "../storage/s3-compatible-storage";
import * as storageRegistry from "../storage/storage-registry";
import type { Journey, JourneyInput } from "../../src/journey/types";

const atlasIds: string[] = [];
const authOrganizationIds: string[] = [];
const authUserEmails: string[] = [];
let atlasA = "";
let atlasB = "";
let journeyB = "";
let guardedOrganizationId = "";
const TEST_ORIGIN = "http://127.0.0.1:5173";

function finalizeUpload(upload: Parameters<typeof finalizeVerifiedUpload>[0]) {
  const verifiedContentHash = upload.contentHash
    ?? createHash("sha256").update(upload.storageKey).digest("hex");
  return finalizeVerifiedUpload(upload, verifiedContentHash);
}

const baseJourney = {
  startedOn: "2026-08-11",
  endedOn: "2026-08-12",
  note: "private",
  lightColor: "#f4ce73",
  routePoints: [
    {
      latitude: 1.3521,
      longitude: 103.8198,
      label: "Singapore",
      isStop: true,
      occurredAt: new Date("2026-08-11T00:00:00Z"),
    },
    {
      latitude: 1.2903,
      longitude: 103.8519,
      label: "",
      isStop: false,
      occurredAt: new Date("2026-08-11T02:00:00Z"),
    },
  ],
};

/** Media columns the owner Journey payload withholds (journey-repository OWNER_MEDIA_COLUMNS). */
const OWNER_WITHHELD_MEDIA_FIELDS = ["storageDriver", "storageKey", "previewStorageKey", "uploadedByUserId"] as const;

async function storedStorageKeys(assetIds: readonly string[]) {
  const rows = await db
    .select({ id: mediaAssets.id, storageKey: mediaAssets.storageKey })
    .from(mediaAssets)
    .where(inArray(mediaAssets.id, [...assetIds]));
  return new Map(assetIds.map((id) => [id, rows.find((row) => row.id === id)?.storageKey]));
}

function authHeaders(cookie?: string) {
  return {
    "content-type": "application/json",
    origin: TEST_ORIGIN,
    ...(cookie ? { cookie } : {}),
  };
}

async function createVerifiedSession(label: string) {
  const email = `${label}-${randomUUID()}@example.test`;
  const password = "test-only-password-123";
  authUserEmails.push(email);
  const signUp = await app.request(`${TEST_ORIGIN}/api/auth/sign-up/email`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ name: label, email, password }),
  });
  expect(signUp.status).toBe(200);

  const verificationToken = await createEmailVerificationToken(
    serverConfig.authSecret,
    email,
  );
  const verification = await app.request(
    `${TEST_ORIGIN}/api/auth/verify-email?token=${encodeURIComponent(verificationToken)}`,
    { headers: authHeaders() },
  );
  expect(verification.status).toBe(200);

  const signIn = await app.request(`${TEST_ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ email, password }),
  });
  expect(signIn.status).toBe(200);
  const signInPayload = await signIn.json() as { user: { id: string } };
  const cookie = signIn.headers
    .get("set-cookie")
    ?.match(/(?:__Secure-)?startrips\.session_token=[^;,\s]+/)?.[0];
  expect(cookie).toBeTruthy();
  return { cookie: cookie!, userId: signInPayload.user.id };
}

/** Creating an organization also makes it the session's active one. */
async function createOrganization(label: string, cookie: string) {
  const organizationResponse = await app.request(
    `${TEST_ORIGIN}/api/auth/organization/create`,
    {
      method: "POST",
      headers: authHeaders(cookie),
      body: JSON.stringify({
        name: `${label} Atlas`,
        slug: `${label.toLowerCase()}-${randomUUID()}`,
      }),
    },
  );
  expect(organizationResponse.status).toBe(200);
  const organization = await organizationResponse.json() as { id: string };
  authOrganizationIds.push(organization.id);
  return organization.id;
}

async function bootstrapAtlas(label: string, cookie: string) {
  const bootstrap = await app.request(`${TEST_ORIGIN}/api/atlases/bootstrap`, {
    method: "POST",
    headers: authHeaders(cookie),
    body: JSON.stringify({ title: `${label} Atlas`, dedication: "private" }),
  });
  expect([200, 201]).toContain(bootstrap.status);
  const payload = await bootstrap.json() as { atlas: { id: string } };
  atlasIds.push(payload.atlas.id);
  return payload.atlas.id;
}

async function createAuthenticatedAtlas(label: string) {
  const identity = await createVerifiedSession(label);
  const organizationId = await createOrganization(label, identity.cookie);
  const atlasId = await bootstrapAtlas(label, identity.cookie);
  return { ...identity, organizationId, atlasId };
}

beforeAll(async () => {
  const insertedAtlases = await db
    .insert(atlases)
    .values([
      { organizationId: `test-org-a-${randomUUID()}`, title: "Atlas A" },
      { organizationId: `test-org-b-${randomUUID()}`, title: "Atlas B" },
    ])
    .returning({ id: atlases.id });
  [atlasA, atlasB] = insertedAtlases.map((atlas) => atlas.id);
  atlasIds.push(atlasA, atlasB);

  const [createdA, createdB] = await Promise.all([
    createJourneyForAtlas(atlasA, "user-a", { ...baseJourney, title: "Only A" }),
    createJourneyForAtlas(atlasB, "user-b", { ...baseJourney, title: "Only B" }),
  ]);
  if (!createdA || !createdB) throw new Error("Journey fixtures were not created");
  journeyB = createdB.id;
});

afterAll(async () => {
  if (atlasIds.length > 0) {
    await db.delete(atlases).where(inArray(atlases.id, atlasIds));
  }
  if (authOrganizationIds.length > 0) {
    await db
      .delete(authOrganizations)
      .where(inArray(authOrganizations.id, authOrganizationIds));
  }
  if (authUserEmails.length > 0) {
    await db.delete(authUsers).where(inArray(authUsers.email, authUserEmails));
  }
  await pool.end();
});

describe("authenticated tenant boundary", () => {
  it("rejects active-organization switching and cross-atlas mutation", async () => {
    const identityA = await createAuthenticatedAtlas("Alice");
    const identityB = await createAuthenticatedAtlas("Bob");
    guardedOrganizationId = identityA.organizationId;

    const createA = await app.request(`${TEST_ORIGIN}/api/journeys`, {
      method: "POST",
      headers: authHeaders(identityA.cookie),
      body: JSON.stringify({ ...baseJourney, title: "Private A" }),
    });
    const createB = await app.request(`${TEST_ORIGIN}/api/journeys`, {
      method: "POST",
      headers: authHeaders(identityB.cookie),
      body: JSON.stringify({ ...baseJourney, title: "Private B" }),
    });
    expect(createA.status).toBe(201);
    expect(createB.status).toBe(201);
    const privateA = await createA.json() as { journey: { id: string } };
    const privateB = await createB.json() as { journey: { id: string } };

    const legacyUpdate = await app.request(
      `${TEST_ORIGIN}/api/journeys/${privateA.journey.id}`,
      {
        method: "PATCH",
        headers: authHeaders(identityA.cookie),
        body: JSON.stringify({ ...baseJourney, title: "Legacy overwrite" }),
      },
    );
    expect(legacyUpdate.status).toBe(409);
    await expect(legacyUpdate.json()).resolves.toMatchObject({
      error: "JOURNEY_ROUTE_CHANGED",
    });

    const visibleToA = await app.request(
      `${TEST_ORIGIN}/api/journeys?organizationId=${identityB.organizationId}`,
      {
        headers: {
          ...authHeaders(identityA.cookie),
          "x-organization-id": identityB.organizationId,
        },
      },
    );
    expect(visibleToA.status).toBe(200);
    const visiblePayload = await visibleToA.json() as {
      journeys: { title: string }[];
    };
    expect(visiblePayload.journeys.map((journey) => journey.title)).toEqual([
      "Private A",
    ]);

    const crossAtlasUpdate = await app.request(
      `${TEST_ORIGIN}/api/journeys/${privateB.journey.id}`,
      {
        method: "PATCH",
        headers: authHeaders(identityA.cookie),
        body: JSON.stringify({ ...baseJourney, title: "Stolen" }),
      },
    );
    expect(crossAtlasUpdate.status).toBe(404);

    const deleteA = await app.request(
      `${TEST_ORIGIN}/api/journeys/${privateA.journey.id}`,
      { method: "DELETE", headers: authHeaders(identityA.cookie) },
    );
    expect(deleteA.status).toBe(204);
    const restoreA = await app.request(
      `${TEST_ORIGIN}/api/journeys/${privateA.journey.id}/restore`,
      { method: "POST", headers: authHeaders(identityA.cookie) },
    );
    expect(restoreA.status).toBe(200);
    await expect(restoreA.json()).resolves.toMatchObject({
      journey: { id: privateA.journey.id, title: "Private A" },
    });
    const deleteB = await app.request(
      `${TEST_ORIGIN}/api/journeys/${privateB.journey.id}`,
      { method: "DELETE", headers: authHeaders(identityB.cookie) },
    );
    expect(deleteB.status).toBe(204);
    const crossAtlasRestore = await app.request(
      `${TEST_ORIGIN}/api/journeys/${privateB.journey.id}/restore`,
      { method: "POST", headers: authHeaders(identityA.cookie) },
    );
    expect(crossAtlasRestore.status).toBe(404);
    const restoreB = await app.request(
      `${TEST_ORIGIN}/api/journeys/${privateB.journey.id}/restore`,
      { method: "POST", headers: authHeaders(identityB.cookie) },
    );
    expect(restoreB.status).toBe(200);

    const forgedSwitch = await app.request(
      `${TEST_ORIGIN}/api/auth/organization/set-active`,
      {
        method: "POST",
        headers: authHeaders(identityA.cookie),
        body: JSON.stringify({ organizationId: identityB.organizationId }),
      },
    );
    expect(forgedSwitch.ok).toBe(false);

    const afterForgedSwitch = await app.request(`${TEST_ORIGIN}/api/journeys`, {
      headers: authHeaders(identityA.cookie),
    });
    expect(afterForgedSwitch.status).toBe(409);
    await expect(afterForgedSwitch.json()).resolves.toMatchObject({
      error: "ACTIVE_ORGANIZATION_REQUIRED",
    });
  });

  it("serializes concurrent inserts at the two-member database limit", async () => {
    const extraUsers = [randomUUID(), randomUUID()].map((id, index) => ({
      id,
      name: `Extra ${index}`,
      email: `extra-${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    authUserEmails.push(...extraUsers.map((user) => user.email));
    await db.insert(authUsers).values(extraUsers);

    const attempts = await Promise.allSettled(
      extraUsers.map((user) =>
        db.insert(authMembers).values({
          id: randomUUID(),
          organizationId: guardedOrganizationId,
          userId: user.id,
          role: "member",
          createdAt: new Date(),
        }),
      ),
    );
    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(1);

    const [membershipCount] = await db
      .select({ value: count() })
      .from(authMembers)
      .where(eq(authMembers.organizationId, guardedOrganizationId));
    expect(membershipCount.value).toBe(2);
  });
});

describe("API robustness", () => {
  it("reports database health through the public probe", async () => {
    const response = await app.request(`${TEST_ORIGIN}/api/health`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });
});

/**
 * Every JSON-accepting route answers an unusable body with its own 400 rather
 * than the global `INVALID_JSON`, and a malformed body, a well-formed
 * non-object body and a well-shaped-but-invalid body are indistinguishable to
 * the client.
 *
 * The whole block spends ONE sign-up: `/sign-up/email` allows five per ten
 * minutes across the suite, and a user may own exactly one organization
 * (`organizationLimit: 1`). The organization therefore starts without an
 * atlas, so the bootstrap case reaches the body guard instead of being
 * answered by an existing atlas, and the nested block creates the atlas the
 * remaining cases need.
 */
describe("unusable request bodies", () => {
  const MALFORMED = '{"title": ';
  const NON_OBJECT_BODIES = ["null", '"journey"', "42", "[]"];

  let session: Awaited<ReturnType<typeof createVerifiedSession>>;
  let organizationId = "";

  beforeAll(async () => {
    session = await createVerifiedSession("Unusable");
    organizationId = await createOrganization("Unusable", session.cookie);
  });

  /**
   * Sends the malformed body, each well-formed non-object body and one
   * well-shaped-but-invalid body, and asserts the route answers all of them
   * identically.
   */
  async function expectOneRefusal(
    method: string,
    path: string,
    wellShapedButInvalid: string,
    error: string,
  ) {
    for (const body of [MALFORMED, ...NON_OBJECT_BODIES, wellShapedButInvalid]) {
      const response = await app.request(`${TEST_ORIGIN}${path}`, {
        method,
        headers: authHeaders(session.cookie),
        body,
      });
      expect(response.status, `${method} ${path} <- ${body}`).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error });
    }
  }

  it("refuses an unusable atlas bootstrap body without creating an atlas", async () => {
    await expectOneRefusal("POST", "/api/atlases/bootstrap", "{}", "INVALID_ATLAS");

    const [atlasCount] = await db
      .select({ value: count() })
      .from(atlases)
      .where(eq(atlases.organizationId, organizationId));
    expect(atlasCount.value).toBe(0);
  });

  describe("once the atlas exists", () => {
    let atlasId = "";

    beforeAll(async () => {
      atlasId = await bootstrapAtlas("Unusable", session.cookie);
    });

    it("refuses an unusable atlas update body without changing the atlas", async () => {
      await expectOneRefusal("PATCH", "/api/atlases/current", "{}", "INVALID_ATLAS");

      const [atlas] = await db
        .select({ title: atlases.title })
        .from(atlases)
        .where(eq(atlases.id, atlasId));
      expect(atlas.title).toBe("Unusable Atlas");
    });

    it("refuses an unusable journey create body without writing a journey", async () => {
      const before = await listJourneysForAtlas(atlasId);
      await expectOneRefusal("POST", "/api/journeys", "{}", "INVALID_JOURNEY");
      const after = await listJourneysForAtlas(atlasId);
      expect(after).toHaveLength(before.length);
    });

    it("refuses an unusable journey update body without changing the journey", async () => {
      const journey = await createJourneyForAtlas(atlasId, session.userId, {
        ...baseJourney,
        title: "Unusable update",
      });
      if (!journey) throw new Error("Journey fixture was not created");

      await expectOneRefusal(
        "PATCH",
        `/api/journeys/${journey.id}`,
        "{}",
        "INVALID_JOURNEY",
      );

      const [row] = await db
        .select({ title: journeys.title, revision: journeys.revision })
        .from(journeys)
        .where(eq(journeys.id, journey.id));
      expect(row.title).toBe("Unusable update");
      expect(row.revision).toBe(journey.revision);
    });

    it("refuses an unusable cover body without clearing the cover", async () => {
      const journey = await createJourneyForAtlas(atlasId, session.userId, {
        ...baseJourney,
        title: "Unusable cover",
      });
      if (!journey) throw new Error("Journey fixture was not created");
      const [asset] = await db
        .insert(mediaAssets)
        .values({
          journeyId: journey.id,
          routePointId: null,
          storageDriver: "test",
          storageKey: `${atlasId}/${journey.id}/${randomUUID()}`,
          fileName: "cover.jpg",
          mimeType: "image/jpeg",
          bytes: 128,
          sortOrder: 0,
          uploadedByUserId: session.userId,
        })
        .returning({ id: mediaAssets.id });
      await setJourneyCoverForAtlas(journey.id, atlasId, asset.id);

      // An omitted `coverMediaAssetId` clears the cover, so a non-object body
      // used to read as a deliberate clear rather than as a refusal.
      await expectOneRefusal(
        "PATCH",
        `/api/journeys/${journey.id}/cover`,
        '{"coverMediaAssetId":5}',
        "INVALID_COVER",
      );

      const [row] = await db
        .select({ coverMediaAssetId: journeys.coverMediaAssetId })
        .from(journeys)
        .where(eq(journeys.id, journey.id));
      expect(row.coverMediaAssetId).toBe(asset.id);
    });

    it("refuses an unusable upload start body without writing an upload", async () => {
      const [before] = await db
        .select({ value: count() })
        .from(mediaUploads)
        .where(eq(mediaUploads.atlasId, atlasId));

      await expectOneRefusal("POST", "/api/uploads/start", "{}", "INVALID_UPLOAD");

      const [after] = await db
        .select({ value: count() })
        .from(mediaUploads)
        .where(eq(mediaUploads.atlasId, atlasId));
      expect(after.value).toBe(before.value);
    });

    it("refuses an unusable completion body and leaves the upload initiated", async () => {
      const journey = await createJourneyForAtlas(atlasId, session.userId, {
        ...baseJourney,
        title: "Unusable completion",
      });
      if (!journey) throw new Error("Journey fixture was not created");
      const [upload] = await db
        .insert(mediaUploads)
        .values({
          atlasId,
          journeyId: journey.id,
          storageDriver: "test",
          storageKey: `${atlasId}/${journey.id}/${randomUUID()}`,
          providerUploadId: randomUUID(),
          fileName: "unusable.jpg",
          mimeType: "image/jpeg",
          bytes: 128,
          partSize: 128,
          partCount: 1,
          status: "initiated",
          createdByUserId: session.userId,
        })
        .returning({ id: mediaUploads.id });

      await expectOneRefusal(
        "POST",
        `/api/uploads/${upload.id}/complete`,
        "{}",
        "INVALID_UPLOAD_PARTS",
      );

      // The refusal lands before the finalization claim, so the upload is
      // still completable by a caller that sends a usable body.
      const [row] = await db
        .select({
          status: mediaUploads.status,
          completionAttemptId: mediaUploads.completionAttemptId,
        })
        .from(mediaUploads)
        .where(eq(mediaUploads.id, upload.id));
      expect(row.status).toBe("initiated");
      expect(row.completionAttemptId).toBeNull();
    });

    it("refuses an unusable media order body without reordering media", async () => {
      const journey = await createJourneyForAtlas(atlasId, session.userId, {
        ...baseJourney,
        title: "Unusable order",
      });
      if (!journey) throw new Error("Journey fixture was not created");
      const assets = await db
        .insert(mediaAssets)
        .values(["a.jpg", "b.jpg"].map((fileName, index) => ({
          journeyId: journey.id,
          routePointId: null,
          storageDriver: "test",
          storageKey: `${atlasId}/${journey.id}/${randomUUID()}`,
          fileName,
          mimeType: "image/jpeg",
          bytes: 128,
          sortOrder: index,
          uploadedByUserId: session.userId,
        })))
        .returning({ id: mediaAssets.id });

      await expectOneRefusal(
        "POST",
        "/api/uploads/assets/reorder",
        "{}",
        "INVALID_MEDIA_ORDER",
      );

      const rows = await db
        .select({ id: mediaAssets.id, sortOrder: mediaAssets.sortOrder })
        .from(mediaAssets)
        .where(eq(mediaAssets.journeyId, journey.id));
      expect(
        rows.sort((first, second) => first.sortOrder - second.sortOrder)
          .map((row) => row.id),
      ).toEqual(assets.map((asset) => asset.id));
    });

    it("refuses an unusable media move body without moving media", async () => {
      const journey = await createJourneyForAtlas(atlasId, session.userId, {
        ...baseJourney,
        title: "Unusable move",
      });
      if (!journey) throw new Error("Journey fixture was not created");
      const [asset] = await db
        .insert(mediaAssets)
        .values({
          journeyId: journey.id,
          routePointId: null,
          storageDriver: "test",
          storageKey: `${atlasId}/${journey.id}/${randomUUID()}`,
          fileName: "moved.jpg",
          mimeType: "image/jpeg",
          bytes: 128,
          sortOrder: 0,
          uploadedByUserId: session.userId,
        })
        .returning({ id: mediaAssets.id });

      await expectOneRefusal(
        "POST",
        "/api/uploads/assets/move",
        "{}",
        "INVALID_MEDIA_MOVE",
      );
      await expectOneRefusal(
        "POST",
        "/api/uploads/assets/move/undo",
        "{}",
        "INVALID_MEDIA_MOVE_UNDO",
      );

      const [row] = await db
        .select({
          journeyId: mediaAssets.journeyId,
          routePointId: mediaAssets.routePointId,
          sortOrder: mediaAssets.sortOrder,
        })
        .from(mediaAssets)
        .where(eq(mediaAssets.id, asset.id));
      expect(row).toEqual({
        journeyId: journey.id,
        routePointId: null,
        sortOrder: 0,
      });
    });
  });
});

describe("media and atlas HTTP endpoints", () => {
  // One shared identity keeps sign-ups under the auth rate limit; the
  // atlas-deletion test runs last because it removes the shared atlas.
  let identity: Awaited<ReturnType<typeof createAuthenticatedAtlas>>;
  let sharedJourneyId = "";

  beforeAll(async () => {
    identity = await createAuthenticatedAtlas("EndpointShared");
    const shared = await createJourneyForAtlas(identity.atlasId, identity.userId, {
      ...baseJourney,
      title: "Shared degradation journey",
    });
    if (!shared) throw new Error("Shared journey fixture was not created");
    sharedJourneyId = shared.id;
  });

  it("keeps a single authenticated canonical match confirmation-only without attempt provenance", async () => {
    const submitted = {
      title: "Unknown result recovery",
      startedOn: baseJourney.startedOn,
      endedOn: baseJourney.endedOn,
      note: baseJourney.note,
      lightColor: baseJourney.lightColor,
      lightEffect: null,
      routePoints: baseJourney.routePoints.map((point) => ({
        latitude: point.latitude,
        longitude: point.longitude,
        label: point.label,
        isStop: point.isStop,
        occurredAt: point.occurredAt?.toISOString() ?? null,
      })),
    } satisfies JourneyInput;

    const createdResponse = await app.request(`${TEST_ORIGIN}/api/journeys`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify(submitted),
    });
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as { journey: Journey };

    const listingResponse = await app.request(`${TEST_ORIGIN}/api/journeys`, {
      headers: authHeaders(identity.cookie),
    });
    expect(listingResponse.status).toBe(200);
    const listing = await listingResponse.json() as { journeys: Journey[] };
    expect(listing.journeys.filter((journey) => journey.id === created.journey.id)).toHaveLength(1);
    expect(resolveJourneySaveRecovery(submitted, listing.journeys)).toEqual({
      status: "confirmation-required",
      matchingJourneyId: created.journey.id,
    });
  });

  it("reads a single tenant-scoped journey and rejects foreign ids", async () => {
    const created = await createJourneyForAtlas(identity.atlasId, identity.userId, {
      ...baseJourney,
      title: "Single read",
    });
    if (!created) throw new Error("Journey fixture was not created");

    const own = await app.request(
      `${TEST_ORIGIN}/api/journeys/${created.id}`,
      { headers: authHeaders(identity.cookie) },
    );
    expect(own.status).toBe(200);
    await expect(own.json()).resolves.toMatchObject({
      journey: { id: created.id, title: "Single read" },
    });

    const foreign = await app.request(
      `${TEST_ORIGIN}/api/journeys/${journeyB}`,
      { headers: authHeaders(identity.cookie) },
    );
    expect(foreign.status).toBe(404);
  });

  it("reorders journey media through the tenant-scoped endpoint", async () => {
    const journey = await createJourneyForAtlas(identity.atlasId, identity.userId, {
      ...baseJourney,
      title: "Reorder story",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const assets = await db
      .insert(mediaAssets)
      .values(["a.jpg", "b.jpg", "c.jpg"].map((fileName, index) => ({
        journeyId: journey.id,
        routePointId: null,
        storageDriver: "test",
        storageKey: `${identity.atlasId}/${journey.id}/${randomUUID()}`,
        fileName,
        mimeType: "image/jpeg",
        bytes: 128,
        sortOrder: index,
        uploadedByUserId: identity.userId,
      })))
      .returning({ id: mediaAssets.id });

    const reordered = [assets[2], assets[0], assets[1]].map((asset) => asset.id);
    const response = await app.request(`${TEST_ORIGIN}/api/uploads/assets/reorder`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ journeyId: journey.id, assetIds: reordered }),
    });
    expect(response.status).toBe(200);
    const payload = await response.json() as { journey: { media: { id: string; sortOrder: number }[] } };
    expect(payload.journey.media.map((asset) => asset.id)).toEqual(reordered);
    expect(payload.journey.media.map((asset) => asset.sortOrder)).toEqual([0, 1, 2]);

    const subset = await app.request(`${TEST_ORIGIN}/api/uploads/assets/reorder`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ journeyId: journey.id, assetIds: [assets[1].id, assets[2].id] }),
    });
    expect(subset.status).toBe(200);
    const subsetPayload = await subset.json() as typeof payload;
    expect(subsetPayload.journey.media.map(({ id, sortOrder }) => ({ id, sortOrder }))).toEqual([
      { id: assets[1].id, sortOrder: 0 },
      { id: assets[2].id, sortOrder: 1 },
      { id: assets[0].id, sortOrder: 1001 },
    ]);
    const secondSubset = await app.request(`${TEST_ORIGIN}/api/uploads/assets/reorder`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ journeyId: journey.id, assetIds: [assets[2].id] }),
    });
    expect(secondSubset.status).toBe(200);
    const expectedSubsetOrder = [
      { id: assets[2].id, sortOrder: 0 },
      { id: assets[1].id, sortOrder: 1000 },
      { id: assets[0].id, sortOrder: 2001 },
    ];
    const secondSubsetPayload = await secondSubset.json() as typeof payload;
    expect(secondSubsetPayload.journey.media.map(({ id, sortOrder }) => ({ id, sortOrder })))
      .toEqual(expectedSubsetOrder);

    const [foreignRow] = await db.insert(mediaAssets).values({
      journeyId: journeyB,
      storageDriver: "test",
      storageKey: `${atlasB}/${journeyB}/${randomUUID()}`,
      fileName: "foreign.jpg",
      mimeType: "image/jpeg",
      bytes: 128,
      sortOrder: 29,
      uploadedByUserId: identity.userId,
    }).returning({ id: mediaAssets.id });
    const foreignAsset = await app.request(
      `${TEST_ORIGIN}/api/uploads/assets/reorder`,
      {
        method: "POST",
        headers: authHeaders(identity.cookie),
        body: JSON.stringify({
          journeyId: journey.id,
          assetIds: [assets[2].id, foreignRow.id],
        }),
      },
    );
    expect(foreignAsset.status).toBe(400);
    const afterRejectedReorder = await db
      .select({ id: mediaAssets.id, sortOrder: mediaAssets.sortOrder })
      .from(mediaAssets)
      .where(inArray(mediaAssets.id, [...assets.map((asset) => asset.id), foreignRow.id]))
      .orderBy(mediaAssets.sortOrder);
    expect(afterRejectedReorder).toEqual([
      expectedSubsetOrder[0],
      { id: foreignRow.id, sortOrder: 29 },
      ...expectedSubsetOrder.slice(1),
    ]);

    const unknownJourney = await app.request(
      `${TEST_ORIGIN}/api/uploads/assets/reorder`,
      {
        method: "POST",
        headers: authHeaders(identity.cookie),
        body: JSON.stringify({
          journeyId: "00000000-0000-4000-8000-000000000099",
          assetIds: reordered,
        }),
      },
    );
    expect(unknownJourney.status).toBe(404);

    // The fake backend rows exist only for this reorder assertion; remove
    // them so the later atlas-deletion test sees no storage references.
    await db.delete(mediaAssets).where(inArray(mediaAssets.id, [
      ...assets.map((asset) => asset.id), foreignRow.id,
    ]));
  });

  it("moves a batch of media onto a route point through the tenant-scoped endpoint", async () => {
    const journey = await createJourneyForAtlas(identity.atlasId, identity.userId, {
      ...baseJourney,
      title: "Move story",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const [stopId, wayPointId] = journey.routePoints.map((point) => point.id);
    const assets = await db
      .insert(mediaAssets)
      .values(["a.jpg", "b.jpg", "c.jpg"].map((fileName, index) => ({
        journeyId: journey.id,
        routePointId: index === 2 ? wayPointId : null,
        storageDriver: "test",
        storageKey: `${identity.atlasId}/${journey.id}/${randomUUID()}`,
        fileName,
        mimeType: "image/jpeg",
        bytes: 128,
        sortOrder: index,
        uploadedByUserId: identity.userId,
      })))
      .returning({ id: mediaAssets.id });
    const [soundtrack] = await db
      .insert(mediaAssets)
      .values({
        journeyId: journey.id,
        routePointId: null,
        storageDriver: "test",
        storageKey: `${identity.atlasId}/${journey.id}/${randomUUID()}`,
        fileName: "theme.mp3",
        mimeType: "audio/mpeg",
        bytes: 128,
        sortOrder: 3,
        uploadedByUserId: identity.userId,
      })
      .returning({ id: mediaAssets.id });

    // Deliberately submit them in reverse click order; the endpoint must keep
    // their existing slideshow order (a.jpg before c.jpg).
    const moved = [assets[2].id, assets[0].id];
    const response = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ journeyId: journey.id, assetIds: moved, routePointId: stopId }),
    });
    expect(response.status).toBe(200);
    const payload = await response.json() as {
      journey: { media: { id: string; routePointId: string | null }[] };
    };
    const byId = new Map(payload.journey.media.map((asset) => [asset.id, asset]));
    expect(byId.get(assets[0].id)?.routePointId).toBe(stopId);
    expect(byId.get(assets[2].id)?.routePointId).toBe(stopId);
    expect(byId.get(assets[1].id)?.routePointId).toBeNull();
    expect(
      payload.journey.media
        .filter((asset) => asset.id === assets[0].id || asset.id === assets[2].id)
        .map((asset) => asset.id),
    ).toEqual([assets[0].id, assets[2].id]);

    // Undo restores both mixed previous ownership and the exact pre-move
    // canonical order in one locked transaction.
    const undoPayload = {
      journeyId: journey.id,
      expectedRoutePointId: stopId,
      assignments: [
        { assetId: assets[0].id, routePointId: null },
        { assetId: assets[2].id, routePointId: wayPointId },
      ],
      assetOrder: [assets[0].id, assets[1].id, assets[2].id, soundtrack.id],
    };
    const undone = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move/undo`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify(undoPayload),
    });
    expect(undone.status).toBe(200);
    const undonePayload = await undone.json() as {
      journey: { media: { id: string; routePointId: string | null }[] };
    };
    expect(undonePayload.journey.media.map((asset) => asset.id))
      .toEqual(undoPayload.assetOrder);
    expect(undonePayload.journey.media.find((asset) => asset.id === assets[0].id)?.routePointId)
      .toBeNull();
    expect(undonePayload.journey.media.find((asset) => asset.id === assets[2].id)?.routePointId)
      .toBe(wayPointId);

    // A later move + reorder makes the old undo token stale. It must not
    // overwrite newer media intent merely because the asset ids still exist.
    const movedAgain = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ journeyId: journey.id, assetIds: moved, routePointId: stopId }),
    });
    expect(movedAgain.status).toBe(200);
    const reorderedAfterMove = await app.request(`${TEST_ORIGIN}/api/uploads/assets/reorder`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: journey.id,
        assetIds: [soundtrack.id, assets[1].id, assets[0].id, assets[2].id],
      }),
    });
    expect(reorderedAfterMove.status).toBe(200);
    const staleUndo = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move/undo`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify(undoPayload),
    });
    expect(staleUndo.status).toBe(409);

    // Moving back to the whole journey (null) is the same endpoint.
    const movedBack = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ journeyId: journey.id, assetIds: [assets[0].id], routePointId: null }),
    });
    expect(movedBack.status).toBe(200);
    const movedBackPayload = await movedBack.json() as {
      journey: { media: { id: string; routePointId: string | null }[] };
    };
    expect(
      movedBackPayload.journey.media.find((asset) => asset.id === assets[0].id)?.routePointId,
    ).toBeNull();

    const foreignAsset = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: journey.id,
        assetIds: [assets[1].id, "00000000-0000-4000-8000-000000000099"],
        routePointId: wayPointId,
      }),
    });
    expect(foreignAsset.status).toBe(400);

    const soundtrackOntoRoutePoint = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ journeyId: journey.id, assetIds: [soundtrack.id], routePointId: stopId }),
    });
    expect(soundtrackOntoRoutePoint.status).toBe(400);

    const unknownRoutePoint = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: journey.id,
        assetIds: [assets[1].id],
        routePointId: "00000000-0000-4000-8000-000000000099",
      }),
    });
    expect(unknownRoutePoint.status).toBe(404);

    const unknownJourney = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: "00000000-0000-4000-8000-000000000099",
        assetIds: [assets[1].id],
        routePointId: stopId,
      }),
    });
    expect(unknownJourney.status).toBe(404);

    await db.delete(mediaAssets).where(eq(mediaAssets.journeyId, journey.id));
  });

  it("moves visual media across journeys atomically and supports server undo", async () => {
    const source = await createJourneyForAtlas(identity.atlasId, identity.userId, {
      ...baseJourney,
      title: "Cross move source",
    });
    const destination = await createJourneyForAtlas(identity.atlasId, identity.userId, {
      ...baseJourney,
      title: "Cross move destination",
      startedOn: "2026-08-10", // The batched read sorts destination before source.
    });
    if (!source || !destination) throw new Error("Cross-move fixtures were not created");
    const sourceStopId = source.routePoints[0].id;
    const destinationStopId = destination.routePoints[0].id;

    const sourceAssets = await db
      .insert(mediaAssets)
      .values([
        { fileName: "a.jpg", routePointId: sourceStopId, mimeType: "image/jpeg" },
        { fileName: "b.jpg", routePointId: null, mimeType: "image/jpeg" },
        { fileName: "c.jpg", routePointId: null, mimeType: "image/jpeg" },
        { fileName: "theme.mp3", routePointId: null, mimeType: "audio/mpeg" },
      ].map((asset, index) => ({
        journeyId: source.id,
        routePointId: asset.routePointId,
        storageDriver: "test",
        storageKey: `${identity.atlasId}/${source.id}/${randomUUID()}`,
        fileName: asset.fileName,
        mimeType: asset.mimeType,
        bytes: 128,
        sortOrder: index,
        uploadedByUserId: identity.userId,
      })))
      .returning({ id: mediaAssets.id, storageKey: mediaAssets.storageKey });
    const [targetExisting] = await db
      .insert(mediaAssets)
      .values({
        journeyId: destination.id,
        routePointId: null,
        storageDriver: "test",
        storageKey: `${identity.atlasId}/${destination.id}/${randomUUID()}`,
        fileName: "existing.jpg",
        mimeType: "image/jpeg",
        bytes: 128,
        sortOrder: 0,
        uploadedByUserId: identity.userId,
      })
      .returning({ id: mediaAssets.id });
    await setJourneyCoverForAtlas(source.id, identity.atlasId, sourceAssets[0].id);
    await setJourneyCoverForAtlas(destination.id, identity.atlasId, targetExisting.id);

    const originalStorageKeys = new Map(sourceAssets.map((asset) => [asset.id, asset.storageKey]));
    const movedIds = [sourceAssets[1].id, sourceAssets[0].id]; // reverse click order on purpose
    const moveResponse = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: source.id,
        targetJourneyId: destination.id,
        assetIds: movedIds,
        routePointId: destinationStopId,
      }),
    });
    expect(moveResponse.status).toBe(200);
    const movedPayload = await moveResponse.json() as {
      sourceJourney: { coverMediaAssetId: string | null; media: Array<{ id: string }> };
      destinationJourney: {
        coverMediaAssetId: string | null;
        media: Array<{ id: string; journeyId: string; routePointId: string | null } & Record<string, unknown>>;
      };
      undo: {
        sourceJourneyId: string;
        targetJourneyId: string;
        assetIds: string[];
        targetRoutePointId: string | null;
        sourceOrder: string[];
        targetOrder: string[];
        sourceCoverMediaAssetId: string | null;
        placements: Array<{ assetId: string; routePointId: string | null }>;
      };
    };
    expect(movedPayload.sourceJourney.coverMediaAssetId).toBeNull();
    expect(movedPayload.destinationJourney.coverMediaAssetId).toBe(targetExisting.id);
    expect(movedPayload.sourceJourney.media.map((asset) => asset.id)).toEqual([
      sourceAssets[2].id,
      sourceAssets[3].id,
    ]);
    expect(movedPayload.destinationJourney.media.map((asset) => asset.id)).toEqual([
      targetExisting.id,
      sourceAssets[0].id,
      sourceAssets[1].id,
    ]);
    for (const asset of movedPayload.destinationJourney.media.filter((asset) => movedIds.includes(asset.id))) {
      expect(asset.journeyId).toBe(destination.id);
      expect(asset.routePointId).toBe(destinationStopId);
      // The owner payload never carries storage internals.
      for (const internal of OWNER_WITHHELD_MEDIA_FIELDS) expect(asset).not.toHaveProperty(internal);
    }
    // A move re-parents rows; it never rewrites where the bytes live.
    expect(await storedStorageKeys(movedIds)).toEqual(new Map(movedIds.map((id) => [id, originalStorageKeys.get(id)])));
    expect(movedPayload.undo).toMatchObject({
      sourceJourneyId: source.id,
      targetJourneyId: destination.id,
      assetIds: [sourceAssets[0].id, sourceAssets[1].id],
      targetRoutePointId: destinationStopId,
      sourceOrder: sourceAssets.map((asset) => asset.id),
      targetOrder: [targetExisting.id, sourceAssets[0].id, sourceAssets[1].id],
      sourceCoverMediaAssetId: sourceAssets[0].id,
    });
    expect(movedPayload.undo.placements).toEqual([
      { assetId: sourceAssets[0].id, routePointId: sourceStopId },
      { assetId: sourceAssets[1].id, routePointId: null },
    ]);

    // A newer source reorder invalidates this older undo. The endpoint must
    // preserve the user's newer order instead of replaying pre-move sourceOrder.
    const reorderedSourceIds = [sourceAssets[3].id, sourceAssets[2].id];
    const reorderAfterMove = await app.request(`${TEST_ORIGIN}/api/uploads/assets/reorder`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ journeyId: source.id, assetIds: reorderedSourceIds }),
    });
    expect(reorderAfterMove.status).toBe(200);
    const staleAfterReorder = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move/undo`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify(movedPayload.undo),
    });
    expect(staleAfterReorder.status).toBe(409);
    const sourceOrderAfterRejectedUndo = await db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(eq(mediaAssets.journeyId, source.id))
      .orderBy(mediaAssets.sortOrder);
    expect(sourceOrderAfterRejectedUndo.map((asset) => asset.id)).toEqual(reorderedSourceIds);

    // Restore the deterministic post-move source order so the original undo
    // remains valid for the success-path assertions below.
    const restorePostMoveOrder = await app.request(`${TEST_ORIGIN}/api/uploads/assets/reorder`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: source.id,
        assetIds: [sourceAssets[2].id, sourceAssets[3].id],
      }),
    });
    expect(restorePostMoveOrder.status).toBe(200);

    // A newer destination-side reclassification also invalidates the older
    // cross-Journey undo instead of silently discarding that new placement.
    const destinationOtherStopId = destination.routePoints[1].id;
    const reclassifiedDestination = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: destination.id,
        assetIds: [sourceAssets[0].id],
        routePointId: destinationOtherStopId,
      }),
    });
    expect(reclassifiedDestination.status).toBe(200);
    const staleAfterDestinationReclassify = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move/undo`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify(movedPayload.undo),
    });
    expect(staleAfterDestinationReclassify.status).toBe(409);
    const [reclassifiedAsset] = await db
      .select({ journeyId: mediaAssets.journeyId, routePointId: mediaAssets.routePointId })
      .from(mediaAssets)
      .where(eq(mediaAssets.id, sourceAssets[0].id));
    expect(reclassifiedAsset).toMatchObject({
      journeyId: destination.id,
      routePointId: destinationOtherStopId,
    });

    // Restore the original post-move placement so the success-path Undo below
    // still exercises a valid descriptor.
    const restoreDestinationPlacement = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: destination.id,
        assetIds: [sourceAssets[0].id],
        routePointId: destinationStopId,
      }),
    });
    expect(restoreDestinationPlacement.status).toBe(200);

    // Reclassification is intentionally a same-Journey move, so it appends the
    // selected asset and therefore changes the destination order. Restore the
    // exact post-move order recorded by the Undo descriptor before asserting
    // that the original descriptor is valid again.
    const restoreDestinationOrder = await app.request(`${TEST_ORIGIN}/api/uploads/assets/reorder`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: destination.id,
        assetIds: movedPayload.undo.targetOrder,
      }),
    });
    expect(restoreDestinationOrder.status).toBe(200);

    // Invalid selection must roll back the entire batch and leave c.jpg in source.
    const invalidBatch = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: source.id,
        targetJourneyId: destination.id,
        assetIds: [sourceAssets[2].id, "00000000-0000-4000-8000-000000000099"],
        routePointId: destinationStopId,
      }),
    });
    expect(invalidBatch.status).toBe(400);

    const invalidTargetPoint = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: source.id,
        targetJourneyId: destination.id,
        assetIds: [sourceAssets[2].id],
        routePointId: sourceStopId,
      }),
    });
    expect(invalidTargetPoint.status).toBe(404);

    const foreignAtlas = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: source.id,
        targetJourneyId: journeyB,
        assetIds: [sourceAssets[2].id],
        routePointId: null,
      }),
    });
    expect(foreignAtlas.status).toBe(404);

    const soundtrack = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: source.id,
        targetJourneyId: destination.id,
        assetIds: [sourceAssets[3].id],
        routePointId: null,
      }),
    });
    expect(soundtrack.status).toBe(400);

    const afterRejectedMoves = await db
      .select({ id: mediaAssets.id, journeyId: mediaAssets.journeyId })
      .from(mediaAssets)
      .where(inArray(mediaAssets.id, [sourceAssets[2].id, sourceAssets[3].id]));
    expect(afterRejectedMoves.every((asset) => asset.journeyId === source.id)).toBe(true);

    const undoResponse = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move/undo`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify(movedPayload.undo),
    });
    expect(undoResponse.status).toBe(200);
    const undone = await undoResponse.json() as {
      sourceJourney: {
        coverMediaAssetId: string | null;
        media: Array<{ id: string; journeyId: string; routePointId: string | null } & Record<string, unknown>>;
      };
      destinationJourney: { coverMediaAssetId: string | null; media: Array<{ id: string }> };
    };
    expect(undone.sourceJourney.coverMediaAssetId).toBe(sourceAssets[0].id);
    expect(undone.sourceJourney.media.map((asset) => asset.id)).toEqual(sourceAssets.map((asset) => asset.id));
    expect(undone.sourceJourney.media.find((asset) => asset.id === sourceAssets[0].id)?.routePointId).toBe(sourceStopId);
    expect(undone.sourceJourney.media.find((asset) => asset.id === sourceAssets[1].id)?.routePointId).toBeNull();
    for (const asset of undone.sourceJourney.media.filter((asset) => movedIds.includes(asset.id))) {
      expect(asset.journeyId).toBe(source.id);
      for (const internal of OWNER_WITHHELD_MEDIA_FIELDS) expect(asset).not.toHaveProperty(internal);
    }
    expect(await storedStorageKeys(movedIds)).toEqual(new Map(movedIds.map((id) => [id, originalStorageKeys.get(id)])));
    expect(undone.destinationJourney.coverMediaAssetId).toBe(targetExisting.id);
    expect(undone.destinationJourney.media.map((asset) => asset.id)).toEqual([targetExisting.id]);

    // The undo descriptor is single-use with respect to ownership; replaying it
    // must conflict instead of partially reordering either Journey.
    const replayUndo = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move/undo`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify(movedPayload.undo),
    });
    expect(replayUndo.status).toBe(409);

    await db.delete(mediaAssets).where(inArray(mediaAssets.id, [
      ...sourceAssets.map((asset) => asset.id),
      targetExisting.id,
    ]));
  });

  it("moves and undoes a full batch at the canonical-order limit without changing another tenant", async () => {
    const source = await createJourneyForAtlas(identity.atlasId, identity.userId, {
      ...baseJourney,
      title: "Large move source",
    });
    const destination = await createJourneyForAtlas(identity.atlasId, identity.userId, {
      ...baseJourney,
      title: "Large move destination",
    });
    if (!source || !destination) throw new Error("Large move fixtures were not created");
    const assets = Array.from({ length: MAX_MOVE_UNDO_ORDER }, (_, index) => ({
      id: randomUUID(),
      journeyId: source.id,
      routePointId: index % 3 === 2 ? null : source.routePoints[index % 3].id,
      storageDriver: "test",
      storageKey: `${identity.atlasId}/${source.id}/${randomUUID()}`,
      fileName: `${index}.jpg`,
      mimeType: "image/jpeg",
      bytes: 128,
      sortOrder: index,
      uploadedByUserId: identity.userId,
    }));
    const [foreign] = await db.insert(mediaAssets).values({
      journeyId: journeyB,
      storageDriver: "test",
      storageKey: `${atlasB}/${journeyB}/${randomUUID()}`,
      fileName: "foreign-batch.jpg",
      mimeType: "image/jpeg",
      bytes: 128,
      sortOrder: 37,
      uploadedByUserId: identity.userId,
    }).returning({ id: mediaAssets.id });

    try {
      for (let offset = 0; offset < assets.length; offset += 1_000) {
        await db.insert(mediaAssets).values(assets.slice(offset, offset + 1_000));
      }
      await setJourneyCoverForAtlas(source.id, identity.atlasId, assets[0].id);
      const movedAssets = assets.slice(0, 256);
      const moveInput = {
        journeyId: source.id,
        targetJourneyId: destination.id,
        assetIds: movedAssets.map((asset) => asset.id).reverse(),
        routePointId: destination.routePoints[0].id,
      };
      const rejected = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
        method: "POST",
        headers: authHeaders(identity.cookie),
        body: JSON.stringify({ ...moveInput, assetIds: [...moveInput.assetIds.slice(1), foreign.id] }),
      });
      expect(rejected.status).toBe(400);

      const moved = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move`, {
        method: "POST",
        headers: authHeaders(identity.cookie),
        body: JSON.stringify(moveInput),
      });
      expect(moved.status).toBe(200);
      const movedPayload = await moved.json() as {
        sourceJourney: Journey;
        destinationJourney: Journey;
        undo: MediaMoveUndo;
      };
      expect(movedPayload.sourceJourney.media.map((asset) => asset.id))
        .toEqual(assets.slice(256).map((asset) => asset.id));
      expect(movedPayload.sourceJourney.media.map((asset) => asset.sortOrder))
        .toEqual(assets.slice(256).map((_, index) => index));
      expect(movedPayload.sourceJourney.coverMediaAssetId).toBeNull();
      expect(movedPayload.destinationJourney.media.map((asset) => asset.id))
        .toEqual(movedAssets.map((asset) => asset.id));
      expect(movedPayload.destinationJourney.media.every((asset, index) =>
        asset.routePointId === moveInput.routePointId && asset.sortOrder === index,
      )).toBe(true);

      const undone = await app.request(`${TEST_ORIGIN}/api/uploads/assets/move/undo`, {
        method: "POST",
        headers: authHeaders(identity.cookie),
        body: JSON.stringify(movedPayload.undo),
      });
      expect(undone.status).toBe(200);
      const undonePayload = await undone.json() as {
        sourceJourney: Journey;
        destinationJourney: Journey;
      };
      expect(undonePayload.sourceJourney.media.map(({ id, routePointId, sortOrder }) => ({ id, routePointId, sortOrder })))
        .toEqual(assets.map(({ id, routePointId, sortOrder }) => ({ id, routePointId, sortOrder })));
      expect(undonePayload.sourceJourney.coverMediaAssetId).toBe(assets[0].id);
      expect(undonePayload.destinationJourney.media).toEqual([]);
      const [foreignAfter] = await db.select({
        journeyId: mediaAssets.journeyId,
        routePointId: mediaAssets.routePointId,
        sortOrder: mediaAssets.sortOrder,
      }).from(mediaAssets).where(eq(mediaAssets.id, foreign.id));
      expect(foreignAfter).toEqual({ journeyId: journeyB, routePointId: null, sortOrder: 37 });
    } finally {
      await db.delete(mediaAssets).where(inArray(mediaAssets.journeyId, [source.id, destination.id]));
      await db.delete(mediaAssets).where(eq(mediaAssets.id, foreign.id));
    }
  }, 30_000);

  it("batch-signs only assets the single read route would authorize", async () => {
    const deleting = await createJourneyForAtlas(identity.atlasId, identity.userId, {
      ...baseJourney, title: "Deleting media batch fixture",
    });
    if (!deleting) throw new Error("Journey fixture was not created");
    await markJourneyForDeletionForAtlas(deleting.id, identity.atlasId);

    const assets = await db.insert(mediaAssets).values(
      [sharedJourneyId, sharedJourneyId, journeyB, deleting.id].map((journeyId) => ({
        journeyId,
        storageDriver: "s3",
        storageKey: `media-batch/${randomUUID()}.jpg`,
        fileName: "fixture.jpg",
        mimeType: "image/jpeg",
        bytes: 128,
        uploadedByUserId: identity.userId,
      })),
    ).returning({ id: mediaAssets.id });
    const [first, second, foreign, removed] = assets.map(({ id }) => id);
    const missing = randomUUID();
    const batch = (assetIds: string[], cookie?: string) => app.request(
      `${TEST_ORIGIN}/api/uploads/assets/read-urls`,
      { method: "POST", headers: authHeaders(cookie), body: JSON.stringify({ assetIds }) },
    );

    try {
      expect((await batch([first])).status).toBe(401);
      const tooMany = await batch(Array.from({ length: MAX_PRIVATE_MEDIA_READ_BATCH + 1 }, () => first), identity.cookie);
      expect(tooMany.status).toBe(400);
      expect(await tooMany.json()).toEqual({ error: "INVALID_MEDIA_READ_REQUEST" });

      const unavailable = await batch([foreign, missing, removed, "malformed"], identity.cookie);
      expect(unavailable.status).toBe(200);
      expect(await unavailable.json()).toEqual({ reads: {} });
      const disabled = await batch([first], identity.cookie);
      expect(disabled.status).toBe(503);
      expect(await disabled.json()).toMatchObject({ error: "STORAGE_UNAVAILABLE" });

      const storage = createS3CompatibleStorage({
        backendId: "s3", bucket: "media-fixtures", region: "us-east-1",
        accessKeyId: "test-access-key", secretAccessKey: "test-secret",
      });
      const sign = vi.spyOn(storage, "createPrivateReadUrl");
      const registry = vi.spyOn(storageRegistry, "getMultipartStorage").mockReturnValue(storage);
      try {
        const response = await batch([first.toUpperCase(), second, first, foreign, missing, removed], identity.cookie);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ reads: {
          [first]: { url: expect.stringContaining("X-Amz-Signature="), expiresAt: expect.any(String) },
          [second]: { url: expect.stringContaining("X-Amz-Signature="), expiresAt: expect.any(String) },
        } });
        expect(sign).toHaveBeenCalledTimes(2);

        for (const id of [foreign, missing, removed]) {
          const single = await app.request(`${TEST_ORIGIN}/api/uploads/assets/${id}/read-url`, {
            headers: authHeaders(identity.cookie),
          });
          expect(single.status).toBe(404);
          expect(await single.json()).toEqual({ error: "MEDIA_NOT_FOUND" });
        }
        const single = await app.request(`${TEST_ORIGIN}/api/uploads/assets/${first}/read-url`, {
          headers: authHeaders(identity.cookie),
        });
        expect(single.status).toBe(200);
        expect(await single.json()).toEqual({ url: expect.stringContaining("X-Amz-Signature="), expiresAt: expect.any(String) });
        expect(sign).toHaveBeenCalledTimes(3);
      } finally {
        registry.mockRestore();
      }
    } finally {
      await db.delete(mediaAssets).where(inArray(mediaAssets.id, [first, second, foreign, removed]));
    }
  });

  it("degrades truthfully when media storage is disabled", async () => {
    const start = await app.request(`${TEST_ORIGIN}/api/uploads/start`, {
      method: "POST",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({
        journeyId: sharedJourneyId,
        fileName: "memory.jpg",
        mimeType: "image/jpeg",
        bytes: 128,
      }),
    });
    expect(start.status).toBe(503);
    await expect(start.json()).resolves.toMatchObject({
      error: "STORAGE_UNAVAILABLE",
    });

    const read = await app.request(
      `${TEST_ORIGIN}/api/uploads/assets/00000000-0000-4000-8000-000000000099/read-url`,
      { headers: authHeaders(identity.cookie) },
    );
    expect(read.status).toBe(404);
    const remove = await app.request(
      `${TEST_ORIGIN}/api/uploads/assets/00000000-0000-4000-8000-000000000099`,
      { method: "DELETE", headers: authHeaders(identity.cookie) },
    );
    expect(remove.status).toBe(404);
  });

  it("degrades truthfully when location search is disabled", async () => {
    const search = await app.request(
      `${TEST_ORIGIN}/api/locations/search?q=Singapore`,
      { headers: authHeaders(identity.cookie) },
    );
    expect(search.status).toBe(503);
    await expect(search.json()).resolves.toMatchObject({
      error: "LOCATION_SEARCH_UNAVAILABLE",
    });

    const reverse = await app.request(
      `${TEST_ORIGIN}/api/locations/reverse?latitude=22.5&longitude=114.05`,
      { headers: authHeaders(identity.cookie) },
    );
    expect(reverse.status).toBe(503);

    const invalidReverse = await app.request(
      `${TEST_ORIGIN}/api/locations/reverse?latitude=&longitude=114.05`,
      { headers: authHeaders(identity.cookie) },
    );
    expect(invalidReverse.status).toBe(400);
    await expect(invalidReverse.json()).resolves.toMatchObject({
      error: "INVALID_LOCATION_COORDINATES",
    });
  });

  it("POSTs a new Journey with client-stable Stop ownership and rejects cross-Journey id collisions (#514)", async () => {
    const stopId = randomUUID();
    const childId = randomUUID();
    const routePoints = [
      {
        ...baseJourney.routePoints[0],
        id: stopId,
        label: "Created stop",
        isStop: true,
      },
      {
        ...baseJourney.routePoints[1],
        id: childId,
        label: "Created via",
        isStop: false,
        stayAnchorRoutePointId: stopId,
      },
    ];
    const created = await app.request(
      `${TEST_ORIGIN}/api/journeys`,
      {
        method: "POST",
        headers: authHeaders(identity.cookie),
        body: JSON.stringify({ ...baseJourney, title: "Stable owned create", routePoints }),
      },
    );
    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toMatchObject({
      journey: {
        routePoints: [
          { id: stopId, isStop: true },
          { id: childId, isStop: false, stayAnchorRoutePointId: stopId },
        ],
      },
    });

    const collision = await app.request(
      `${TEST_ORIGIN}/api/journeys`,
      {
        method: "POST",
        headers: authHeaders(identity.cookie),
        body: JSON.stringify({
          ...baseJourney,
          title: "Stable id collision",
          routePoints: [
            routePoints[0],
            { ...routePoints[1], id: randomUUID() },
          ],
        }),
      },
    );
    expect(collision.status).toBe(409);
    await expect(collision.json()).resolves.toMatchObject({
      error: "JOURNEY_ROUTE_POINT_ID_CONFLICT",
    });
  });
  it("updates and then deletes the current atlas through the tenant API", async () => {
    const patch = await app.request(`${TEST_ORIGIN}/api/atlases/current`, {
      method: "PATCH",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ title: "Renamed Atlas", dedication: "still private" }),
    });
    expect(patch.status).toBe(200);
    await expect(patch.json()).resolves.toMatchObject({
      atlas: { title: "Renamed Atlas", dedication: "still private" },
    });

    const invalid = await app.request(`${TEST_ORIGIN}/api/atlases/current`, {
      method: "PATCH",
      headers: authHeaders(identity.cookie),
      body: JSON.stringify({ title: "", dedication: "" }),
    });
    expect(invalid.status).toBe(400);

    // Deletion fails closed while any stored object cannot be cleaned up.
    const [blockingAsset] = await db
      .insert(mediaAssets)
      .values({
        journeyId: sharedJourneyId,
        routePointId: null,
        storageDriver: "unavailable-backend",
        storageKey: `${identity.atlasId}/blocking.jpg`,
        fileName: "blocking.jpg",
        mimeType: "image/jpeg",
        bytes: 128,
        sortOrder: 0,
        uploadedByUserId: identity.userId,
      })
      .returning({ id: mediaAssets.id });
    const blocked = await app.request(
      `${TEST_ORIGIN}/api/atlases/current`,
      { method: "DELETE", headers: authHeaders(identity.cookie) },
    );
    expect(blocked.status).toBe(503);
    await expect(blocked.json()).resolves.toMatchObject({
      error: "STORAGE_UNAVAILABLE",
    });
    await db.delete(mediaAssets).where(eq(mediaAssets.id, blockingAsset.id));

    const deleteResponse = await app.request(
      `${TEST_ORIGIN}/api/atlases/current`,
      { method: "DELETE", headers: authHeaders(identity.cookie) },
    );
    expect(deleteResponse.status).toBe(204);
    const afterDelete = await app.request(`${TEST_ORIGIN}/api/atlases/current`, {
      headers: authHeaders(identity.cookie),
    });
    expect(afterDelete.status).toBe(404);
    const journeysAfterDelete = await app.request(`${TEST_ORIGIN}/api/journeys`, {
      headers: authHeaders(identity.cookie),
    });
    expect(journeysAfterDelete.status).toBe(404);
  });
});

describe("tenant-scoped journey repository", () => {
  it("never lists journeys from another atlas", async () => {
    const visible = await listJourneysForAtlas(atlasA);
    expect(visible.map((journey) => journey.title)).toEqual(["Only A"]);
  });

  it("loads only requested live Journeys with their own ordered route and media", async () => {
    const [atlas] = await db.insert(atlases).values({
      organizationId: `batch-journey-read-${randomUUID()}`,
      title: "Batched reads",
    }).returning({ id: atlases.id });
    atlasIds.push(atlas.id);
    const [early, late, unrequested, deleting] = await Promise.all([
      ["Early", "2026-08-09"],
      ["Late", "2026-08-11"],
      ["Unrequested", "2026-08-10"],
      ["Deleting", "2026-08-10"],
    ].map(([title, startedOn]) => createJourneyForAtlas(atlas.id, "batch-reader", {
      ...baseJourney,
      title,
      startedOn,
    })));
    if (!early || !late || !unrequested || !deleting) {
      throw new Error("Batched Journey fixtures were not created");
    }
    await markJourneyForDeletionForAtlas(deleting.id, atlas.id);
    const assets = await db.insert(mediaAssets).values([
      { journeyId: late.id, routePointId: null, sortOrder: 3, fileName: "last.jpg" },
      { journeyId: late.id, routePointId: late.routePoints[0].id, sortOrder: 0, fileName: "first.jpg" },
      { journeyId: early.id, routePointId: early.routePoints[1].id, sortOrder: 4, fileName: "early.jpg" },
    ].map((asset) => ({
      ...asset,
      storageDriver: "test",
      storageKey: `${atlas.id}/${randomUUID()}`,
      mimeType: "image/jpeg",
      bytes: 128,
      uploadedByUserId: "batch-reader",
    }))).returning({ id: mediaAssets.id });

    expect(await getJourneysForAtlas([], atlas.id)).toEqual([]);
    expect(await getJourneysForAtlas([journeyB, deleting.id, randomUUID()], atlas.id)).toEqual([]);
    const loaded = await getJourneysForAtlas([
      late.id, early.id, late.id, journeyB, deleting.id, randomUUID(),
    ], atlas.id);
    expect(loaded.map((journey) => journey.id)).toEqual([early.id, late.id]);
    expect(loaded.map((journey) => journey.routePoints.map((point) => point.id)))
      .toEqual([early.routePoints.map((point) => point.id), late.routePoints.map((point) => point.id)]);
    expect(loaded.map((journey) => journey.media.map((asset) => asset.id)))
      .toEqual([[assets[2].id], [assets[1].id, assets[0].id]]);
  });

  it("cannot update a journey through another atlas id", async () => {
    const result = await updateJourneyForAtlas(journeyB, atlasA, {
      ...baseJourney,
      title: "Leaked update",
      revision: 1,
    });
    expect(result).toBeUndefined();

    const [unchanged] = await db
      .select({ title: journeys.title })
      .from(journeys)
      .where(eq(journeys.id, journeyB));
    expect(unchanged.title).toBe("Only B");
  });

  it("scopes deletion intent and hides the journey from active reads", async () => {
    const created = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Pending deletion",
    });
    if (!created) throw new Error("Journey fixture was not created");

    await expect(
      markJourneyForDeletionForAtlas(created.id, atlasB),
    ).resolves.toBeUndefined();
    await expect(
      markJourneyForDeletionForAtlas(created.id, atlasA),
    ).resolves.toEqual({ id: created.id });

    const visible = await listJourneysForAtlas(atlasA);
    expect(visible.some((journey) => journey.id === created.id)).toBe(false);
    await expect(updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Should stay hidden",
      revision: created.revision,
    })).resolves.toBeUndefined();
    await expect(
      getJourneyDeletionCandidateForAtlas(created.id, atlasA),
    ).resolves.toMatchObject({ id: created.id, media: [], uploads: [] });

    const immediateCandidates = await listJourneysPendingDeletion();
    expect(immediateCandidates.some((candidate) => candidate.id === created.id)).toBe(false);
    await db
      .update(journeys)
      .set({ deletionStartedAt: new Date(Date.now() - JOURNEY_DELETION_GRACE_MS - 1_000) })
      .where(eq(journeys.id, created.id));
    const afterGraceCandidates = await listJourneysPendingDeletion();
    expect(afterGraceCandidates.some((candidate) => candidate.id === created.id)).toBe(true);
    await expect(restoreJourneyForAtlas(created.id, atlasA)).resolves.toBeUndefined();

    await expect(restoreJourneyForAtlas(created.id, atlasB)).resolves.toBeUndefined();
    await db
      .update(journeys)
      .set({ deletionStartedAt: new Date() })
      .where(eq(journeys.id, created.id));
    await expect(restoreJourneyForAtlas(created.id, atlasA)).resolves.toMatchObject({
      id: created.id,
      title: "Pending deletion",
    });
    await expect(getJourneyDeletionCandidateForAtlas(created.id, atlasA)).resolves.toBeUndefined();
  });

  it("prevents upload finalization after deletion begins", async () => {
    const journey = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Deletion versus completion",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const [upload] = await db
      .insert(mediaUploads)
      .values({
        atlasId: atlasA,
        journeyId: journey.id,
        storageDriver: "test",
        storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
        providerUploadId: randomUUID(),
        fileName: "blocked.jpg",
        mimeType: "image/jpeg",
        bytes: 128,
        partSize: 128,
        partCount: 1,
        status: "finalizing",
        createdByUserId: "user-a",
      })
      .returning();

    await markJourneyForDeletionForAtlas(journey.id, atlasA);
    await expect(finalizeUpload(upload)).rejects.toThrow(
      "Upload journey no longer exists",
    );

    const [assetCount] = await db
      .select({ value: count() })
      .from(mediaAssets)
      .where(eq(mediaAssets.journeyId, journey.id));
    expect(assetCount.value).toBe(0);
  });

  it("atomically replaces and preserves route order", async () => {
    const created = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Route edit",
    });
    if (!created) throw new Error("Journey fixture was not created");
    const originalIds = created.routePoints.map((point) => point.id);
    const updated = await updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Route edit",
      revision: created.revision,
      routePoints: [...created.routePoints]
        .reverse()
        .map(({ id, latitude, longitude, label, isStop }) => ({
          id,
          latitude,
          longitude,
          label,
          isStop,
          occurredAt: null,
        })),
    });
    expect(updated?.routePoints.map((point) => point.sortOrder)).toEqual([0, 1]);
    expect(updated?.routePoints.map((point) => point.label)).toEqual(["", "Singapore"]);
    expect(updated?.routePoints.map((point) => point.id)).toEqual([...originalIds].reverse());

    await expect(updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Stale route edit",
      revision: created.revision,
    })).rejects.toBeInstanceOf(JourneyRouteChangedError);

    const [foreignJourney] = await listJourneysForAtlas(atlasB);
    await expect(updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Route edit",
      revision: updated!.revision,
      routePoints: [{
        ...baseJourney.routePoints[0],
        id: foreignJourney.routePoints[0].id,
      }],
    })).rejects.toBeInstanceOf(JourneyRouteChangedError);
  });


  it("accepts a client-stable id for a new Stop so a child can persist exact ownership (#514)", async () => {
    const created = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Owned route edit",
    });
    if (!created) throw new Error("Journey fixture was not created");
    const newStopId = "55555555-5555-4555-8555-555555555555";
    const childId = "66666666-6666-4666-8666-666666666666";
    const updated = await updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Owned route edit",
      revision: created.revision,
      routePoints: [
        {
          id: newStopId,
          latitude: 22.31,
          longitude: 114.17,
          label: "New stop",
          isStop: true,
          occurredAt: new Date("2026-09-02T01:00:00Z"),
        },
        {
          id: childId,
          latitude: 22.32,
          longitude: 114.18,
          label: "Owned via",
          isStop: false,
          occurredAt: new Date("2026-09-02T02:00:00Z"),
          stayAnchorRoutePointId: newStopId,
        },
      ],
    });
    expect(updated?.routePoints.map((point) => point.id)).toEqual([newStopId, childId]);
    expect(updated?.routePoints[1].stayAnchorRoutePointId).toBe(newStopId);
  });

  it("rejects stale persisted Stop ownership when an older PATCH omits the field (#514)", async () => {
    const created = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Owned route legacy patch",
    });
    if (!created) throw new Error("Journey fixture was not created");
    const targetId = created.routePoints[0].id;
    const anchored = await updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Owned route legacy patch",
      revision: created.revision,
      routePoints: created.routePoints.map(({ id, latitude, longitude, label, isStop, occurredAt }, index) => ({
        id,
        latitude,
        longitude,
        label,
        isStop,
        occurredAt,
        stayAnchorRoutePointId: index === 1 ? targetId : null,
      })),
    });
    if (!anchored) throw new Error("Anchored Journey fixture was not updated");
    expect(anchored.routePoints[1].stayAnchorRoutePointId).toBe(targetId);

    const omitOwnership = ({ id, latitude, longitude, label, isStop, occurredAt }: typeof anchored.routePoints[number]) => ({
      id,
      latitude,
      longitude,
      label,
      isStop,
      occurredAt,
    });
    await expect(updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Legacy demotion must conflict",
      revision: anchored.revision,
      routePoints: anchored.routePoints.map((point, index) => ({
        ...omitOwnership(point),
        isStop: index === 0 ? false : point.isStop,
      })),
    })).rejects.toBeInstanceOf(JourneyRouteChangedError);

    await expect(updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Legacy deletion must conflict",
      revision: anchored.revision,
      routePoints: [omitOwnership(anchored.routePoints[1])],
    })).rejects.toBeInstanceOf(JourneyRouteChangedError);

    const [afterRejectedWrites] = await getJourneysForAtlas([created.id], atlasA);
    expect(afterRejectedWrites?.routePoints[0].isStop).toBe(true);
    expect(afterRejectedWrites?.routePoints[1].stayAnchorRoutePointId).toBe(targetId);
  });

  it("preserves route-point notes across edits and clears them explicitly (#10)", async () => {
    const created = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Noted route",
      routePoints: baseJourney.routePoints.map((point, index) => ({
        ...point,
        note: index === 0 ? "第一次看到雪山的时候，风很大。" : null,
      })),
    });
    if (!created) throw new Error("Journey fixture was not created");
    const pointA = created.routePoints[0];
    const pointB = created.routePoints[1];

    // Notes round-trip through create/read.
    expect(pointA.note).toBe("第一次看到雪山的时候，风很大。");
    expect(pointB.note).toBeNull();

    // A full replace that echoes the notes back preserves them; editing other
    // fields never clears what the client carried.
    const edited = await updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Noted route (edited)",
      revision: created.revision,
      routePoints: created.routePoints.map(({ id, latitude, longitude, label, isStop, occurredAt, note }) => ({
        id,
        latitude,
        longitude,
        label,
        isStop,
        occurredAt,
        note: note ?? null,
      })),
    });
    expect(edited?.title).toBe("Noted route (edited)");
    expect(edited?.routePoints[0].note).toBe("第一次看到雪山的时候，风很大。");

    // Explicit null clears a note.
    const cleared = await updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Noted route (edited)",
      revision: edited!.revision,
      routePoints: edited!.routePoints.map(({ id, latitude, longitude, label, isStop, occurredAt }) => ({
        id,
        latitude,
        longitude,
        label,
        isStop,
        occurredAt,
        note: null,
      })),
    });
    expect(cleared?.routePoints[0].note).toBeNull();
    expect(cleared?.routePoints[1].note).toBeNull();
  });

  it("keeps existing route-point notes when an update omits the note field (review P1)", async () => {
    const created = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Omitted note",
      routePoints: baseJourney.routePoints.map((point, index) => ({
        ...point,
        note: index === 0 ? "这句必须留下" : null,
      })),
    });
    if (!created) throw new Error("Journey fixture was not created");

    // An older/partial client updates the route but does not send `note` at
    // all. The stored note must survive — only explicit null/empty clears.
    const updated = await updateJourneyForAtlas(created.id, atlasA, {
      ...baseJourney,
      title: "Omitted note (edited)",
      revision: created.revision,
      routePoints: created.routePoints.map(({ id, latitude, longitude, label, isStop, occurredAt }) => ({
        id,
        latitude,
        longitude,
        label,
        isStop,
        occurredAt,
        // note deliberately omitted
      })),
    });
    expect(updated?.title).toBe("Omitted note (edited)");
    expect(updated?.routePoints[0].note).toBe("这句必须留下");
    expect(updated?.routePoints[1].note).toBeNull();
  });

  it("serializes media finalization into a stable story order", async () => {
    const journey = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Ordered story",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const uploads = await db
      .insert(mediaUploads)
      .values(["first.jpg", "second.mp4"].map((fileName) => ({
        atlasId: atlasA,
        journeyId: journey.id,
        routePointId: journey.routePoints[0].id,
        storageDriver: "test",
        storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
        providerUploadId: randomUUID(),
        fileName,
        mimeType: fileName.endsWith(".jpg") ? "image/jpeg" : "video/mp4",
        bytes: 128,
        partSize: 128,
        partCount: 1,
        status: "finalizing",
        createdByUserId: "user-a",
      })))
      .returning();

    await Promise.all(uploads.map((upload) => finalizeUpload(upload)));

    const listed = await listJourneysForAtlas(atlasA);
    const ordered = listed.find((candidate) => candidate.id === journey.id);
    expect(ordered?.media.map((asset) => asset.sortOrder)).toEqual([0, 1]);
    expect(new Set(ordered?.media.map((asset) => asset.fileName))).toEqual(
      new Set(["first.jpg", "second.mp4"]),
    );
    expect(new Set(ordered?.media.map((asset) => asset.routePointId))).toEqual(
      new Set([journey.routePoints[0].id]),
    );
  });

  it("deduplicates identical media content within a journey", async () => {
    const journey = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Dedup story",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const hash = "c".repeat(64);
    const uploads = await db
      .insert(mediaUploads)
      .values(["first.jpg", "second.jpg"].map((fileName) => ({
        atlasId: atlasA,
        journeyId: journey.id,
        storageDriver: "test",
        storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
        providerUploadId: randomUUID(),
        fileName,
        mimeType: "image/jpeg",
        bytes: 128,
        contentHash: hash,
        partSize: 128,
        partCount: 1,
        status: "finalizing",
        createdByUserId: "user-a",
      })))
      .returning();

    const first = await finalizeUpload(uploads[0]);
    const second = await finalizeUpload(uploads[1]);

    expect(second.id).toBe(first.id);
    const [assetCount] = await db
      .select({ value: count() })
      .from(mediaAssets)
      .where(eq(mediaAssets.journeyId, journey.id));
    expect(assetCount.value).toBe(1);
    const [completedUpload] = await db
      .select()
      .from(mediaUploads)
      .where(eq(mediaUploads.id, uploads[1].id));
    expect(completedUpload.mediaAssetId).toBe(first.id);
  });

  it("does not trust equal client declarations when durable-byte identities differ", async () => {
    const journey = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Declared hash is only a hint",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const declaredHash = "a".repeat(64);
    const [firstUpload, secondUpload] = await db
      .insert(mediaUploads)
      .values(["first.jpg", "second.jpg"].map((fileName) => ({
        atlasId: atlasA,
        journeyId: journey.id,
        routePointId: null,
        storageDriver: "test",
        storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
        providerUploadId: randomUUID(),
        fileName,
        mimeType: "image/jpeg",
        bytes: 128,
        contentHash: declaredHash,
        partSize: 128,
        partCount: 1,
        status: "finalizing",
        createdByUserId: "user-a",
      })))
      .returning();

    const firstVerifiedHash = "1".repeat(64);
    const secondVerifiedHash = "2".repeat(64);
    const first = await finalizeVerifiedUpload(firstUpload, firstVerifiedHash);
    const second = await finalizeVerifiedUpload(secondUpload, secondVerifiedHash);

    expect(second.id).not.toBe(first.id);
    expect(first.contentHash).toBe(firstVerifiedHash);
    expect(second.contentHash).toBe(secondVerifiedHash);
    expect(first.contentHashVerified).toBe(true);
    expect(second.contentHashVerified).toBe(true);
  });

  it("does not deduplicate against a legacy unverified persisted hash", async () => {
    const journey = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Unverified legacy identity",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const verifiedHash = "3".repeat(64);
    const [legacy] = await db.insert(mediaAssets).values({
      journeyId: journey.id,
      routePointId: null,
      storageDriver: "test",
      storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
      fileName: "legacy.jpg",
      mimeType: "image/jpeg",
      bytes: 128,
      contentHash: verifiedHash,
      sortOrder: 0,
      uploadedByUserId: "user-a",
    }).returning();
    const [upload] = await db.insert(mediaUploads).values({
      atlasId: atlasA,
      journeyId: journey.id,
      routePointId: null,
      storageDriver: "test",
      storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
      providerUploadId: randomUUID(),
      fileName: "new.jpg",
      mimeType: "image/jpeg",
      bytes: 128,
      contentHash: verifiedHash,
      partSize: 128,
      partCount: 1,
      status: "finalizing",
      createdByUserId: "user-a",
    }).returning();

    const created = await finalizeVerifiedUpload(upload, verifiedHash);
    expect(created.id).not.toBe(legacy.id);
    expect(legacy.contentHashVerified).toBe(false);
    expect(created.contentHashVerified).toBe(true);
  });

  it("never deduplicates a soundtrack onto identical visual content", async () => {
    const journey = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Same bytes, two kinds",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    // One MP4 can be stored as the journey's video and, later, as its
    // soundtrack. Content hashing alone would collapse them into one row.
    const hash = "d".repeat(64);
    const [videoUpload, audioUpload] = await db
      .insert(mediaUploads)
      .values([
        { fileName: "passage.mp4", mimeType: "video/mp4" },
        { fileName: "passage.m4a", mimeType: "audio/mp4" },
      ].map(({ fileName, mimeType }) => ({
        atlasId: atlasA,
        journeyId: journey.id,
        storageDriver: "test",
        storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
        providerUploadId: randomUUID(),
        fileName,
        mimeType,
        bytes: 128,
        contentHash: hash,
        partSize: 128,
        partCount: 1,
        status: "finalizing",
        createdByUserId: "user-a",
      })))
      .returning();

    const video = await finalizeUpload(videoUpload);
    const audio = await finalizeUpload(audioUpload);

    expect(audio.id).not.toBe(video.id);
    expect(audio.mimeType).toBe("audio/mp4");
    expect(video.mimeType).toBe("video/mp4");
    const [assetCount] = await db
      .select({ value: count() })
      .from(mediaAssets)
      .where(eq(mediaAssets.journeyId, journey.id));
    expect(assetCount.value).toBe(2);

    // A second soundtrack upload of the same audio bytes still deduplicates
    // inside its own kind, which is what keeps replacement idempotent.
    const [repeatUpload] = await db
      .insert(mediaUploads)
      .values({
        atlasId: atlasA,
        journeyId: journey.id,
        storageDriver: "test",
        storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
        providerUploadId: randomUUID(),
        fileName: "passage.m4a",
        mimeType: "audio/mp4",
        bytes: 128,
        contentHash: hash,
        partSize: 128,
        partCount: 1,
        status: "finalizing",
        createdByUserId: "user-a",
      })
      .returning();
    expect((await finalizeUpload(repeatUpload)).id).toBe(audio.id);
  });

  it("allows the same media bytes at different route points, dedupes within one point", async () => {
    const journey = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "One file, two stops",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const pointA = journey.routePoints[0].id;
    const pointB = journey.routePoints[1].id;
    if (!pointA || !pointB) throw new Error("Journey fixture lacks two route points");
    const hash = "e".repeat(64);

    const insertUpload = (routePointId: string | null, fileName: string) =>
      db
        .insert(mediaUploads)
        .values({
          atlasId: atlasA,
          journeyId: journey.id,
          routePointId,
          storageDriver: "test",
          storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
          providerUploadId: randomUUID(),
          fileName,
          mimeType: "image/jpeg",
          bytes: 128,
          contentHash: hash,
          partSize: 128,
          partCount: 1,
          status: "finalizing",
          createdByUserId: "user-a",
        })
        .returning();

    // Same hash at point A, then at point B: two distinct assets.
    const [uploadA] = await insertUpload(pointA, "group.jpg");
    const assetA = await finalizeUpload(uploadA);
    const [uploadB] = await insertUpload(pointB, "group.jpg");
    const assetB = await finalizeUpload(uploadB);

    expect(assetA.id).not.toBe(assetB.id);
    expect(assetA.routePointId).toBe(pointA);
    expect(assetB.routePointId).toBe(pointB);

    // Re-uploading the same bytes at point A still dedupes to asset A.
    const [repeatA] = await insertUpload(pointA, "group-copy.jpg");
    expect((await finalizeUpload(repeatA)).id).toBe(assetA.id);

    // A journey-scoped upload (routePointId = null) of the same hash must not
    // reuse either route-point asset.
    const [journeyScoped] = await insertUpload(null, "group-journey.jpg");
    const journeyScopedAsset = await finalizeUpload(journeyScoped);
    expect(journeyScopedAsset.id).not.toBe(assetA.id);
    expect(journeyScopedAsset.id).not.toBe(assetB.id);
    expect(journeyScopedAsset.routePointId).toBeNull();

    const [assetCount] = await db
      .select({ value: count() })
      .from(mediaAssets)
      .where(eq(mediaAssets.journeyId, journey.id));
    expect(assetCount.value).toBe(3);
  });

  it("applies route-point scoping to video dedupe as well", async () => {
    const journey = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "One clip, two stops",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const pointA = journey.routePoints[0].id;
    const pointB = journey.routePoints[1].id;
    if (!pointA || !pointB) throw new Error("Journey fixture lacks two route points");
    const hash = "f".repeat(64);

    const insertUpload = (routePointId: string | null) =>
      db
        .insert(mediaUploads)
        .values({
          atlasId: atlasA,
          journeyId: journey.id,
          routePointId,
          storageDriver: "test",
          storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
          providerUploadId: randomUUID(),
          fileName: "clip.mp4",
          mimeType: "video/mp4",
          bytes: 128,
          contentHash: hash,
          partSize: 128,
          partCount: 1,
          status: "finalizing",
          createdByUserId: "user-a",
        })
        .returning();

    const [uploadA] = await insertUpload(pointA);
    const assetA = await finalizeUpload(uploadA);
    const [uploadB] = await insertUpload(pointB);
    const assetB = await finalizeUpload(uploadB);

    expect(assetA.id).not.toBe(assetB.id);
    expect(assetA.routePointId).toBe(pointA);
    expect(assetB.routePointId).toBe(pointB);
  });

  it("sets and clears an explicit journey cover, rejecting foreign or audio assets (#14)", async () => {
    const journey = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Cover story",
    });
    if (!journey) throw new Error("Journey fixture was not created");
    const pointA = journey.routePoints[0].id;
    if (!pointA) throw new Error("Journey fixture lacks a route point");

    const makeUpload = (fileName: string, mimeType: string, pointId: string | null) =>
      db
        .insert(mediaUploads)
        .values({
          atlasId: atlasA,
          journeyId: journey.id,
          routePointId: pointId,
          storageDriver: "test",
          storageKey: `${atlasA}/${journey.id}/${randomUUID()}`,
          providerUploadId: randomUUID(),
          fileName,
          mimeType,
          bytes: 128,
          partSize: 128,
          partCount: 1,
          status: "finalizing",
          createdByUserId: "user-a",
        })
        .returning();

    const [photoUpload] = await makeUpload("photo.jpg", "image/jpeg", pointA);
    const photo = await finalizeUpload(photoUpload);
    const [audioUpload] = await makeUpload("track.mp3", "audio/mpeg", null);
    const audio = await finalizeUpload(audioUpload);

    // A visual asset of this journey becomes the cover.
    const withCover = await setJourneyCoverForAtlas(journey.id, atlasA, photo.id);
    expect(withCover?.coverMediaAssetId).toBe(photo.id);

    // A soundtrack can never be the cover; the journey keeps its current cover.
    const rejectedAudio = await setJourneyCoverForAtlas(journey.id, atlasA, audio.id);
    expect(rejectedAudio?.id).toBe(journey.id);
    expect(rejectedAudio?.coverMediaAssetId).toBe(photo.id);

    // A foreign journey's asset is rejected.
    const other = await createJourneyForAtlas(atlasA, "user-a", {
      ...baseJourney,
      title: "Other cover",
    });
    if (!other) throw new Error("Other journey fixture was not created");
    const otherPhoto = await finalizeUpload(
      (await db
        .insert(mediaUploads)
        .values({
          atlasId: atlasA,
          journeyId: other.id,
          routePointId: other.routePoints[0]?.id ?? null,
          storageDriver: "test",
          storageKey: `${atlasA}/${other.id}/${randomUUID()}`,
          providerUploadId: randomUUID(),
          fileName: "other.jpg",
          mimeType: "image/jpeg",
          bytes: 128,
          partSize: 128,
          partCount: 1,
          status: "finalizing",
          createdByUserId: "user-a",
        })
        .returning())[0],
    );
    const rejectedForeign = await setJourneyCoverForAtlas(journey.id, atlasA, otherPhoto.id);
    expect(rejectedForeign?.coverMediaAssetId).toBe(photo.id);

    // Clearing works.
    const cleared = await setJourneyCoverForAtlas(journey.id, atlasA, null);
    expect(cleared?.coverMediaAssetId).toBeNull();
    expect(cleared?.id).toBe(journey.id);
  });
});
