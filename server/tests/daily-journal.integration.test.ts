import { randomUUID } from "node:crypto";
import { createEmailVerificationToken } from "better-auth/api";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { serverConfig } from "../config";
import { atlases, journeys, journeyJournals, mediaAssets } from "../db/app-schema";
import { organization as authOrganizations, rateLimit, user as authUsers, member } from "../db/auth-schema";
import { db, pool } from "../db/client";
import { proposeJournalHotels, signHotelPlan, verifyHotelPlan } from "../itinerary/journal-hotel-tools";
import type { LocationSearch } from "../location/location-search";
import { writeDailyJournal } from "../repositories/daily-journal-repository";
import { createJourneyForAtlas, getJourneyForAtlas } from "../repositories/journey-repository";
import { parseJourneyInput } from "../routes/journeys";
import { previewJournalImport, type DailyJournal } from "../../src/journey/dailyJournal";
vi.mock("../location/create-location-search", () => ({ createLocationSearch: () => ({ driver: "mock", attribution: null, reverse: vi.fn(),
  search: vi.fn(async () => [{ id: "provider-star", label: "星桥酒店", context: "虚构城，中心路", countryCode: "ZZ", latitude: 10, longitude: 20, category: "tourism:hotel" }]) }) }));
const TEST_ORIGIN = "http://127.0.0.1:5173";
const atlasIds: string[] = [], authOrganizationIds: string[] = [], authUserEmails: string[] = [];
function authHeaders(cookie?: string) { return { "content-type": "application/json", origin: TEST_ORIGIN, ...(cookie ? { cookie } : {}) }; }
async function createAuthenticatedAtlas(label: string) {
  const email = `${label}-${randomUUID()}@example.test`;
  const password = "test-only-password-123";
  authUserEmails.push(email);
  await db.delete(rateLimit);
  const signUp = await app.request(`${TEST_ORIGIN}/api/auth/sign-up/email`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ name: label, email, password }),
  });
  expect(signUp.status).toBe(200);
  const token = await createEmailVerificationToken(serverConfig.authSecret, email);
  const verification = await app.request(
    `${TEST_ORIGIN}/api/auth/verify-email?token=${encodeURIComponent(token)}`,
    { headers: authHeaders() },
  );
  expect(verification.status).toBe(200);

  const signIn = await app.request(`${TEST_ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ email, password }),
  });
  expect(signIn.status).toBe(200);
  const cookie = signIn.headers
    .get("set-cookie")
    ?.match(/(?:__Secure-)?startrips\.session_token=[^;,\s]+/)?.[0];
  expect(cookie).toBeTruthy();
  const { user } = await signIn.json() as { user: { id: string } };

  const orgResponse = await app.request(
    `${TEST_ORIGIN}/api/auth/organization/create`,
    {
      method: "POST",
      headers: authHeaders(cookie!),
      body: JSON.stringify({
        name: `${label} Atlas`,
        slug: `${label.toLowerCase()}-${randomUUID()}`,
      }),
    },
  );
  expect(orgResponse.status).toBe(200);
  const organization = await orgResponse.json() as { id: string };
  authOrganizationIds.push(organization.id);

  const bootstrap = await app.request(`${TEST_ORIGIN}/api/atlases/bootstrap`, {
    method: "POST",
    headers: authHeaders(cookie!),
    body: JSON.stringify({ title: `${label} Atlas`, dedication: "private" }),
  });
  expect([200, 201]).toContain(bootstrap.status);
  const payload = await bootstrap.json() as { atlas: { id: string } };
  atlasIds.push(payload.atlas.id);
  return { cookie: cookie!, userId: user.id, atlasId: payload.atlas.id };
}

let owner: Awaited<ReturnType<typeof createAuthenticatedAtlas>>;
let other: typeof owner;
let journeyId: string;
let pointId: string;
let foreignPointId: string;
let otherJourneyId: string;
let foreignMediaId: string;
const chapters = previewJournalImport("2027-04-03\n23:30 她出发\n18:20 她抵达\n计划公园取消\n长文：" + "沿途记录。".repeat(1200), "2027-04-03");
function request(path = "", method = "GET", cookie = owner.cookie, body?: unknown) {
  return app.request(`${TEST_ORIGIN}/api/journeys/${journeyId}/journal${path}`, { method, headers: authHeaders(cookie), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function stageHotelFixture(count: number, names: string[], context = "Synthetic City", reuseFirst = false) {
  const journey = (await createJourneyForAtlas(owner.atlasId, owner.userId, {
    title: "Synthetic hotel route limits", startedOn: "2027-05-01", endedOn: null, note: "", lightColor: "#ffffff",
    routePoints: Array.from({ length: count }, (_, index) => ({
      label: reuseFirst && index === 0 ? names[0] : `Stop ${index + 1}`,
      latitude: 10, longitude: index / 100, isStop: true, occurredAt: null,
    })),
  }))!;
  const source = names.map(name => `We checked in at ${name} in Synthetic City.`).join("\n");
  const imported = previewJournalImport(`2027-05-01\n${source}`, "2027-05-01");
  const journal = (await writeDailyJournal(journey.id, owner.atlasId, 0, imported, undefined, imported.map(c => c.id)))!;
  const hotels = journal.chapters[0].events.map((event, index) => {
    const name = names[index];
    const locationIndex = names.indexOf(name);
    return {
      eventId: event.id, evidence: event.source, label: name, sourceName: name, searchName: name,
      context, sourceArea: "", latitude: 10, longitude: reuseFirst ? 0 : 1 + locationIndex,
      providerId: `synthetic-${locationIndex}`, existingPointId: reuseFirst ? journey.routePoints[0].id : null,
    };
  });
  const url = `${TEST_ORIGIN}/api/journeys/${journey.id}`;
  const token = signHotelPlan({
    atlasId: owner.atlasId, journeyId: journey.id, journalRevision: journal.revision,
    journeyRevision: journey.revision, expires: Date.now() + 60000, hotels,
  }, serverConfig.authSecret);
  const apply = () => app.request(`${url}/journal/hotels/apply`, {
    method: "POST", headers: authHeaders(owner.cookie), body: JSON.stringify({ token, confirmed: true }),
  });
  return { journey, journal, url, apply };
}
beforeAll(async () => {
  owner = await createAuthenticatedAtlas("journal-owner"); other = await createAuthenticatedAtlas("journal-other");
  const input = { title: "虚构旅程", startedOn: "2027-04-03", endedOn: null, note: "", lightColor: "#ffffff", routePoints: [{ latitude: 1, longitude: 2, label: "虚构地点", isStop: true, occurredAt: null }] };
  const journey = await createJourneyForAtlas(owner.atlasId, owner.userId, input);
  const foreign = await createJourneyForAtlas(other.atlasId, other.userId, input);
  journeyId = journey!.id; pointId = journey!.routePoints[0].id; foreignPointId = foreign!.routePoints[0].id; otherJourneyId = foreign!.id;
  const [media] = await db.insert(mediaAssets).values({ journeyId: otherJourneyId, storageDriver: "disabled", storageKey: randomUUID(), fileName: "fiction.jpg", mimeType: "image/jpeg", bytes: 1, uploadedByUserId: other.userId }).returning();
  foreignMediaId = media.id;
});
afterAll(async () => {
  if (atlasIds.length) await db.delete(atlases).where(inArray(atlases.id, atlasIds));
  if (authOrganizationIds.length) await db.delete(authOrganizations).where(inArray(authOrganizations.id, authOrganizationIds));
  if (authUserEmails.length) await db.delete(authUsers).where(inArray(authUsers.email, authUserEmails));
  await pool.end();
});
describe("private daily journal API and PostgreSQL", () => {
  it("starts empty for existing journeys; denies unauthenticated, other-account reads and writes", async () => {
    expect(await (await request()).json()).toEqual({ journal: { revision: 0, chapters: [] } });
    expect((await request()).headers.get("cache-control")).toContain("no-store");
    expect((await request("", "GET", "")).status).toBe(401);
    const crossOrigin = await app.request(`${TEST_ORIGIN}/api/journeys/${journeyId}/journal`, {
      method: "PUT", headers: { ...authHeaders(owner.cookie), origin: "https://untrusted.example.test" },
      body: JSON.stringify({ baseRevision: 0, chapters }),
    });
    expect(crossOrigin.status).toBe(403);
    for (const method of ["GET", "PUT", "POST"]) {
      expect((await request(method === "POST" ? "/suggest" : "", method, other.cookie, method === "GET" ? undefined : { baseRevision: 0, chapters })).status).toBe(404);
    }
  });
  it("round trips long text and local evidence with no media; duplicate concurrent save writes once", async () => {
    chapters[0].events[0].localTime = "23:30";
    chapters[0].events[1].localTime = "18:20";
    chapters[0].events[2].status = "cancelled";
    const payload = { baseRevision: 0, chapters };
    const responses = await Promise.all([request("", "PUT", owner.cookie, payload), request("", "PUT", owner.cookie, payload)]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    for (const response of responses) expect((await response.json()).journal.revision).toBe(1);
    const read = await (await request()).json() as { journal: DailyJournal };
    expect(read.journal.chapters).toEqual(chapters);
    expect((await db.select().from(journeyJournals).where(eq(journeyJournals.journeyId, journeyId)))).toHaveLength(1);
  });
  it("blocks stale edits, foreign links, non-actual pins and source replacement", async () => {
    const changed = structuredClone(chapters); changed[0].events[0].text = "她手工改写了正文"; changed[0].events[0].edited = true;
    expect((await request("", "PUT", owner.cookie, { baseRevision: 0, chapters: changed })).status).toBe(409);
    for (const foreign of [true, false]) {
      const bad = structuredClone(changed); bad[0].events[0].status = "actual";
      if (foreign) bad[0].events[0].routePointId = foreignPointId;
      else bad[0].events[0].mediaIds = [foreignMediaId];
      expect((await request("", "PUT", owner.cookie, { baseRevision: 1, chapters: bad })).status).toBe(400);
    }
    const bad = structuredClone(changed); bad[0].events[0].routePointId = pointId;
    expect((await request("", "PUT", owner.cookie, { baseRevision: 1, chapters: bad })).status).toBe(400);
    bad[0].events[0].routePointId = null; bad[0].source = "替换原文";
    expect((await request("", "PUT", owner.cookie, { baseRevision: 1, chapters: bad })).status).toBe(400);
    changed[0].events[0].status = "actual"; changed[0].events[0].routePointId = pointId;
    expect((await request("", "PUT", owner.cookie, { baseRevision: 1, chapters: changed })).status).toBe(200);
    expect((await request("", "PUT", owner.cookie, { baseRevision: 1, chapters })).status).toBe(409);
  });
  it("rejects writes after membership becomes read-only; disabled AI leaves saved data intact", async () => {
    const before = await (await request()).json();
    expect((await request("/suggest", "POST", owner.cookie, { chapters })).status).toBe(503);
    expect(await (await request()).json()).toEqual(before);
    await db.update(member).set({ role: "viewer" }).where(eq(member.userId, owner.userId));
    expect((await request("", "PUT", owner.cookie, { baseRevision: 2, chapters })).status).toBe(403);
    expect((await request("/suggest", "POST", owner.cookie, { chapters })).status).toBe(403);
    await db.update(member).set({ role: "owner" }).where(eq(member.userId, owner.userId));
  });
  it("clears only previously owned dead references, keeping prose editable after media deletion", async () => {
    const [asset] = await db.insert(mediaAssets).values({ journeyId, storageDriver: "disabled", storageKey: randomUUID(), fileName: "own.jpg", mimeType: "image/jpeg", bytes: 1, uploadedByUserId: owner.userId }).returning();
    const before = (await (await request()).json()).journal as DailyJournal;
    before.chapters[0].events[0].mediaIds = [asset.id];
    expect((await request("", "PUT", owner.cookie, { baseRevision: before.revision, chapters: before.chapters })).status).toBe(200);
    await db.delete(mediaAssets).where(eq(mediaAssets.id, asset.id));
    const current = (await (await request()).json()).journal as DailyJournal;
    current.chapters[0].events[0].text = "照片删除后仍可修改";
    const response = await request("", "PUT", owner.cookie, { baseRevision: current.revision, chapters: current.chapters });
    expect(response.status).toBe(200);
    const updated = (await response.json()).journal;
    expect(updated.chapters[0].events[0]).toMatchObject({ mediaIds: [], text: "照片删除后仍可修改" });
    const replay = await request("", "PUT", owner.cookie, { baseRevision: current.revision, chapters: current.chapters });
    expect(replay.status).toBe(200);
    expect((await replay.json()).journal).toEqual(updated);
  });
  it("routes journal AI through the existing standard model adapter, not a custom document endpoint", async () => {
    const prior = { intentDriver: serverConfig.intentDriver, intentBaseUrl: serverConfig.intentBaseUrl, intentApiKey: serverConfig.intentApiKey, intentModel: serverConfig.intentModel, journalModel: serverConfig.journalModel, journalTimeoutMs: serverConfig.journalTimeoutMs };
    Object.assign(serverConfig, { intentDriver: "http-model", intentBaseUrl: "https://model.example.test/v1", intentApiKey: "mock-only-key", intentModel: "simple-mock", journalModel: "mock-model" });
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(init!.body as string);
      const document = JSON.parse(body.messages.filter((m: any) => m.role === "user").at(-1).content);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ suggestions: document.chapters.flatMap((c: { events: {eventId:string;source:string}[] }) => c.events.map((e) => ({ eventId:e.eventId, text:e.source, questions:[], background:"" }))) }) } }] });
    });
    try {
      const before = await (await request()).json();
      const response = await request("/suggest", "POST", owner.cookie, { chapters });
      expect(response.status).toBe(200);
      expect(upstream).toHaveBeenCalledTimes(2);
      for (const [url, init] of upstream.mock.calls) {
        expect(url).toBe("https://model.example.test/v1/chat/completions");
        const body = JSON.parse(init!.body as string);
        expect(body.model).toBe("mock-model");
        expect(body.response_format.json_schema.strict).toBe(true);
        expect(body).not.toHaveProperty("document");
      }
      expect((await response.json()).suggestions).toEqual(chapters.flatMap(chapter =>
        chapter.events.map(event => ({ eventId: event.id, text: event.source, questions: [], background: "" })),
      ));
      expect(await (await request()).json()).toEqual(before);
    } finally { upstream.mockRestore(); Object.assign(serverConfig, prior); }
  });
  it("exposes hotel preview through the authenticated standard tool endpoint without writing", async () => {
    const j = await createJourneyForAtlas(owner.atlasId, owner.userId, { title: "工具预览", startedOn: "2027-05-01", endedOn: null, note: "", lightColor: "#ffffff", routePoints: [{ label: "星桥酒店", regionContext: "虚构城，中心路", latitude: 10, longitude: 20, isStop: true, occurredAt: null }] });
    const cs = previewJournalImport("2027-05-01\n实际：她在虚构城入住星桥-酒店。" + " Quiet.".repeat(13000), "2027-05-01");
    await writeDailyJournal(j!.id, owner.atlasId, 0, cs);
    const prior = { intentDriver: serverConfig.intentDriver, intentBaseUrl: serverConfig.intentBaseUrl, intentApiKey: serverConfig.intentApiKey, intentModel: serverConfig.intentModel, journalModel: serverConfig.journalModel, journalTimeoutMs: serverConfig.journalTimeoutMs };
    Object.assign(serverConfig, { intentDriver: "http-model", intentBaseUrl: "https://model.example.test/v1", intentApiKey: "mock-only", intentModel: "simple-mock", journalModel: "mock" });
    let changeModelDuringCall = true;
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      expect(url).toBe("https://model.example.test/v1/chat/completions");
      const body = JSON.parse(init!.body as string), name = body.tool_choice.function.name;
      expect(body.model).toBe("mock");
      const args = name === "search_hotels" ? { stays: [{ eventId: cs[0].events[0].id, name: "星桥-酒店", searchName: "星桥酒店" }], questions: [] }
        : { matches: [] };
      if (changeModelDuringCall) Object.assign(serverConfig, { journalModel: "different-journal-model" });
      return Response.json({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: `mock-${randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] });
    });
    const preview = (cookie: string) => app.request(`${TEST_ORIGIN}/api/journeys/${j!.id}/journal/hotels/preview`, { method: "POST", headers: authHeaders(cookie), body: "{}" });
    try {
      expect((await preview(other.cookie)).status).toBe(404); expect(upstream).not.toHaveBeenCalled();
      const changed = await preview(owner.cookie);
      expect(changed.status).toBe(409);
      expect((await changed.json()).error).toBe("JOURNAL_PROVIDER_CHANGED");
      expect(upstream).toHaveBeenCalledTimes(1);
      changeModelDuringCall = false;
      Object.assign(serverConfig, { journalModel: "mock" });
      upstream.mockClear();
      const response = await preview(owner.cookie); expect(response.status).toBe(200);
      const { preview: proposed } = await response.json();
      expect(proposed.hotels[0]).toMatchObject({ existingPointId: j!.routePoints[0].id, sourceName: "星桥-酒店", label: "星桥酒店", evidence: cs[0].events[0].source });
      expect(proposed.token.length).toBeLessThan(100000);
      expect(verifyHotelPlan(proposed.token, serverConfig.authSecret)?.provider).toEqual({ baseUrl: expect.stringMatching(/^provider:[a-f0-9]{64}$/), model: "mock" });
      expect(upstream).toHaveBeenCalledTimes(1);
      const [row] = await db.select().from(journeyJournals).where(eq(journeyJournals.journeyId, j!.id));
      expect(row.revision).toBe(1); expect(row.chapters).toEqual(cs);
      const confirmed = await app.request(`${TEST_ORIGIN}/api/journeys/${j!.id}/journal/hotels/apply`, { method: "POST", headers: authHeaders(owner.cookie), body: JSON.stringify({ token: proposed.token, confirmed: true }) });
      expect(confirmed.status).toBe(200);
      const saved = await confirmed.json();
      expect(saved.journey.routePoints).toHaveLength(1);
      expect(saved.journal.chapters[0].events[0]).toMatchObject({ source: cs[0].events[0].source, routePointId: j!.routePoints[0].id });
    } finally { upstream.mockRestore(); Object.assign(serverConfig, prior); }
  });
  it("atomically confirms hotel tools, replays concurrent clicks and rejects stale/foreign plans", async () => {
    const hotelJourney = await createJourneyForAtlas(owner.atlasId, owner.userId, { title: "虚构住宿测试", startedOn: "2027-05-01", endedOn: null, note: "", lightColor: "#ffffff", routePoints: [{ label: "起点", latitude: 0, longitude: 0, isStop: true, occurredAt: null }] });
    const cs = previewJournalImport("2027-05-01\n实际：23:40她在虚构城入住星桥酒店。\n2027-05-02\n实际：00:20她在虚构城再次入住星桥酒店。\n取消：山谷酒店。\n她取消了在虚构城星桥酒店入住的计划。", "2027-05-01");
    cs[0].events[0].text = "保留手工正文"; cs[0].events[0].edited = true;
    await writeDailyJournal(hotelJourney!.id, owner.atlasId, 0, cs);
    const hotels = [cs[0].events[0], cs[1].events[0]].map(e => ({ eventId: e.id, evidence: e.source, label: "星桥酒店", sourceName: "星桥酒店", searchName: "星桥酒店", context: "虚构城", sourceArea: "", latitude: 10, longitude: 20, providerId: "mock-provider", existingPointId: null }));
    const plan = { atlasId: owner.atlasId, journeyId: hotelJourney!.id, journalRevision: 1, journeyRevision: hotelJourney!.revision, expires: Date.now() + 60000, hotels };
    const token = signHotelPlan(plan, serverConfig.authSecret);
    const apply = (cookie: string, body: unknown) => app.request(`${TEST_ORIGIN}/api/journeys/${hotelJourney!.id}/journal/hotels/apply`, { method: "POST", headers: authHeaders(cookie), body: JSON.stringify(body) });
    expect((await apply(owner.cookie, { token })).status).toBe(400);
    expect((await apply(owner.cookie, { token: token + "x", confirmed: true })).status).toBe(400);
    expect((await apply(other.cookie, { token, confirmed: true })).status).toBe(404);
    await db.update(member).set({ role: "viewer" }).where(eq(member.userId, owner.userId));
    expect((await apply(owner.cookie, { token, confirmed: true })).status).toBe(403);
    await db.update(member).set({ role: "owner" }).where(eq(member.userId, owner.userId));
    const cancelled = cs[1].events[2];
    const badPlan = signHotelPlan({ ...plan, hotels: [{ ...hotels[0], eventId: cancelled.id, evidence: cancelled.source }] }, serverConfig.authSecret);
    expect((await apply(owner.cookie, { token: badPlan, confirmed: true })).status).toBe(409);
    const cropped = signHotelPlan({ ...plan, hotels: [{ ...hotels[0], evidence: "入住" }] }, serverConfig.authSecret);
    expect((await apply(owner.cookie, { token: cropped, confirmed: true })).status).toBe(409);
    const responses = await Promise.all([apply(owner.cookie, { token, confirmed: true }), apply(owner.cookie, { token, confirmed: true })]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    const [a, b] = await Promise.all(responses.map(r => r.json()));
    expect(a.journal).toEqual(b.journal); expect(a.journey.routePoints).toHaveLength(2);
    expect(a.journal.chapters[0].events[0]).toMatchObject({ text: "保留手工正文", edited: true, localTime: cs[0].events[0].localTime, source: cs[0].events[0].source });
    expect(a.journal.chapters[0].source).toBe(cs[0].source);
    expect(a.journal.chapters[0].events[0].routePointId).toBe(a.journal.chapters[1].events[0].routePointId);
    expect(a.journal.chapters[1].events[1]).toMatchObject({ status: "cancelled", routePointId: null });
    expect(a.journey.routePoints[1]).toMatchObject({ occurredAt: null, placeRole: "accommodation" });
    const changed = structuredClone(a.journal.chapters); changed[0].events[0].text = "稍后手改";
    await writeDailyJournal(hotelJourney!.id, owner.atlasId, a.journal.revision, changed);
    expect((await apply(owner.cookie, { token, confirmed: true })).status).toBe(409);
    const staleJourney = signHotelPlan({ ...plan, journalRevision: a.journal.revision + 1 }, serverConfig.authSecret);
    expect((await apply(owner.cookie, { token: staleJourney, confirmed: true })).status).toBe(409);
  });
  it.each([
    { count: 61, reuseFirst: false, status: 200 },
    { count: 62, reuseFirst: false, status: 400 },
    { count: 64, reuseFirst: false, status: 400 },
    { count: 64, reuseFirst: true, status: 200 },
  ])("enforces the route cap with $count points (reuse: $reuseFirst)", async ({ count, reuseFirst, status }) => {
    const names = reuseFirst ? ["Starbridge Hotel"] : ["Starbridge Hotel", "Valley Hotel", "Summit Inn"];
    const { journey, journal, url, apply } = await stageHotelFixture(count, names, undefined, reuseFirst);
    const response = await apply();
    expect(response.status).toBe(status);
    const result = await response.json();
    if (status === 200) {
      expect(result.journey.routePoints).toHaveLength(64);
      expect(parseJourneyInput(result.journey)).not.toBeNull();
    } else {
      expect(result).toEqual({ error: "HOTEL_POINT_LIMIT" });
      const stored = await getJourneyForAtlas(journey.id, owner.atlasId);
      expect(stored?.routePoints).toEqual(journey.routePoints);
      expect(stored?.revision).toBe(journey.revision);
      const read = await app.request(`${url}/journal`, { headers: authHeaders(owner.cookie) });
      expect(await read.json()).toEqual({ journal });
    }
  });

  it.each([
    [119, 119],
    [120, 120],
    [121, 121],
    [200, 500],
  ])("keeps imported hotel text PATCH-compatible (%i label, %i context)", async (labelLength, contextLength) => {
    const label = "Starbridge Hotel ".padEnd(labelLength, "x");
    const context = "x".repeat(contextLength);
    const { url, apply } = await stageHotelFixture(1, [label, label], context);
    const response = await apply();
    expect(response.status).toBe(200);
    const { journey: saved, journal: imported } = await response.json();
    expect(saved.routePoints).toHaveLength(2);
    expect(saved.routePoints[1]).toMatchObject({
      label: label.slice(0, 120), regionContext: context.slice(0, 120),
    });
    expect(imported.chapters[0].events.map((event: { routePointId: string }) => event.routePointId))
      .toEqual([saved.routePoints[1].id, saved.routePoints[1].id]);
    const patched = await app.request(url, {
      method: "PATCH", headers: authHeaders(owner.cookie), body: JSON.stringify(saved),
    });
    expect(patched.status).toBe(200);
  });

  it("keeps the final route point when undoing a hotel import after a route edit", async () => {
    const { url, apply } = await stageHotelFixture(1, ["Starbridge Hotel"]);
    const applied = await apply();
    expect(applied.status).toBe(200);
    const { journey: saved, journal: imported } = await applied.json();
    const hotel = saved.routePoints[1];
    const patched = await app.request(url, {
      method: "PATCH", headers: authHeaders(owner.cookie), body: JSON.stringify({ ...saved, routePoints: [hotel] }),
    });
    expect(patched.status).toBe(200);
    const batchId = imported.chapters[0].importBatch.id;
    const undone = await app.request(`${url}/journal/imports/${batchId}/undo`, {
      method: "POST", headers: authHeaders(owner.cookie), body: JSON.stringify({ baseRevision: imported.revision }),
    });
    expect(undone.status).toBe(200);
    const result = await undone.json();
    expect(result.journey.routePoints).toMatchObject([{ id: hotel.id }]);
    expect(result.journal.chapters).toEqual([]);
  });

  it("rechecks named stay attribution when applying signed mixed-purpose plans", async () => {
    for (const [source, stayed, visited] of [
      ["实际：她在虚构城入住星桥酒店，晚餐去了山谷酒店。", "星桥酒店", "山谷酒店"],
      ["实际：她在远方城山谷酒店拍照后，在虚构城入住星桥酒店。", "星桥酒店", "山谷酒店"],
      ["In Fiction City we stayed at Starbridge Hotel and ate at Valley Hotel.", "Starbridge Hotel", "Valley Hotel"],
      ["We photographed Valley Hotel in Other City then checked in at Starbridge Hotel in Fiction City.", "Starbridge Hotel", "Valley Hotel"],
    ]) {
      const j = await createJourneyForAtlas(owner.atlasId, owner.userId, { title: "Synthetic mixed purpose", startedOn: "2027-05-01", endedOn: null, note: "", lightColor: "#ffffff", routePoints: [{ label: "起点", latitude: 0, longitude: 0, isStop: true, occurredAt: null }] });
      const cs = previewJournalImport(`2027-05-01\n${source}`, "2027-05-01");
      await writeDailyJournal(j!.id, owner.atlasId, 0, cs);
      const apply = (label: string) => app.request(`${TEST_ORIGIN}/api/journeys/${j!.id}/journal/hotels/apply`, {
        method: "POST", headers: authHeaders(owner.cookie), body: JSON.stringify({ confirmed: true, token: signHotelPlan({
          atlasId: owner.atlasId, journeyId: j!.id, journalRevision: 1, journeyRevision: j!.revision, expires: Date.now() + 60000,
          hotels: [{ eventId: cs[0].events[0].id, evidence: cs[0].events[0].source, sourceName: label, searchName: label, label, context: source.includes("Fiction City") ? "Fiction City" : "虚构城", sourceArea: "", latitude: 10, longitude: 20, providerId: "synthetic", existingPointId: null }],
        }, serverConfig.authSecret) }),
      });
      expect((await apply(visited)).status).toBe(409);
      const [unchanged] = await db.select().from(journeyJournals).where(eq(journeyJournals.journeyId, j!.id));
      expect(unchanged.revision).toBe(1); expect(unchanged.chapters).toEqual(cs);
      const accepted = await apply(stayed); expect(accepted.status).toBe(200);
      const saved = await accepted.json(); expect(saved.journey.routePoints).toHaveLength(2);
      expect(saved.journey.routePoints[1].label).toBe(stayed);
      expect(saved.journal.chapters[0].events[0].source).toBe(cs[0].events[0].source);
    }
  });
  it("binds the signed hotel name to the exact stay, rejects tampering and preserves dates", async () => {
    const j = await createJourneyForAtlas(owner.atlasId, owner.userId, { title: "Synthetic geography", startedOn: "2027-05-01", endedOn: null, note: "", lightColor: "#ffffff", routePoints: [{ label: "起点", latitude: 0, longitude: 0, isStop: true, occurredAt: null }] });
    const cs = previewJournalImport("2027-05-01\n实际：23:40在虚构城入住星桥酒店。\n实际：下午到远方城。", "2027-05-01");
    await writeDailyJournal(j!.id, owner.atlasId, 0, cs);
    const hotel = { eventId: cs[0].events[0].id, evidence: cs[0].events[0].source, label: "星桥酒店", sourceName: "星桥酒店", searchName: "星桥酒店", sourceArea: "", context: "虚构城，中心路", latitude: 10, longitude: 20, providerId: "synthetic", existingPointId: null };
    const plan = { atlasId: owner.atlasId, journeyId: j!.id, journalRevision: 1, journeyRevision: j!.revision, expires: Date.now() + 60000, hotels: [hotel] };
    const apply = (token: string) => app.request(`${TEST_ORIGIN}/api/journeys/${j!.id}/journal/hotels/apply`, { method: "POST", headers: authHeaders(owner.cookie), body: JSON.stringify({ token, confirmed: true }) });
    // Even server-signed stale/invalid provenance cannot turn another event or an unrelated name into a stay.
    for (const change of [
      { searchName: undefined }, { sourceName: undefined }, { sourceName: "山谷酒店" }, { label: "山谷酒店" },
      { evidence: "入住星桥酒店" },
      { eventId: cs[0].events[1].id }, { eventId: "missing-event" },
    ]) expect((await apply(signHotelPlan({ ...plan, hotels: [{ ...hotel, ...change } as typeof hotel] }, serverConfig.authSecret))).status).toBe(409);
    expect((await apply(signHotelPlan({ ...plan, hotels: [hotel, hotel] }, serverConfig.authSecret))).status).toBe(409);
    expect((await apply(signHotelPlan({ ...plan, journalRevision: 0 }, serverConfig.authSecret))).status).toBe(409);
    expect((await apply(signHotelPlan({ ...plan, journeyRevision: j!.revision + 1 }, serverConfig.authSecret))).status).toBe(409);
    const token = signHotelPlan(plan, serverConfig.authSecret);
    const [body, signature] = token.split(".");
    for (const change of [{ searchName: "another hotel" }, { sourceName: "another hotel" }, { sourceHash: "0".repeat(64) }, { latitude: 40 }, { providerId: "forged-candidate" }, { evidence: "changed source" }]) {
      const altered = JSON.parse(Buffer.from(body, "base64url").toString()); Object.assign(altered.hotels[0], change);
      expect((await apply(`${Buffer.from(JSON.stringify(altered)).toString("base64url")}.${signature}`)).status).toBe(400);
    }
    const [before] = await db.select().from(journeyJournals).where(eq(journeyJournals.journeyId, j!.id));
    expect(before.revision).toBe(1); expect(before.chapters).toEqual(cs);
    const response = await apply(token); expect(response.status).toBe(200);
    const result = await response.json(); expect(result.journey.routePoints).toHaveLength(2);
    expect(result.journey.routePoints[1]).toMatchObject({ label: hotel.label, regionContext: hotel.context, occurredAt: null });
    expect(result.journal.chapters[0].events[0]).toMatchObject({ source: hotel.evidence, localDate: cs[0].events[0].localDate, localTime: cs[0].events[0].localTime });
    expect(result.journal.chapters[0].events[1]).toEqual(cs[0].events[1]);
    expect((await apply(token)).status).toBe(200);
  });
  it("applies a labelled lodging line while its status is planned, and a plan naming a different existing point is refused", async () => {
    const j = await createJourneyForAtlas(owner.atlasId, owner.userId, { title: "Synthetic labelled lodging", startedOn: "2027-05-01", endedOn: null, note: "", lightColor: "#ffffff", routePoints: [{ label: "星桥酒店", regionContext: "虚构城，中心路", latitude: 10, longitude: 20, isStop: true, occurredAt: null }] });
    const cs = previewJournalImport("2027-05-01\n住宿：星桥酒店", "2027-05-01");
    cs[0].events[0].source = "住宿：星桥酒店"; cs[0].events[0].status = "planned";
    await writeDailyJournal(j!.id, owner.atlasId, 0, cs);
    const hotel = { eventId: cs[0].events[0].id, evidence: "住宿：星桥酒店", label: "星桥酒店", sourceName: "星桥酒店", searchName: "星桥酒店", sourceArea: "", context: "虚构城，中心路", latitude: 10, longitude: 20, providerId: "synthetic", existingPointId: j!.routePoints[0].id };
    const apply = (change: object) => app.request(`${TEST_ORIGIN}/api/journeys/${j!.id}/journal/hotels/apply`, { method: "POST", headers: authHeaders(owner.cookie), body: JSON.stringify({ confirmed: true,
      token: signHotelPlan({ atlasId: owner.atlasId, journeyId: j!.id, journalRevision: 1, journeyRevision: j!.revision, expires: Date.now() + 60000, hotels: [{ ...hotel, ...change }] }, serverConfig.authSecret) }) });
    expect((await apply({ existingPointId: randomUUID() })).status).toBe(409);
    const [unchanged] = await db.select().from(journeyJournals).where(eq(journeyJournals.journeyId, j!.id));
    expect(unchanged.revision).toBe(1); expect(unchanged.chapters).toEqual(cs);
    const accepted = await apply({}); expect(accepted.status).toBe(200);
    const saved = await accepted.json(); expect(saved.journey.routePoints).toHaveLength(1);
    expect(saved.journal.chapters[0].events[0].routePointId).toBe(j!.routePoints[0].id);
  });
  it.each([
    { owned: false, count: 1, repeats: 13000, sourceName: "Starbridge-Hotel", label: "Starbridge Hotel" },
    { owned: true, count: 30, repeats: 450, sourceName: "Starbridge  Hotel", label: "Starbridge-Hotel" },
  ])("confirms long evidence and name variants from preview tools ($owned, $count stays)", async ({ owned, count, repeats, sourceName, label }) => {
    const j = await createJourneyForAtlas(owner.atlasId, owner.userId, { title: "Synthetic confirmation limits", startedOn: "2027-05-01", endedOn: null, note: "", lightColor: "#ffffff",
      routePoints: [{ label: owned ? label : "Origin", regionContext: owned ? "York, UK" : null, latitude: 10, longitude: owned ? 20 : 21, isStop: true, occurredAt: null }] });
    const raw = "2027-05-01\n" + Array.from({ length: count }, () => `We checked in at ${sourceName} in York.` + " Quiet.".repeat(repeats)).join("\n");
    const cs = previewJournalImport(raw, "2027-05-01");
    cs[0].events[0].text = "Manually edited reading text"; cs[0].events[0].edited = true;
    const journal = await writeDailyJournal(j!.id, owner.atlasId, 0, cs);
    const chosen = "provider-variant";
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(init!.body as string), name = body.tool_choice.function.name;
      const args = name === "search_hotels" ? { stays: cs[0].events.map(e => ({ eventId: e.id, name: sourceName, searchName: label })), questions: [] }
        : { matches: cs[0].events.map(e => ({ eventId: e.id, candidateId: chosen })) };
      return Response.json({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: `mock-${randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] });
    });
    const search = { search: vi.fn(async () => [{ id: chosen, label, context: "York, UK", countryCode: "GB", latitude: 10, longitude: 20, category: "tourism:hotel" }]), reverse: vi.fn(), driver: "mock", attribution: null } as LocationSearch;
    const result = await proposeJournalHotels(journal!, j!.routePoints, { baseUrl: "https://model.example.test/v1", apiKey: "mock-only", model: "mock", timeoutMs: 1000, fetcher }, search);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.hotels).toHaveLength(count);
    expect(result.hotels.every(h => h.sourceName === sourceName && h.label === label)).toBe(true);
    expect(search.search).toHaveBeenCalledTimes(count);
    const plan = { atlasId: owner.atlasId, journeyId: j!.id, journalRevision: 1, journeyRevision: j!.revision, expires: Date.now() + 60000, hotels: result.hotels };
    expect(Buffer.from(JSON.stringify(plan)).toString("base64url").length).toBeGreaterThan(100000);
    const token = signHotelPlan(plan, serverConfig.authSecret);
    expect(token.length).toBeLessThan(100000); expect(verifyHotelPlan(token, serverConfig.authSecret)).not.toBeNull();
    const apply = (cookie: string) => app.request(`${TEST_ORIGIN}/api/journeys/${j!.id}/journal/hotels/apply`, { method: "POST", headers: authHeaders(cookie), body: JSON.stringify({ token, confirmed: true }) });
    expect((await apply(other.cookie)).status).toBe(404);
    const responses = await Promise.all([apply(owner.cookie), apply(owner.cookie)]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    const accepted = await responses[0].json();
    expect(accepted.journey.routePoints).toHaveLength(owned ? 1 : 2);
    expect(new Set(accepted.journal.chapters[0].events.map((e: { routePointId: string }) => e.routePointId)).size).toBe(1);
    expect(accepted.journal.chapters[0].source).toBe(raw);
    for (let i = 0; i < count; i++) expect(accepted.journal.chapters[0].events[i]).toMatchObject({ source: cs[0].events[i].source, text: cs[0].events[i].text, edited: cs[0].events[i].edited, status: "actual" });
  });
  it("undoes a saved import in one step, deleting only hotel points its hotel step created and nothing else uses", async () => {
    const j = await createJourneyForAtlas(owner.atlasId, owner.userId, { title: "Synthetic import undo", startedOn: "2027-05-01", endedOn: null, note: "", lightColor: "#ffffff",
      routePoints: [{ label: "星桥酒店", regionContext: "虚构城，中心路", latitude: 10, longitude: 20, isStop: true, occurredAt: null }] });
    const at = (path: string, body: unknown, cookie = owner.cookie) => app.request(`${TEST_ORIGIN}/api/journeys/${j!.id}/journal${path}`, { method: path ? "POST" : "PUT", headers: authHeaders(cookie), body: JSON.stringify(body) });
    const kept = previewJournalImport("2027-05-01\n她到达虚构城。", "2027-05-01");
    expect((await writeDailyJournal(j!.id, owner.atlasId, 0, kept))!.chapters[0].importBatch).toBeUndefined();
    const imported = previewJournalImport(["星桥", "云顶", "山谷"].map((name, i) => `2027-05-0${i + 2}\n实际：23:40她在虚构城入住${name}酒店。`).join("\n"), "2027-05-02", kept);
    // Ids of chapters that already existed never join the batch.
    const save = await at("", { baseRevision: 1, chapters: imported, importedChapterIds: imported.map(c => c.id) });
    expect(save.status).toBe(200);
    const saved = (await save.json()).journal as DailyJournal;
    const batchId = saved.chapters[1].importBatch!.id;
    expect(saved.chapters[0].importBatch).toBeUndefined();
    expect(saved.chapters.slice(1).map(c => c.importBatch)).toEqual(saved.chapters.slice(1).map(() => expect.objectContaining({ id: batchId, pointIds: [] })));
    const hotels = saved.chapters.slice(1).map((c, i) => ({ eventId: c.events[0].id, evidence: c.events[0].source, label: ["星桥", "云顶", "山谷"][i] + "酒店", sourceName: ["星桥", "云顶", "山谷"][i] + "酒店",
      searchName: ["星桥", "云顶", "山谷"][i] + "酒店", context: "虚构城，中心路", sourceArea: "", latitude: 10 + i, longitude: 20 + i, providerId: "synthetic", existingPointId: i ? null : j!.routePoints[0].id }));
    const applied = await app.request(`${TEST_ORIGIN}/api/journeys/${j!.id}/journal/hotels/apply`, { method: "POST", headers: authHeaders(owner.cookie), body: JSON.stringify({ confirmed: true,
      token: signHotelPlan({ atlasId: owner.atlasId, journeyId: j!.id, journalRevision: 2, journeyRevision: j!.revision, expires: Date.now() + 60000, hotels }, serverConfig.authSecret) }) });
    expect(applied.status).toBe(200);
    const after = await applied.json();
    expect(after.journey.routePoints).toHaveLength(3);
    const [reused, cloud, valley] = after.journal.chapters.slice(1).map((c: { events: { routePointId: string }[] }) => c.events[0].routePointId);
    expect(reused).toBe(j!.routePoints[0].id);
    expect(after.journal.chapters.slice(1).map((c: DailyJournal["chapters"][number]) => c.importBatch!.pointIds)).toEqual([[], [cloud], [valley]]);
    // A photo placed on a created hotel keeps that point.
    await db.insert(mediaAssets).values({ journeyId: j!.id, routePointId: valley, storageDriver: "disabled", storageKey: randomUUID(), fileName: "valley.jpg", mimeType: "image/jpeg", bytes: 1, uploadedByUserId: owner.userId });
    expect((await at(`/imports/${batchId}/undo`, { baseRevision: 3 }, other.cookie)).status).toBe(404);
    expect((await at(`/imports/${batchId}/undo`, { baseRevision: 2 })).status).toBe(409);
    const undo = await at(`/imports/${batchId}/undo`, { baseRevision: 3 });
    expect(undo.status).toBe(200);
    const undone = await undo.json();
    expect(undone.journal).toEqual({ revision: 4, chapters: [after.journal.chapters[0]] });
    expect(undone.journey.routePoints.map((p: { id: string }) => p.id).sort()).toEqual([reused, valley].sort());
    expect(undone.journey.revision).toBe(after.journey.revision + 1);
    // Replay is a no-op, even with the revision it was sent with.
    const replay = await at(`/imports/${batchId}/undo`, { baseRevision: 3 });
    expect(replay.status).toBe(200);
    expect((await replay.json()).journal).toEqual(undone.journal);
  });
  it("asks before an undo drops imported chapters the member edited, and never trusts a client import record", async () => {
    const j = await createJourneyForAtlas(owner.atlasId, owner.userId, { title: "Synthetic edited import", startedOn: "2027-05-01", endedOn: null, note: "", lightColor: "#ffffff", routePoints: [{ label: "起点", latitude: 0, longitude: 0, isStop: true, occurredAt: null }] });
    const imported = previewJournalImport("2027-05-01\n她出发。\n2027-05-02\n她返回。", "2027-05-01");
    const saved = (await writeDailyJournal(j!.id, owner.atlasId, 0, imported, undefined, imported.map(c => c.id)))!;
    const batch = saved.chapters[0].importBatch!;
    const changed = structuredClone(saved.chapters);
    changed[0].title = "改过的标题";
    changed[1].importBatch = { ...batch, id: "forged", pointIds: [pointId] };
    const edited = (await writeDailyJournal(j!.id, owner.atlasId, 1, changed))!;
    expect(edited.chapters.map(c => c.importBatch)).toEqual(saved.chapters.map(c => c.importBatch));
    const undo = (confirmEdited?: boolean) => app.request(`${TEST_ORIGIN}/api/journeys/${j!.id}/journal/imports/${batch.id}/undo`, { method: "POST", headers: authHeaders(owner.cookie), body: JSON.stringify({ baseRevision: 2, confirmEdited }) });
    const refused = await undo();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "JOURNAL_IMPORT_EDITED", edited: 1 });
    const accepted = await undo(true);
    expect(accepted.status).toBe(200);
    expect((await accepted.json()).journal).toEqual({ revision: 3, chapters: [] });
  });
  it("refuses deleted journeys and cascades private data on hard deletion", async () => {
    await db.update(journeys).set({ deletionStartedAt: new Date() }).where(eq(journeys.id, journeyId));
    expect((await request()).status).toBe(404);
    expect((await request("", "PUT", owner.cookie, { baseRevision: 2, chapters })).status).toBe(404);
    await db.delete(journeys).where(eq(journeys.id, journeyId));
    expect(await db.select().from(journeyJournals).where(eq(journeyJournals.journeyId, journeyId))).toHaveLength(0);
  });
});
