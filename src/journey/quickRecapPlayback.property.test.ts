import fc from "fast-check";
import { expect, it } from "vitest";
import { validateAutoEditPlanV1 } from "./autoEditPlan";
import { buildPlaybackSteps, playbackMediaForStep, storySequenceForJourney } from "./journeyPlayback";
import { prepareQuickRecapPlayback, quickRecapDigestsForJourney, quickRecapRouteGeometry } from "./quickRecapPlayback";
import type { Journey, JourneyMediaAsset, RoutePoint } from "./types";

const generatedAt = "2026-09-02T00:00:00.000Z";
const options = { seed: 202, numRuns: 65 };

function trip(stops: readonly (readonly string[])[]): Journey {
  const routePoints = stops.map<RoutePoint>((_, sortOrder) => ({
    id: "point-" + sortOrder, journeyId: "journey", label: "Stop",
    sortOrder, isStop: true, latitude: 22, longitude: 114 + sortOrder, occurredAt: null, createdAt: generatedAt,
  }));
  const media = stops.flatMap((kinds, owner) => kinds.map<JourneyMediaAsset>((mimeType, index) => ({
    id: "asset-" + owner + "-" + index, journeyId: "journey", routePointId: routePoints[owner].id,
    sortOrder: (stops.length - owner) * 10 + index, fileName: "media", mimeType, bytes: 1, createdAt: generatedAt,
  }))).reverse();
  return {
    id: "journey", atlasId: "atlas", title: "Recap", note: "", lightColor: "#fff",
    startedOn: "2026-09-02", endedOn: null, revision: 1, createdByUserId: "user",
    createdAt: generatedAt, updatedAt: generatedAt, routePoints, media,
  };
}

const recapOptions = { generatedAt, targetDurationMs: 120_000 };

it("keeps empty and video-only Stops, and projects each planned asset into playback once (PRs #188 #202 #460)", () => {
  const mediaKinds = fc.array(fc.constantFrom("image/jpeg", "video/mp4"), { maxLength: 3 });
  fc.assert(fc.property(fc.array(mediaKinds, { maxLength: 5 }), (otherStops) => {
    // The generous target isolates chapter membership from budget culling.
    const journey = trip([[], ["video/mp4"], ...otherStops]);
    const prepared = prepareQuickRecapPlayback(journey, recapOptions);
    if (!prepared) throw new Error("Expected a recap within budget");
    const routeIds = journey.routePoints.map(({ id }) => id);
    const chapters = prepared.plan.chapters;
    expect(chapters.map(({ routePointId }) => routePointId)).toEqual(routeIds);
    expect(chapters[0].items).toEqual([]);
    expect(chapters[1].items.map(({ assetId }) => assetId)).toEqual(["asset-1-0"]);
    const selectedIds = chapters.flatMap(({ items }) => items.map(({ assetId }) => assetId));
    const storyIds = storySequenceForJourney(journey).flatMap(({ asset }) => asset ? [asset.id] : []);
    expect(selectedIds).toEqual(storyIds);
    expect(new Set(selectedIds).size).toBe(selectedIds.length);
    const steps = buildPlaybackSteps(prepared.journey);
    expect(steps.flatMap((step) => step.kind === "stop" ? [routeIds[step.pointIndex]] : [])).toEqual(routeIds);
    expect(steps.filter((step) => step.kind === "media").map((step) => playbackMediaForStep(prepared.journey, step)?.id))
      .toEqual(selectedIds);
    expect(validateAutoEditPlanV1(prepared.plan, {
      journeyId: journey.id, journeyRevision: String(journey.revision), routePointIds: routeIds,
      digests: quickRecapDigestsForJourney(journey), routePointGeometry: quickRecapRouteGeometry(journey, routeIds),
    }).errors).toEqual([]);
  }), options);
});

// The child photo was uploaded first, but the Stop precedes it in the route.
it("preserves Story media order inside grouped Quick Recap chapters (PRs #612 #614 #616)", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 3 }), (childPhotos) => {
    const journey = trip([["image/jpeg"], Array<string>(childPhotos).fill("image/jpeg")]);
    journey.routePoints[1] = { ...journey.routePoints[1], isStop: false, stayAnchorRoutePointId: journey.routePoints[0].id };
    const prepared = prepareQuickRecapPlayback(journey, recapOptions);
    if (!prepared) throw new Error("Expected a recap within budget");
    expect(prepared.plan.chapters.flatMap(({ items }) => items.map(({ assetId }) => assetId)))
      .toEqual(storySequenceForJourney(journey).map(({ asset }) => asset?.id));
    const routeIds = [journey.routePoints[0].id];
    expect(validateAutoEditPlanV1(prepared.plan, {
      journeyId: journey.id, journeyRevision: String(journey.revision), routePointIds: routeIds,
      digests: quickRecapDigestsForJourney(journey), routePointGeometry: quickRecapRouteGeometry(journey, routeIds),
    }).errors).toEqual([]);
  }), { ...options, examples: [[1]] });
});
