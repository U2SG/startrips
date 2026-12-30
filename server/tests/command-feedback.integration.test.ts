import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { serverConfig } from "../config";
import { atlases, commandFeedback } from "../db/app-schema";
import { member, organization, user } from "../db/auth-schema";
import { db, pool } from "../db/client";
import { commandFeedbackRoutes } from "../routes/command-feedback";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("../auth", () => ({ auth: { api: { getSession } } }));

const users = [randomUUID(), randomUUID()];
const orgs = [randomUUID(), randomUUID()];
const session = (person = 0, org = 0) => ({ user: { id: users[person] }, session: { activeOrganizationId: orgs[org] } });
const report = {
  sessionId: randomUUID(), text: "打开虚构城 🚢", surface: "atlas", offered: ["navigate"], intent: "navigate",
  outcome: "proposal", summary: "打开「虚构城」", model: "synthetic", errorCode: null, elapsedMs: 42,
};
const post = (body: unknown, origin = serverConfig.appOrigin) => commandFeedbackRoutes.request("/feedback", {
  method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
});

beforeAll(async () => {
  await db.insert(user).values(users.map(id => ({ id, name: "Synthetic", email: id + "@example.test" })));
  await db.insert(organization).values(orgs.map(id => ({ id, name: "Synthetic", slug: id, createdAt: new Date() })));
  await db.insert(member).values([[0, 0], [1, 0], [0, 1]].map(([person, org]) => ({
    id: randomUUID(), userId: users[person], organizationId: orgs[org], role: "member", createdAt: new Date(),
  })));
  await db.insert(atlases).values(orgs.map(organizationId => ({ organizationId, title: "Synthetic" })));
});
beforeEach(() => { getSession.mockReset().mockResolvedValue(session()); });
afterAll(async () => {
  await db.delete(atlases).where(inArray(atlases.organizationId, orgs));
  await db.delete(organization).where(inArray(organization.id, orgs));
  await db.delete(user).where(inArray(user.id, users));
  await pool.end();
});

it("requires same-origin Atlas membership and rejects unexpected or unbounded private inputs", async () => {
  expect((await post(report, "https://other.example.test")).status).toBe(403);
  expect(getSession).not.toHaveBeenCalled();
  getSession.mockResolvedValueOnce(null).mockResolvedValueOnce(session(1, 1));
  expect((await post(report)).status).toBe(401);
  expect((await post(report)).status).toBe(403);
  for (const patch of [
    { sessionId: "bad" }, { atlasId: randomUUID() }, { userId: users[1] }, { token: "private" },
    { text: " " }, { text: "x".repeat(501) }, { summary: "\0" }, { summary: "x".repeat(2001) },
    { outcome: "saved" }, { surface: "guest" }, { intent: "other" }, { offered: ["navigate", "navigate"] },
    { offered: ["other"] }, { model: undefined }, { model: "x".repeat(129) }, { errorCode: "x".repeat(81) },
    { elapsedMs: -1 }, { elapsedMs: 0.5 }, { elapsedMs: 86_400_001 },
  ]) {
    const result = await post({ ...report, ...patch });
    expect(result.status).toBe(400);
    expect(result.headers.get("cache-control")).toContain("no-store");
  }
});

it("accepts concurrent identical retries and rejects changed content, user or Atlas without overwriting", async () => {
  const { sessionId, ...payload } = report;
  const replies = await Promise.all([post(report), post(report)]);
  for (const response of replies) {
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private, no-store");
    expect(await response.json()).toEqual({ sessionId });
  }
  expect((await post({ ...report, summary: "changed" })).status).toBe(409);
  getSession.mockResolvedValueOnce(session(1, 0)).mockResolvedValueOnce(session(0, 1));
  expect((await post(report)).status).toBe(409);
  expect((await post(report)).status).toBe(409);
  const [atlas] = await db.select().from(atlases).where(eq(atlases.organizationId, orgs[0]));
  const rows = await db.select().from(commandFeedback).where(eq(commandFeedback.sessionId, sessionId));
  expect(rows).toEqual([{ sessionId, userId: users[0], atlasId: atlas.id, payload, createdAt: expect.any(Date) }]);
});

it("accepts an empty offer and redacts database failure details on a retry", async () => {
  const failed = { ...report, sessionId: randomUUID(), offered: [], intent: null, model: null, outcome: "failed", errorCode: "INTENT_TIMEOUT" };
  expect((await post(failed)).status).toBe(200);
  const insert = vi.spyOn(db, "insert").mockImplementationOnce(() => { throw new Error(failed.text); });
  try {
    const response = await post(failed);
    expect(response.status).toBe(503);
    const error = await response.json();
    expect(error).toMatchObject({ error: "COMMAND_FEEDBACK_UNAVAILABLE" });
    expect(JSON.stringify(error)).not.toContain(failed.text);
  } finally { insert.mockRestore(); }
});

it("deletes private feedback with either its member account or its Atlas", async () => {
  const byUser = randomUUID(), byAtlas = randomUUID();
  const [main] = await db.select().from(atlases).where(eq(atlases.organizationId, orgs[0]));
  const userId = randomUUID(), atlasId = randomUUID();
  try {
    await db.insert(user).values({ id: userId, name: "Synthetic", email: userId + "@example.test" });
    await db.insert(atlases).values({ id: atlasId, organizationId: randomUUID(), title: "Synthetic" });
    await db.insert(commandFeedback).values([
      { sessionId: byUser, userId, atlasId: main.id, payload: {} },
      { sessionId: byAtlas, userId: users[0], atlasId, payload: {} },
    ]);
  } finally {
    await db.delete(user).where(eq(user.id, userId));
    await db.delete(atlases).where(eq(atlases.id, atlasId));
  }
  expect(await db.select().from(commandFeedback).where(inArray(commandFeedback.sessionId, [byUser, byAtlas]))).toHaveLength(0);
});
