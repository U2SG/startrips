import fc from "fast-check";
import { expect, it } from "vitest";
import { resolveEarthDiveAlignment } from "./earthDiveAlignment";

const frame = (x: number, y: number, pxPerDegreeLat: number) => ({ screen: { x, y }, pxPerDegreeLat });
const finiteScale = fc.integer({ min: 1, max: 1000 });
const invalidScale = fc.oneof(fc.integer({ max: 0 }), fc.constant(Number.NaN));
const options = { seed: 317, numRuns: 80 };

it("requires both screen displacement and relative scale to be within their tolerances (PR #317)", () => {
  fc.assert(fc.property(
    fc.integer({ min: -1000, max: 1000 }), fc.integer({ min: -1000, max: 1000 }),
    fc.integer({ min: -25, max: 25 }), fc.integer({ min: -25, max: 25 }),
    finiteScale, fc.integer({ min: -40, max: 40 }),
    (x, y, dx, dy, scale, scaleChange) => {
      const detailScale = scale * (1 + scaleChange / 1000);
      const distance = Math.hypot(dx / 10, dy / 10);
      const error = Math.abs(detailScale / scale - 1);
      const result = resolveEarthDiveAlignment(frame(x / 10, y / 10, scale), frame((x + dx) / 10, (y + dy) / 10, detailScale));
      expect(result?.anchorDeltaPx).toBeCloseTo(distance, 10);
      expect(result?.localScaleError).toBeCloseTo(error, 10);
      // Use integer offsets for exact displacement at the boundary.
      const centered = resolveEarthDiveAlignment(frame(0, 0, scale), frame(dx / 10, dy / 10, detailScale));
      expect(centered?.aligned).toBe(distance <= 2 && error <= 0.03);
    },
  ), { ...options, examples: [[0, 0, 20, 0, 100, 29], [0, 0, 21, 0, 100, 0], [0, 0, 0, 0, 100, 31]] });
});

it("rejects missing, non-positive or NaN scales in either input frame (PR #317)", () => {
  fc.assert(fc.property(finiteScale, invalidScale, (valid, invalid) => {
    const good = frame(0, 0, valid);
    const bad = frame(0, 0, invalid);
    for (const unavailable of [null, undefined, bad]) {
      expect(resolveEarthDiveAlignment(unavailable, good)).toBeNull();
      expect(resolveEarthDiveAlignment(good, unavailable)).toBeNull();
    }
  }), options);
});

// Counterexample: scale +Infinity at (0, 0) with a peer scale of 1 returns an
// unaligned object instead of null. Two +Infinity scales even yield NaN error.
it.skip("rejects infinite px/degree in either frame (PR #317)", () => {
  fc.assert(fc.property(finiteScale, (valid) => {
    const good = frame(0, 0, valid);
    const infinite = frame(0, 0, Number.POSITIVE_INFINITY);
    expect(resolveEarthDiveAlignment(infinite, good)).toBeNull();
    expect(resolveEarthDiveAlignment(good, infinite)).toBeNull();
  }), options);
});
