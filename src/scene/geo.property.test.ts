import fc from "fast-check";
import { expect, it } from "vitest";
import { buildRouteArcLegSamples, buildRouteArcSamples, routeArcVertexCount, routePointAnchor } from "./geo";

const coordinate = fc.record({
  lat: fc.integer({ min: -900, max: 900 }).map((lat) => lat / 10),
  lon: fc.integer({ min: -1800, max: 1800 }).map((lon) => lon / 10),
});

it("keeps every anchor in the whole route and individual leg samples within a shared vertex budget (PRs #220 #502 #716)", () => {
  fc.assert(fc.property(fc.array(coordinate, { minLength: 2, maxLength: 12 }), fc.nat({ max: 100 }),
    (points, spareVertices) => {
      const maxVertices = 2 * (points.length - 1) + spareVertices;
      const maxAngle = Math.PI / 24;
      const legs = buildRouteArcLegSamples(points, maxAngle, maxVertices);
      const whole = buildRouteArcSamples(points, maxAngle, maxVertices);
      expect(legs).toHaveLength(points.length - 1);
      expect(routeArcVertexCount(whole)).toBeLessThanOrEqual(maxVertices);
      expect(Array.from(whole.directions)).toEqual(legs.flatMap(({ directions }) => Array.from(directions)));

      legs.forEach(({ directions }, index) => {
        const expected = points.slice(index, index + 2)
          .map(({ lat, lon }) => routePointAnchor(lat, lon, 1).normalize().toArray());
        expect(Array.from(directions.slice(0, 3))).toEqual(expected[0].map(Math.fround));
        expect(Array.from(directions.slice(-3))).toEqual(expected[1].map(Math.fround));
      });
    }), { seed: 716, numRuns: 60 });
});
