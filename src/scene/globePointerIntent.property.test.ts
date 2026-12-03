import fc from "fast-check";
import { expect, it } from "vitest";
import { globeDragDisplacementPx, isGlobeDrag, rebaseGlobeDragSample } from "./globePointerIntent";

const screenOrigin = fc.record({
  x: fc.integer({ min: -5000, max: 5000 }),
  y: fc.integer({ min: -5000, max: 5000 }),
});

it("uses the press origin even after jitter accumulates many pixels of travel (PRs #108 #274 #279 #594 #624 #710)", () => {
  fc.assert(fc.property(screenOrigin, fc.integer({ min: 4, max: 30 }), fc.integer({ min: -10, max: 10 }),
    (press, jitterCount, finalDx) => {
      const sample = rebaseGlobeDragSample(1, press, 0, false);
      for (let index = 0; index < jitterCount; index += 1) {
        const current = { x: press.x + (index % 2 ? 2 : -2), y: press.y };
        expect(isGlobeDrag(globeDragDisplacementPx(sample.origin, current))).toBe(false);
      }
      const current = { x: press.x + finalDx, y: press.y };
      expect(globeDragDisplacementPx(sample.origin, current)).toBe(Math.abs(finalDx));
      expect(isGlobeDrag(globeDragDisplacementPx(sample.origin, current))).toBe(Math.abs(finalDx) >= 6);
    }), { seed: 594, numRuns: 90 });
});
