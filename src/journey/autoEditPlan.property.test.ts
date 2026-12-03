import fc from "fast-check";
import { expect, it } from "vitest";
import {
  buildDeterministicQuickRecapPlan,
  validateAutoEditPlanV1,
  type AutoEditPlanV1,
  type DeterministicQuickRecapInput,
  type MediaDigestV1,
} from "./autoEditPlan";

const generatedAt = "2026-09-02T00:00:00.000Z";
const options = { seed: 186, numRuns: 65 };
const chapterMedia = fc.array(fc.constantFrom("image", "video"), { maxLength: 3 });

const inputs = fc.record({
  additionalStops: fc.array(chapterMedia, { maxLength: 5 }),
  videoLength: fc.integer({ min: 100, max: 12_000 }),
  tempo: fc.constantFrom("fast", "standard", "immersive"),
  reverseDigests: fc.boolean(),
}).map<DeterministicQuickRecapInput>(({ additionalStops, videoLength, tempo, reverseDigests }) => {
  const stops: Array<MediaDigestV1["mediaType"][]> = [[], ["video"], ...additionalStops];
  const routePointIds = stops.map((_, index) => "point-" + index);
  let sourceIndex = 0;
  const digests = stops.flatMap((media, index) => media.map<MediaDigestV1>((mediaType) => ({
    schemaVersion: 1,
    assetId: "asset-" + sourceIndex,
    journeyId: "journey",
    routePointId: routePointIds[index],
    sourceRevision: "1",
    mediaType,
    mimeType: mediaType === "video" ? "video/mp4" : "image/jpeg",
    sourceIndex: sourceIndex++,
    intrinsic: mediaType === "video" ? { durationMs: videoLength } : {},
    userSignals: { isJourneyCover: false, pinnedForRecap: false, excludedFromRecap: false },
  })));
  return {
    journeyId: "journey", journeyRevision: "1", generatedAt, tempo, routePointIds,
    targetDurationMs: 120_000,
    digests: reverseDigests ? digests.reverse() : digests,
    routePointGeometry: Object.fromEntries(routePointIds.map((id) => [id, { isStop: true }])),
  };
});

function withReconciledDuration(plan: AutoEditPlanV1): AutoEditPlanV1 {
  const plannedDurationMs = plan.chapters.reduce((sum, { camera, arrival, items }) =>
    sum + camera.durationMs + (arrival?.durationMs ?? 0) + items.reduce((itemSum, { dwellMs, trim }) =>
      itemSum + (dwellMs ?? (trim ? trim.outMs - trim.inMs : 0)), 0), 0);
  return { ...plan, plannedDurationMs };
}

function fullPlaybackPlan(input: DeterministicQuickRecapInput): AutoEditPlanV1 {
  return withReconciledDuration({
    schemaVersion: 1, planId: "full", mode: "full", tempo: input.tempo ?? "standard",
    journeyId: input.journeyId, journeyRevision: input.journeyRevision, generatedAt,
    plannedDurationMs: 0, omittedAssetIds: [],
    chapters: input.routePointIds.map((routePointId) => ({
      chapterId: "route:" + routePointId, routePointId,
      camera: { primitive: "travel", durationMs: 300 },
      arrival: { durationMs: 500, showPlaceLabel: true, showNote: true },
      items: input.digests.filter((digest) => digest.routePointId === routePointId)
        .sort((a, b) => a.sourceIndex - b.sourceIndex)
        .map(({ assetId, sourceIndex, intrinsic, mediaType }) => ({
          assetId, sourceIndex, framing: "contain", transition: "direct", selectionReason: "all-media",
          ...(mediaType === "video" ? { trim: { inMs: 0, outMs: intrinsic.durationMs! } } : { dwellMs: 700 }),
        })),
    })),
  });
}

it("builds canonical Recap chapters with unique assets and accepts canonical Full and Recap plans (PRs #186 #188 #202)", () => {
  fc.assert(fc.property(inputs, (input) => {
    const recap = buildDeterministicQuickRecapPlan(input);
    expect(recap.chapters.map(({ routePointId }) => routePointId)).toEqual(input.routePointIds);
    expect(new Set(recap.chapters.map(({ chapterId }) => chapterId)).size).toBe(input.routePointIds.length);
    expect(recap.chapters[0].items).toEqual([]);
    const expected = [...input.digests].sort((a, b) => a.sourceIndex - b.sourceIndex);
    expect(recap.chapters.flatMap(({ items }) => items.map(({ assetId }) => assetId)))
      .toEqual(expected.map(({ assetId }) => assetId));
    for (const plan of [recap, fullPlaybackPlan(input)]) {
      expect(validateAutoEditPlanV1(plan, input).errors).toEqual([]);
    }
  }), options);
});

it("rejects isolated chapter, chronology and asset mutations after reconciling duration (PRs #165 #182 #186 #188 #190)", () => {
  fc.assert(fc.property(inputs, (input) => {
    for (const plan of [buildDeterministicQuickRecapPlan(input), fullPlaybackPlan(input)]) {
      const [empty, video, ...rest] = plan.chapters;
      const videoItem = video.items[0];
      const emptyId = empty.routePointId;
      const variants: Array<[string, AutoEditPlanV1["chapters"]]> = [
        ["duplicate chapter id " + empty.chapterId, [empty, { ...video, chapterId: empty.chapterId }, ...rest]],
        [
          (plan.mode === "full" ? "duplicate full chapter scope " : "duplicate chapter scope ") + emptyId,
          [empty, { ...empty, chapterId: "new-empty" }, video, ...rest],
        ],
        ["route chronology mismatch", [video, empty, ...rest]],
        [(plan.mode === "full" ? "full route point omitted " : "stop chapter omitted ") + emptyId, [video, ...rest]],
        ["duplicate asset " + videoItem.assetId, [empty, { ...video, items: [videoItem, videoItem] }, ...rest]],
        [
          (plan.mode === "full" ? "empty full chapter " : "empty quick recap chapter ") + "journey-intro",
          [{ chapterId: "journey-intro", routePointId: null, camera: { primitive: "hold", durationMs: 0 }, items: [] }, ...plan.chapters],
        ],
      ];
      for (const [error, chapters] of variants) {
        const invalid = validateAutoEditPlanV1(withReconciledDuration({ ...plan, chapters }), input);
        expect(invalid.valid).toBe(false);
        expect(invalid.errors).toContain(error);
        expect(invalid.errors).not.toContain("planned duration mismatch");
      }
      const digest = input.digests[0];
      const duplicate = validateAutoEditPlanV1(plan, { ...input, digests: [...input.digests, digest] });
      expect(duplicate.errors).toContain("duplicate digest asset " + digest.assetId);
    }
  }), options);
});
