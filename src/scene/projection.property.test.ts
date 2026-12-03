import fc from "fast-check";
import { Matrix4, PerspectiveCamera } from "three";
import { expect, it } from "vitest";
import { buildRouteArcLegSamples, ROUTE_ANCHOR_RADIUS } from "./geo";
import { createGeoProjectionFrame, projectGeographicAnchorToViewport, projectLocalPointToViewport, updateGeoProjectionFrame } from "./projection";

it("projects a sampled antimeridian endpoint onto the same viewport anchor across longitude wraps (PRs #241 #716)", () => {
  fc.assert(fc.property(
    fc.integer({ min: -80, max: 80 }), fc.integer({ min: -80, max: 80 }),
    fc.integer({ min: 0, max: 50 }), fc.integer({ min: 1, max: 50 }),
    fc.integer({ min: 160, max: 3840 }), fc.integer({ min: 160, max: 2160 }),
    (fromLat, toLat, west, east, width, height) => {
      const from = { lat: fromLat, lon: 180 - west / 10 };
      const to = { lat: toLat, lon: -180 + east / 10 };
      const camera = new PerspectiveCamera(50, width / height, 0.1, 100);
      camera.position.z = 6;
      camera.updateMatrixWorld();
      const frame = updateGeoProjectionFrame(createGeoProjectionFrame(), camera, new Matrix4(), width, height);
      const [leg] = buildRouteArcLegSamples([from, to]);
      const [x, y, z] = leg.directions.slice(-3);
      const sample = projectLocalPointToViewport(frame, x * ROUTE_ANCHOR_RADIUS, y * ROUTE_ANCHOR_RADIUS, z * ROUTE_ANCHOR_RADIUS, { x: 0, y: 0 });
      const anchor = projectGeographicAnchorToViewport(frame, to.lat, to.lon, { x: 0, y: 0 });
      const wrapped = projectGeographicAnchorToViewport(frame, to.lat, to.lon + 360, { x: 0, y: 0 });
      expect(wrapped.x).toBeCloseTo(anchor.x, 9);
      expect(wrapped.y).toBeCloseTo(anchor.y, 9);
      // Route vertices are stored as float32 before they are projected.
      expect(sample.x).toBeCloseTo(anchor.x, 3);
      expect(sample.y).toBeCloseTo(anchor.y, 3);
    },
  ), { seed: 241, numRuns: 70 });
});
