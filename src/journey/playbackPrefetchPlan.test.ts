import { describe, expect, it } from "vitest";
import {
  MAX_PREFETCH_ASSETS,
  includePlaybackPrefetchHoldTarget,
  planPrefetchWindow,
  prefetchDispatchDecision,
  readyMsAheadForTempo,
} from "./playbackPrefetchPlan";
import type { PlaybackTempo } from "./journeyPlaybackPlan";
import { NARRATIVE_TIMING_PROFILES } from "./narrativeTiming";
import { buildPlaybackSteps, playbackMediaForPoint, playbackStepIdentity, playbackHoldTargetMedia } from "./journeyPlayback";
import { resolvePlaybackSessionHomeContextSnapshot } from "./useJourneyPlaybackDirector";
import type { Journey, JourneyMediaAsset, RoutePoint } from "./types";

type PrefetchStep = { durationMs: number; assetIds: string[] };

function planFor(steps: PrefetchStep[], stepIndex: number, budgetMs: number) {
  return planPrefetchWindow({
    stepCount: steps.length,
    stepIndex,
    budgetMs,
    durationForStep: (index) => steps[index]?.durationMs ?? 0,
    assetIdsForStep: (index) => steps[index]?.assetIds ?? [],
  });
}

/**
 * A Journey of `pointCount` route points, each holding `imagesPerPoint` images,
 * expanded into the same beats Journey Playback plays and timed with the real
 * tempo profile.
 */
function imageJourneySteps(tempo: PlaybackTempo, pointCount: number, imagesPerPoint: number) {
  const profile = NARRATIVE_TIMING_PROFILES.full[tempo];
  const steps: PrefetchStep[] = [{ durationMs: profile.introMs, assetIds: [] }];
  for (let pointIndex = 0; pointIndex < pointCount; pointIndex += 1) {
    if (pointIndex > 0) steps.push({ durationMs: profile.travelBaseMs, assetIds: [] });
    steps.push({ durationMs: profile.arrivalBaseMs, assetIds: [] });
    for (let imageIndex = 0; imageIndex < imagesPerPoint; imageIndex += 1) {
      steps.push({
        durationMs: profile.imageRoleMs.representative,
        assetIds: [`p${pointIndex}-image${imageIndex}`],
      });
    }
  }
  steps.push({ durationMs: profile.outroMs, assetIds: [] });
  return steps;
}

/** Index of the step showing one asset. */
function mediaStepIndex(steps: PrefetchStep[], assetId: string) {
  return steps.findIndex((step) => step.assetIds.includes(assetId));
}

describe("prefetchDispatchDecision", () => {
  it("suppresses a window planned before the live narrative intent", () => {
    expect(prefetchDispatchDecision({ plannedRevision: 12, liveRevision: 13 }))
      .toBe("suppress-stale");
  });

  it("dispatches the recomputed window at the live revision", () => {
    expect(prefetchDispatchDecision({ plannedRevision: 13, liveRevision: 13 }))
      .toBe("dispatch");
  });

  it("suppresses the live tempo revision while its Quick Recap rebuild is still pending", () => {
    expect(prefetchDispatchDecision({
      plannedRevision: 13,
      liveRevision: 13,
      blockedThroughRevision: 13,
    })).toBe("suppress-stale");
    expect(prefetchDispatchDecision({
      plannedRevision: 14,
      liveRevision: 14,
      blockedThroughRevision: 13,
    })).toBe("dispatch");
  });


  it("re-dispatches the current hold target after a rebuild remap", () => {
    const journey = videoFirstJourney();
    const steps = buildPlaybackSteps(journey);
    const stopIndex = steps.findIndex((step) => step.kind === "stop");
    const holdTarget = playbackHoldTargetMedia(journey, steps[stopIndex]);
    const planned = planPrefetchWindow({
      stepCount: steps.length,
      stepIndex: stopIndex,
      budgetMs: readyMsAheadForTempo("standard"),
      durationForStep: () => NARRATIVE_TIMING_PROFILES.full.standard.imageRoleMs.representative,
      assetIdsForStep: (index) => {
        const step = steps[index];
        if (step?.kind !== "media") return [];
        const asset = playbackMediaForPoint(journey, step.pointIndex)[step.mediaIndex];
        return asset ? [asset.id] : [];
      },
    });
    const liveAssets = includePlaybackPrefetchHoldTarget(
      planned.assetIds,
      holdTarget?.id ?? null,
    );

    expect(prefetchDispatchDecision({ plannedRevision: 20, liveRevision: 21 }))
      .toBe("suppress-stale");
    expect(prefetchDispatchDecision({ plannedRevision: 21, liveRevision: 21 }))
      .toBe("dispatch");
    expect(holdTarget?.id).toBe("i0");
    expect(liveAssets).toContain("i0");
  });
});

