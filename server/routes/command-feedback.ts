import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { AtlasAccessError, requireAtlasAccess } from "../authorization/atlas-access";
import { serverConfig } from "../config";
import { commandFeedback } from "../db/app-schema";
import { db } from "../db/client";
import { MAX_JOURNEY_SENTENCE_LENGTH, ROUTED_INTENTS, UNSUPPORTED_INTENT } from "../intents/intent-router";
import { UUID_PATTERN } from "../routing/route-point-validation";
import { readJsonObject } from "./json-body";

const fields = new Set(["sessionId", "text", "surface", "offered", "intent", "outcome", "summary", "model", "errorCode", "elapsedMs"]);
const intents = new Set<string>(ROUTED_INTENTS);
const surfaces = new Set(["atlas", "composer", "share", "story"]);
const outcomes = new Set(["proposal", "note", "failed", "stopped"]);

// PostgreSQL jsonb cannot represent NUL or an unpaired UTF-16 surrogate.
function boundedText(value: unknown, limit: number) {
  return typeof value === "string" && value.length <= limit && !!value.trim() && !/[\u0000\uD800-\uDFFF]/u.test(value);
}

function parseFeedback(body: Record<string, unknown> | null) {
  if (!body || Object.keys(body).length !== fields.size || Object.keys(body).some(key => !fields.has(key))) return null;
  const { sessionId, ...payload } = body;
  const { text, surface, offered, intent, outcome, summary, model, errorCode, elapsedMs } = payload;
  if (typeof sessionId !== "string" || !UUID_PATTERN.test(sessionId)
    || !boundedText(text, MAX_JOURNEY_SENTENCE_LENGTH) || !boundedText(summary, 2000)
    || typeof surface !== "string" || !surfaces.has(surface)
    || !Array.isArray(offered) || offered.length > intents.size || new Set(offered).size !== offered.length
    || !offered.every(id => typeof id === "string" && intents.has(id))
    || (intent !== null && intent !== UNSUPPORTED_INTENT && (typeof intent !== "string" || !intents.has(intent)))
    || typeof outcome !== "string" || !outcomes.has(outcome)
    || (model !== null && !boundedText(model, 128)) || (errorCode !== null && !boundedText(errorCode, 80))
    || typeof elapsedMs !== "number" || !Number.isInteger(elapsedMs) || elapsedMs < 0 || elapsedMs > 86_400_000) return null;
  return { sessionId, payload };
}

export const commandFeedbackRoutes = new Hono();
commandFeedbackRoutes.post("/feedback", async c => {
  c.header("Cache-Control", "private, no-store, max-age=0");
  if (c.req.header("origin") !== serverConfig.appOrigin) return c.json({ error: "FEEDBACK_ORIGIN_REQUIRED" }, 403);
  try {
    const { session, atlas } = await requireAtlasAccess(c.req.raw, "read");
    const report = parseFeedback(await readJsonObject(() => c.req.json()));
    if (!report) return c.json({ error: "INVALID_COMMAND_FEEDBACK", message: "反馈内容无效，请重新提交。" }, 400);
    const { sessionId, payload } = report;
    const userId = session.user.id, atlasId = atlas.id;
    const [inserted] = await db.insert(commandFeedback).values({ sessionId, userId, atlasId, payload })
      .onConflictDoNothing().returning({ sessionId: commandFeedback.sessionId });
    if (!inserted) {
      // A concurrent insert may have won. Compare in the database without reading another member's report.
      const [replay] = await db.select({ sessionId: commandFeedback.sessionId }).from(commandFeedback).where(and(
        eq(commandFeedback.sessionId, sessionId), eq(commandFeedback.userId, userId),
        eq(commandFeedback.atlasId, atlasId), eq(commandFeedback.payload, payload),
      )).limit(1);
      if (!replay) return c.json({ error: "COMMAND_FEEDBACK_CONFLICT", message: "本次反馈与已提交的内容不一致。" }, 409);
    }
    return c.json({ sessionId });
  } catch (error) {
    if (error instanceof AtlasAccessError) return c.json({ error: error.code }, error.status);
    // A driver error may contain SQL parameters, including the original sentence.
    return c.json({ error: "COMMAND_FEEDBACK_UNAVAILABLE", message: "暂时无法确认反馈是否已提交，请稍后重试。" }, 503);
  }
});
