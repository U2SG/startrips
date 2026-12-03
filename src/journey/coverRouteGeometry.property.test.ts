import fc from "fast-check";
import { expect, it } from "vitest";
import { coverRouteGeometry, type CoverRouteGeometry } from "./coverRouteGeometry";

function path(geometry: CoverRouteGeometry) {
  if (geometry.kind !== "path") throw new Error("Expected a nondegenerate route");
  return geometry;
}

it("keeps every fitted route anchor and Bézier handle inside the cover band (PRs #650 #716)", () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: -90, max: 90 }), { minLength: 2, maxLength: 64 }),
    fc.integer({ min: 1, max: 150 }), (latitudes, aspectPercent) => {
      const points = latitudes.map((latitude, index) => {
        const longitude = 150 + index * 2;
        return { latitude, longitude: longitude > 180 ? longitude - 360 : longitude };
      });
      const { start, curves, end } = path(coverRouteGeometry(points, aspectPercent / 100 + 0.1));
      expect(curves).toHaveLength(points.length - 1);
      expect(curves.at(-1)?.to).toEqual(end);
      const anchors = [start, ...curves.map(({ to }) => to)];
      for (const [index, anchor] of anchors.entries()) {
        if (index > 0) expect(anchor.x).toBeGreaterThan(anchors[index - 1].x);
      }
      for (const { x, y } of [...anchors, ...curves.flatMap(({ c1, c2 }) => [c1, c2])]) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(1);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(1);
      }
    }), { seed: 650, numRuns: 65 });
});

it("fits antimeridian crossings like the same short route translated to Greenwich (PRs #650 #716)", () => {
  fc.assert(fc.property(
    fc.array(fc.integer({ min: -80, max: 80 }), { minLength: 2, maxLength: 12 }),
    fc.constantFrom(-1, 1), fc.integer({ min: 1, max: 10 }),
    (latitudes, direction, step) => {
      const local = latitudes.map((latitude, index) => ({ latitude, longitude: direction * (index * step - step / 2) }));
      const wrapped = local.map(({ latitude, longitude }) => ({
        latitude, longitude: longitude < 0 ? 180 + longitude : -180 + longitude,
      }));
      const anchors = (geometry: ReturnType<typeof path>) => [geometry.start, ...geometry.curves.map(({ to }) => to)];
      const expected = anchors(path(coverRouteGeometry(local)));
      const actual = anchors(path(coverRouteGeometry(wrapped)));
      expect(actual).toHaveLength(expected.length);
      for (const [index, point] of actual.entries()) {
        expect(point.x).toBeCloseTo(expected[index].x, 10);
        expect(point.y).toBeCloseTo(expected[index].y, 10);
      }
    },
  ), { seed: 651, numRuns: 70 });
});