describe("Home hydration prefetch topology (#235)", () => {
  it("keeps prefetch window and hold target on the director session topology after late Home hydration", () => {
    const journey = videoFirstJourney();
    const initialSnapshot = { journeyId: journey.id, homeContext: null };
    const frozenSteps = buildPlaybackSteps(journey, initialSnapshot.homeContext);
    const stepIndex = frozenSteps.findIndex((step) => step.kind === "media");
    const currentStep = frozenSteps[stepIndex];
    if (!currentStep) throw new Error("media fixture missing");

    const eligibleHome = {
      prelude: {
        eligible: true as const,
        reason: "eligible" as const,
        cameraTarget: {
          kind: "home" as const,
          homeBaseId: "home-1",
          latitude: 22.3,
          longitude: 114.2,
          anchor: { x: 1, y: 2, z: 3 },
        },
      },
      epilogue: {
        eligible: true as const,
        reason: "eligible" as const,
        cameraTarget: {
          kind: "home" as const,
          homeBaseId: "home-1",
          latitude: 22.3,
          longitude: 114.2,
          anchor: { x: 1, y: 2, z: 3 },
        },
      },
    };

    const planAssets = (steps: ReturnType<typeof buildPlaybackSteps>) => {
      const window = planPrefetchWindow({
        stepCount: steps.length,
        stepIndex,
        budgetMs: readyMsAheadForTempo("standard"),
        durationForStep: () => NARRATIVE_TIMING_PROFILES.full.standard.imageRoleMs.representative,
        assetIdsForStep: (index) => {
          const step = steps[index];
          if (step?.kind !== "media") return [];
          const asset = playbackMediaForPoint(journey, step.pointIndex)[step.mediaIndex];
          return asset ? [asset.id] : [];
        },
      });
      const holdTarget = playbackHoldTargetMedia(journey, steps[stepIndex]);
      return {
        assetIds: includePlaybackPrefetchHoldTarget(window.assetIds, holdTarget?.id ?? null),
        holdTargetId: holdTarget?.id ?? null,
      };
    };

    const before = planAssets(frozenSteps);
    const hydratedSnapshot = resolvePlaybackSessionHomeContextSnapshot(
      initialSnapshot,
      journey,
      eligibleHome,
    );
    expect(hydratedSnapshot).toBe(initialSnapshot);

    const afterSteps = buildPlaybackSteps(journey, hydratedSnapshot.homeContext);
    expect(playbackStepIdentity(journey, afterSteps[stepIndex])).toBe(
      playbackStepIdentity(journey, currentStep),
    );
    expect(planAssets(afterSteps)).toEqual(before);

    const liveHydratedSteps = buildPlaybackSteps(journey, eligibleHome);
    expect(playbackStepIdentity(journey, liveHydratedSteps[stepIndex])).not.toBe(
      playbackStepIdentity(journey, currentStep),
    );
  });
});

describe("readyMsAheadForTempo", () => {
  it.each([
    ["fast", 7300],
    ["standard", 6200],
    ["immersive", 4500],
  ] as const)("keeps the %s tempo budget", (tempo, expectedMs) => {
    expect(readyMsAheadForTempo(tempo)).toBe(expectedMs);
  });

  it("prepares farther ahead in time as tempo gets faster", () => {
    expect(readyMsAheadForTempo("fast")).toBeGreaterThan(readyMsAheadForTempo("standard"));
    expect(readyMsAheadForTempo("standard")).toBeGreaterThan(readyMsAheadForTempo("immersive"));
  });

  it("never budgets less than one image beat of the same tempo", () => {
    for (const tempo of ["fast", "standard", "immersive"] as const) {
      expect(readyMsAheadForTempo(tempo))
        .toBeGreaterThanOrEqual(NARRATIVE_TIMING_PROFILES.full[tempo].imageRoleMs.representative);
    }
  });
});

