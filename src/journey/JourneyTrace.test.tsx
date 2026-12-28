import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COVER_ROUTE_MAX_POINTS } from "./coverRouteGeometry";
import { JourneyTrace } from "./JourneyTrace";
import type { Journey } from "./types";

type Position = [latitude: number, longitude: number, isStop?: boolean];

function trace(...positions: Position[]) {
  const routePoints = positions.map(([latitude, longitude, isStop = false]) => ({ latitude, longitude, isStop }));
  const journey = { routePoints } as Journey;
  Object.defineProperty(journey, "media", { get() { throw Error("A route must not read media"); } });
  return renderToStaticMarkup(<JourneyTrace journey={journey} />);
}

function line(svg: string) {
  const path = svg.match(/<path [^>]*class="journey-trace__line"[^>]*>/)?.[0];
  return path?.match(/ d="([^"]+)"/)?.[1];
}

describe("JourneyTrace", () => {
  it("uses the short antimeridian crossing and preserves direction", () => {
    const route = line(trace([0, 179], [1, -179]));
    expect(route).toBeDefined();
    expect(route).toBe(line(trace([0, -1], [1, 1])));
    expect(route).not.toBe(line(trace([1, -179], [0, 179])));
  });

  it("does not invent a leg for an empty, coincident or broken route", () => {
    expect(trace()).not.toMatch(/<path|<circle/);
    const single = trace([0, 180]);
    expect(single).toContain("<circle");
    expect(line(single)).toBeUndefined();
    expect(trace([0, 180], [0, -180])).toBe(single);
    expect(trace([90, 42], [90, -6])).toBe(single);
    expect(trace([1, 2], [NaN, 3], [4, 5])).not.toMatch(/<path|<circle/);
    expect(trace([0, 0], [Number.MIN_VALUE, 0])).not.toMatch(/NaN|Infinity/);
  });

  it("marks only actual stops, including a stop at a duplicate coordinate", () => {
    const transit = trace([0, 0], [4, 3], [0, 6]);
    const stop = trace([0, 0], [4, 3], [4, 3, true], [0, 6]);
    expect(line(stop)).toBe(line(transit));
    expect(transit.match(/<circle/g)).toHaveLength(2);
    expect(stop.match(/<circle/g)).toHaveLength(3);
  });

  it("bounds the illustrated vertices and dots on an oversized route", () => {
    const points = Array.from({ length: 1000 }, (_, i): Position => [i % 2, i / 10, true]);
    const svg = trace(...points);
    expect(line(svg)?.split("L")).toHaveLength(COVER_ROUTE_MAX_POINTS);
    expect(svg.match(/<circle/g)?.length).toBeLessThanOrEqual(5);
  });
});
