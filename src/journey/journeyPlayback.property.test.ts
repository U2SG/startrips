import fc from "fast-check";
import { expect, it } from "vitest";
import { buildPlaybackSteps, playbackMediaForStep, storySequenceForJourney } from "./journeyPlayback";
import type { Journey, JourneyMediaAsset, RoutePoint } from "./types";

const createdAt = "2026-09-02T00:00:00.000Z";
const journeyId = "journey";
const mediaKinds = fc.array(fc.constantFrom("image/jpeg", "video/mp4"), { maxLength: 3 });
const groups = fc.array(fc.record({ stop: mediaKinds, children: fc.array(mediaKinds, { maxLength: 3 }) }), { maxLength: 4 });

it("shares grouped Story and Full Playback order and keeps empty and video-only Stops (PRs #188 #460 #612 #614 #616)", () => {
  fc.assert(fc.property(groups, (additionalGroups) => {
    const chapters = [
      { stop: [], children: [] },
      { stop: ["video/mp4"], children: [] },
      { stop: ["image/jpeg"], children: [[], ["image/jpeg"]] },
      ...additionalGroups,
    ];
    const routePoints: RoutePoint[] = [];
    const media: JourneyMediaAsset[] = [];
    const stops: string[] = [];
    const expected: Array<[string, string]> = [];
    for (const { stop, children } of chapters) {
      const chapterId = "point-" + routePoints.length;
      stops.push(chapterId);
      for (const [memberIndex, kinds] of [stop, ...children].entries()) {
        const index = routePoints.length;
        const id = "point-" + index;
        const isStop = memberIndex === 0;
        routePoints.push({
          id, journeyId, label: id, sortOrder: index, latitude: 22, longitude: 100 + index,
          occurredAt: null, createdAt, isStop,
          note: kinds.length === 0 ? "A quiet stop" : null,
          ...(isStop ? {} : { stayAnchorRoutePointId: chapterId }),
        });
        if (!isStop && kinds.length === 0) expected.push([chapterId, "note:" + id]);
        for (const [assetIndex, mimeType] of kinds.entries()) {
          const assetId = id + "-asset-" + assetIndex;
          // Later owners can have older uploads. Inside a chapter, the route
          // owner takes precedence over the global upload order.
          media.unshift({
            id: assetId, journeyId, routePointId: id, fileName: assetId, mimeType, bytes: 1,
            createdAt, sortOrder: (100 - index) * 10 + assetIndex,
          });
          expected.push([chapterId, "media:" + assetId]);
        }
      }
    }
    const journey: Journey = {
      id: journeyId, atlasId: "atlas", title: "Route", note: "", lightColor: "#fff",
      startedOn: "2026-09-02", endedOn: null, revision: 1, createdByUserId: "user",
      createdAt, updatedAt: createdAt, routePoints, media,
    };

    const story = storySequenceForJourney(journey)
      .filter((entry) => entry.asset || !stops.includes(entry.routePointId ?? ""))
      .map(({ chapterRoutePointId, presentationId }) => [chapterRoutePointId, presentationId]);
    const steps = buildPlaybackSteps(journey);
    const playback = steps.flatMap((step) => {
      if (step.kind === "note" && step.chapterPointIndex !== null) {
        return [[routePoints[step.chapterPointIndex].id, "note:" + routePoints[step.pointIndex].id]];
      }
      if (step.kind === "media") {
        const asset = playbackMediaForStep(journey, step);
        return [[routePoints[step.pointIndex].id, "media:" + asset?.id]];
      }
      return [];
    });
    expect(story).toEqual(expected);
    expect(playback).toEqual(expected);
    expect(new Set(story.map(([, id]) => id)).size).toBe(story.length);
    expect(steps.flatMap((step) => step.kind === "stop" ? [routePoints[step.pointIndex].id] : [])).toEqual(stops);
  }), { seed: 612, numRuns: 70 });
});