describe("planPrefetchWindow", () => {
  it("grows the asset window from immersive through standard to fast", () => {
    const [immersive, standard, fast] = (["immersive", "standard", "fast"] as const).map(
      (tempo) => {
        const steps = imageJourneySteps(tempo, 5, 12);
        const stepIndex = mediaStepIndex(steps, "p2-image0");
        return planFor(steps, stepIndex, readyMsAheadForTempo(tempo)).assetIds.length;
      },
    );
    expect(standard).toBeGreaterThan(immersive);
    expect(fast).toBeGreaterThan(standard);
    // immersive keeps at least the pre-#197 current + next floor.
    expect(immersive).toBeGreaterThanOrEqual(2);
  });

  it("never spends more than the budget once the next displayed asset is reached", () => {
    for (const tempo of ["fast", "standard", "immersive"] as const) {
      const steps = imageJourneySteps(tempo, 5, 12);
      const budgetMs = readyMsAheadForTempo(tempo);
      for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
        const window = planFor(steps, stepIndex, budgetMs);
        const firstAssetAhead = steps.findIndex(
          (step, index) => index > stepIndex && step.assetIds.length > 0,
        );
        if (window.coveredDurationMs > budgetMs) {
          // The single documented exception: the beats leading to the next
          // asset cost more than the whole budget, and that asset is still
          // prepared because the director holds on it.
          expect(window.lastStepIndex).toBe(firstAssetAhead);
          continue;
        }
        expect(window.coveredDurationMs).toBeLessThanOrEqual(budgetMs);
      }
    }
  });

  it("keeps a window inside the budget while a chapter's own images run", () => {
    for (const tempo of ["fast", "standard", "immersive"] as const) {
      const steps = imageJourneySteps(tempo, 5, 12);
      const budgetMs = readyMsAheadForTempo(tempo);
      // The first image of a 12-image chapter: every step ahead in the budget
      // is another image of the same chapter, so no boundary beat intervenes.
      const stepIndex = mediaStepIndex(steps, "p2-image0");
      const window = planFor(steps, stepIndex, budgetMs);
      expect(window.coveredDurationMs).toBeLessThanOrEqual(budgetMs);
      expect(window.coveredDurationMs + NARRATIVE_TIMING_PROFILES.full[tempo].imageRoleMs.representative)
        .toBeGreaterThan(budgetMs);
    }
  });

  it("stays bounded on a 60-image Journey at the fastest tempo", () => {
    const steps = imageJourneySteps("fast", 5, 12);
    expect(steps.filter((step) => step.assetIds.length > 0)).toHaveLength(60);
    const widest = Math.max(...steps.map(
      (_, stepIndex) => planFor(steps, stepIndex, readyMsAheadForTempo("fast")).assetIds.length,
    ));
    expect(widest).toBe(5);
    expect(widest).toBeLessThanOrEqual(MAX_PREFETCH_ASSETS);
  });

  it("keeps one 60-media dense chapter bounded across tempo changes and seeks", () => {
    for (const tempo of ["fast", "standard", "immersive"] as const) {
      const steps = imageJourneySteps(tempo, 1, 60);
      const budgetMs = readyMsAheadForTempo(tempo);
      for (const mediaIndex of [0, 29, 59]) {
        const targetId = `p0-image${mediaIndex}`;
        const targetStep = mediaStepIndex(steps, targetId);
        const window = planFor(steps, targetStep, budgetMs);
        expect(window.assetIds[0]).toBe(targetId);
        expect(window.assetIds.length).toBeLessThanOrEqual(MAX_PREFETCH_ASSETS);
        expect(window.assetIds.every((assetId) => mediaStepIndex(steps, assetId) >= targetStep)).toBe(true);
      }
    }
  });

  it("caps the window when the steps ahead carry no duration to spend", () => {
    const steps: PrefetchStep[] = Array.from(
      { length: 60 },
      (_, index) => ({ durationMs: 0, assetIds: [`image${index}`] }),
    );
    expect(planFor(steps, 0, 7_300).assetIds).toHaveLength(MAX_PREFETCH_ASSETS);
  });

  it("derives a window after a seek only from the new index", () => {
    const steps = imageJourneySteps("fast", 5, 12);
    const budgetMs = readyMsAheadForTempo("fast");
    const seekTargetIndex = mediaStepIndex(steps, "p3-image4");
    const afterSeek = planFor(steps, seekTargetIndex, budgetMs);
    expect(afterSeek.assetIds[0]).toBe("p3-image4");
    for (const assetId of afterSeek.assetIds) {
      expect(mediaStepIndex(steps, assetId)).toBeGreaterThanOrEqual(seekTargetIndex);
    }
    // The same index always produces the same window, whatever preceded it.
    expect(afterSeek).toEqual(planFor(steps, seekTargetIndex, budgetMs));
  });

  it("spends a video step's resolved duration rather than an image beat", () => {
    const profile = NARRATIVE_TIMING_PROFILES.full.fast;
    const steps: PrefetchStep[] = [
      { durationMs: profile.arrivalBaseMs, assetIds: [] },
      ...Array.from({ length: 4 }, (_, index) => ({
        durationMs: profile.videoMs,
        assetIds: [`video${index}`],
      })),
    ];
    const videoWindow = planFor(steps, 1, readyMsAheadForTempo("fast"));
    expect(videoWindow.assetIds).toEqual(["video0", "video1"]);
    expect(videoWindow.coveredDurationMs).toBe(profile.videoMs);
    // The same beats timed as images would have fitted more assets.
    const asImages = steps.map((step) => ({
      ...step,
      durationMs: step.assetIds.length > 0 ? profile.imageRoleMs.representative : step.durationMs,
    }));
    expect(planFor(asImages, 1, readyMsAheadForTempo("fast")).assetIds.length)
      .toBeGreaterThan(videoWindow.assetIds.length);
  });

  it("reaches the next displayed asset even when it costs more than the budget", () => {
    const steps: PrefetchStep[] = [
      { durationMs: 0, assetIds: [] },
      { durationMs: 9_000, assetIds: ["video0"] },
      { durationMs: 1_700, assetIds: ["image0"] },
    ];
    const window = planFor(steps, 0, 1_000);
    expect(window.assetIds).toEqual(["video0"]);
    expect(window.lastStepIndex).toBe(1);
  });

  it("warms exactly the next photo across long travel and empty stops, without extending a bare tail", () => {
    const gap: PrefetchStep[] = [
      { durationMs: 2_400, assetIds: ["shown"] },
      { durationMs: 800, assetIds: [] },
      { durationMs: 4_000, assetIds: [] },
      { durationMs: 900, assetIds: [] },
    ];
    expect(planFor(gap, 0, 1_000)).toEqual({
      assetIds: ["shown"], lastStepIndex: 1, coveredDurationMs: 800,
    });
    expect(planFor([
      ...gap,
      { durationMs: 2_000, assetIds: ["next"] },
      { durationMs: 500, assetIds: ["later"] },
    ], 0, 1_000)).toEqual({
      assetIds: ["shown", "next"], lastStepIndex: 4, coveredDurationMs: 7_700,
    });
  });

  it("returns nothing for an index outside the plan", () => {
    const steps = imageJourneySteps("standard", 1, 3);
    expect(planFor(steps, steps.length, 6_200).assetIds).toEqual([]);
    expect(planFor(steps, -1, 6_200).assetIds).toEqual([]);
  });
});

