import type { RoutePointPresentation } from "./routePresentation";
import { waypointFacets } from "./waypointFacets";

const roles = ["focus", "destination", "origin"] as const;
type Role = typeof roles[number];
type Point = {
  element: SVGCircleElement;
  routePointIndex: number;
  presentation: RoutePointPresentation;
};
type Anchor = { x: number; y: number };

export type WaypointTargets = Partial<Record<Role, Point>>;

function createWaypoint(role: Role) {
  const svg = "http://www.w3.org/2000/svg";
  const group = document.createElementNS(svg, "g");
  group.dataset.routeWaypoint = role;
  group.setAttribute("aria-hidden", "true");
  group.setAttribute("pointer-events", "none");
  group.setAttribute("fill", "currentColor");
  for (const [alpha, d] of waypointFacets[role]) {
    const path = document.createElementNS(svg, "path");
    path.setAttribute("fill-opacity", String(alpha));
    path.setAttribute("d", d);
    group.append(path);
  }
  return group;
}

/** At most three folded silhouettes behind existing beads, even on long routes.
 * The projected marker map already excludes the hidden hemisphere and keeps
 * the very same coordinates used by labels and the geographic hit layer. */
export function createRouteWaypoints() {
  const nodes = new Map<Role, SVGGElement>();
  let targets: WaypointTargets = {};
  const placed: Anchor[] = [];
  return {
    sync(next: WaypointTargets) {
      targets = next;
      for (const role of roles) {
        const point = targets[role];
        let node = nodes.get(role);
        if (!point) {
          node?.remove();
          continue;
        }
        if (!node) {
          node = createWaypoint(role);
          nodes.set(role, node);
        }
        if (node.nextElementSibling !== point.element) {
          node.style.display = "none";
          point.element.before(node);
        }
        node.style.opacity = String(point.presentation.temporalProgress);
      }
    },
    project(markers: ReadonlyMap<number, Anchor>) {
      placed.length = 0;
      for (const role of roles) {
        const point = targets[role];
        if (!point) continue;
        const node = nodes.get(role)!;
        const anchor = markers.get(point.routePointIndex);
        // On loops or distant views the focus wins, then the destination.
        // Never displace a real point to make room for its silhouette.
        if (!anchor || placed.some(p => Math.hypot(p.x - anchor.x, p.y - anchor.y) < 16)) {
          node.style.display = "none";
          continue;
        }
        node.setAttribute("transform", `translate(${anchor.x.toFixed(1)} ${anchor.y.toFixed(1)})`);
        node.style.removeProperty("display");
        placed.push(anchor);
      }
    },
  };
}
