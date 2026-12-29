import { useMemo } from "react";
import { waypointFacets } from "../scene/waypointFacets";
import { COVER_ROUTE_MAX_POINTS, coverRouteGeometry, type CoverRouteVec } from "./coverRouteGeometry";
import type { Journey, RoutePoint } from "./types";

const width = 156;
const height = 66;
const distance = (a: CoverRouteVec, b: CoverRouteVec) => Math.hypot(a.x - b.x, a.y - b.y);

function marker(role: keyof typeof waypointFacets, { x, y }: CoverRouteVec, scale = 1) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      {waypointFacets[role].map(([alpha, d]) => <path key={d} fillOpacity={alpha} d={d} />)}
      {role === "origin"
        ? <circle r="2.8" fill="none" stroke="currentColor" strokeWidth="1.2" />
        : <circle r="2.4" data-trace-tip="" />}
    </g>
  );
}

function traceInk(route: Journey["routePoints"]) {
  // Keep stop identity aligned with the Book projection's deduplicated
  // anchors. Never draw a shortcut over a malformed or incomplete position.
  const points: Pick<RoutePoint, "latitude" | "longitude" | "isStop">[] = [];
  const count = Math.min(route.length, COVER_ROUTE_MAX_POINTS);
  for (let i = 0; i < count; i++) {
    const point = route[count === route.length ? i : Math.round(i * (route.length - 1) / (count - 1))];
    if (!point) return null;
    const { latitude, longitude, isStop } = point;
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90
      || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return null;
    const last = points.at(-1);
    if (last && last.latitude === latitude
      && (last.longitude === longitude || Math.abs(last.longitude - longitude) === 360 || Math.abs(latitude) === 90)) {
      last.isStop ||= isStop;
    } else {
      points.push({ latitude, longitude, isStop });
    }
  }

  const geometry = coverRouteGeometry(points, width / height);
  if (geometry.kind === "none") return null;
  if (geometry.kind === "point") return marker("focus", { x: 90, y: 45 }, 1.8);

  // Reuse the antimeridian-aware fit, connecting only the actual anchors.
  // Smoothing tight switchbacks could imply extra turns or loops.
  const anchors = [geometry.start, ...geometry.curves.map(curve => curve.to)].map(({ x, y }) => ({
    x: 12 + Math.round(x * width * 100) / 100,
    y: 12 + Math.round(y * height * 100) / 100,
  }));
  if (anchors.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))) return null;
  const start = anchors[0];
  const end = anchors[anchors.length - 1];
  const joined = distance(start, end) < 13;

  // A real Stop on a bend is legible even at thumbnail size. Rank bends by
  // how much the two adjoining legs deviate from a direct connection.
  const bends = anchors.slice(1, -1).flatMap((anchor, index) => {
    if (!points[index + 1].isStop) return [];
    const before = anchors[index];
    const after = anchors[index + 2];
    const turn = distance(before, anchor) + distance(anchor, after) - distance(before, after);
    return turn > 0.5 ? [{ anchor, turn }] : [];
  });
  const stops: CoverRouteVec[] = [];
  for (const { anchor } of bends.sort((a, b) => b.turn - a.turn)) {
    if (distance(start, anchor) < 14 || distance(end, anchor) < 14
      || stops.some(stop => distance(stop, anchor) < 14)) continue;
    stops.push(anchor);
    if (stops.length === 3) break;
  }

  return (
    <>
      <path
        className="journey-trace__line" pathLength={1}
        d={`M${anchors.map(({ x, y }) => `${x} ${y}`).join("L")}`}
        fill="none" stroke="currentColor" strokeOpacity="0.8" strokeWidth="1.25"
        strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"
      />
      {stops.map(({ x, y }) => <circle key={`${x},${y}`} cx={x} cy={y} r="2.6" />)}
      {!joined && marker("origin", start)}
      {marker(joined ? "focus" : "destination", end, 1.15)}
    </>
  );
}

export function JourneyTrace({ journey, className }: { journey: Journey; className?: string }) {
  const ink = useMemo(() => traceInk(journey.routePoints), [journey.routePoints]);
  return (
    <svg className={className} viewBox="0 0 180 90" fill="currentColor" aria-hidden="true" focusable="false" pointerEvents="none">
      {ink}
    </svg>
  );
}