function routePoint(id: string, sortOrder: number): RoutePoint {
  return {
    id,
    journeyId: "journey-1",
    sortOrder,
    latitude: 22.3,
    longitude: 114.1 + sortOrder,
    label: id,
    isStop: true,
    occurredAt: null,
    note: null,
    createdAt: "2026-09-01T00:00:00.000Z",
  };
}

function mediaAsset(
  id: string,
  routePointId: string | null,
  mimeType: string,
  sortOrder: number,
): JourneyMediaAsset {
  return {
    id,
    journeyId: "journey-1",
    routePointId,
    fileName: id,
    mimeType,
    bytes: 1,
    sortOrder,
    createdAt: "2026-09-01T00:00:00.000Z",
  };
}

/** One route point whose media starts with two videos before the first image. */
function videoFirstJourney(): Journey {
  return {
    id: "journey-1",
    atlasId: "atlas-1",
    title: "Video first",
    startedOn: "2026-09-01",
    endedOn: null,
    note: "",
    lightColor: "#fff",
    revision: 1,
    createdByUserId: "user-1",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    routePoints: [routePoint("p0", 0)],
    media: [
      mediaAsset("v0", "p0", "video/mp4", 0),
      mediaAsset("v1", "p0", "video/mp4", 1),
      mediaAsset("i0", "p0", "image/jpeg", 2),
    ],
  };
}

describe("playbackHoldTargetMedia", () => {
  it("names the image a stop phase waits to decode, past any leading video", () => {
    const journey = videoFirstJourney();
    const stop = buildPlaybackSteps(journey).find((step) => step.kind === "stop");
    expect(playbackHoldTargetMedia(journey, stop)?.id).toBe("i0");
  });

  it("names a media step's own asset", () => {
    const journey = videoFirstJourney();
    const mediaStep = buildPlaybackSteps(journey).filter((step) => step.kind === "media")[1];
    expect(playbackHoldTargetMedia(journey, mediaStep)?.id).toBe("v1");
  });

  it("names nothing for a chapter without an image", () => {
    const journey = videoFirstJourney();
    journey.media = journey.media.filter((asset) => asset.mimeType.startsWith("video/"));
    const stop = buildPlaybackSteps(journey).find((step) => step.kind === "stop");
    expect(playbackMediaForPoint(journey, 0)).toHaveLength(2);
    expect(playbackHoldTargetMedia(journey, stop)).toBeNull();
  });
});
