import fc from "fast-check";
import { expect, it } from "vitest";
import { resolveNarrativeTiming, resolveNoteBeatDwellMs, type NarrativeTimingContext } from "./narrativeTiming";

const modes = fc.constantFrom("full", "quick-recap", "keepsake");
const tempos = ["fast", "standard", "immersive"] as const;
const timingTerm = fc.option(fc.oneof(fc.double(), fc.integer({ min: -30, max: 10_000 })), { nil: undefined });
const options = { seed: 675, numRuns: 100 };

it("returns whole non-negative milliseconds ordered by tempo (PRs #205 #209 #213 #256 #306 #580 #675)", () => {
  const contexts = fc.record<Omit<NarrativeTimingContext, "tempo">>({
    mode: modes,
    segmentKind: fc.constantFrom("home-prelude", "intro", "travel", "arrival", "media", "outro", "home-epilogue"),
    routeDistanceRadians: timingTerm,
    noteLength: timingTerm,
    mediaKind: fc.option(fc.constantFrom("image", "video"), { nil: undefined }),
    mediaRole: fc.option(fc.constantFrom("hero", "representative", "supporting", "burst"), { nil: undefined }),
    intrinsicDurationMs: timingTerm,
  });

  fc.assert(fc.property(contexts, (context) => {
    const [fast, standard, immersive] = tempos.map((tempo) => resolveNarrativeTiming({ ...context, tempo }));
    for (const duration of [fast, standard, immersive]) {
      expect(Number.isInteger(duration)).toBe(true);
      expect(duration).toBeGreaterThanOrEqual(0);
    }
    expect(fast).toBeLessThanOrEqual(standard);
    expect(standard).toBeLessThanOrEqual(immersive);
  }), options);
});

it("never shortens a travel beat or note beat as distance or note length grows (PRs #205 #209 #213 #256 #306 #580 #675)", () => {
  fc.assert(fc.property(modes, fc.constantFrom(...tempos),
    fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 400 }),
    fc.double({ min: 0, max: Math.PI, noNaN: true }), fc.double({ min: 0, max: Math.PI, noNaN: true }),
    (mode, tempo, noteA, noteB, distanceA, distanceB) => {
      const [shortNote, longNote] = [Math.min(noteA, noteB), Math.max(noteA, noteB)];
      const [near, far] = [Math.min(distanceA, distanceB), Math.max(distanceA, distanceB)];
      const arrival = (noteLength: number) => resolveNarrativeTiming({ mode, tempo, segmentKind: "arrival", noteLength });
      const travel = (routeDistanceRadians: number) => resolveNarrativeTiming({ mode, tempo, segmentKind: "travel", routeDistanceRadians });
      expect(arrival(shortNote)).toBeLessThanOrEqual(arrival(longNote));
      expect(travel(near)).toBeLessThanOrEqual(travel(far));
      const dwell = resolveNoteBeatDwellMs(shortNote);
      expect(Number.isInteger(dwell) && dwell >= 0).toBe(true);
      expect(dwell).toBeLessThanOrEqual(resolveNoteBeatDwellMs(longNote));
    }), options);
});
