import { describe, expect, it } from "vitest";
import fixtures from "./bond-fixtures.json";
import {
  computeBondGap,
  computeBondPath,
  computeContactOverlap,
  computeDockRadii,
  createBondStateMachine,
  deriveBondConfig,
  type BondAxis,
  type BondRect,
} from "./bond";

type Vec2 = [number, number];

type ParsedSegment =
  | { kind: "L"; p0: Vec2; p1: Vec2; startTangent: Vec2; endTangent: Vec2 }
  | { kind: "A"; p0: Vec2; p1: Vec2; r: number; center: Vec2; sweep: number; startTangent: Vec2; endTangent: Vec2 }
  | { kind: "C"; p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2; startTangent: Vec2; endTangent: Vec2 };

function normalize(dx: number, dy: number): Vec2 {
  const len = Math.hypot(dx, dy);
  if (len <= 1e-12) throw new Error("Degenerate zero-length tangent vector");
  return [dx / len, dy / len];
}

function angleDegrees(a: Vec2, b: Vec2): number {
  const dot = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1]));
  return (Math.acos(dot) * 180) / Math.PI;
}

/** Parse all non-degenerate boundary segments (`L`, `A`, `C`) with exact start/end unit tangents. */
function parsePathSegments(pathData: string): ParsedSegment[] {
  const tokens = pathData.trim().split(/\s+/);
  const segments: ParsedSegment[] = [];
  let cx = 0;
  let cy = 0;
  let i = 0;

  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === "M") {
      cx = Number(tokens[i++]);
      cy = Number(tokens[i++]);
    } else if (cmd === "L") {
      const nx = Number(tokens[i++]);
      const ny = Number(tokens[i++]);
      if (Math.hypot(nx - cx, ny - cy) > 1e-6) {
        const t = normalize(nx - cx, ny - cy);
        segments.push({ kind: "L", p0: [cx, cy], p1: [nx, ny], startTangent: t, endTangent: t });
      }
      cx = nx;
      cy = ny;
    } else if (cmd === "A") {
      const rx = Number(tokens[i++]);
      const ry = Number(tokens[i++]);
      i += 1; // x-axis-rotation (0)
      const largeArc = Number(tokens[i++]);
      const sweep = Number(tokens[i++]);
      const nx = Number(tokens[i++]);
      const ny = Number(tokens[i++]);
      const d = Math.hypot(nx - cx, ny - cy);
      if (d > 1e-6 && rx > 1e-6 && Math.abs(rx - ry) < 1e-4 && largeArc === 0) {
        const mx = (cx + nx) / 2;
        const my = (cy + ny) / 2;
        const dx = nx - cx;
        const dy = ny - cy;
        const halfChord = d / 2;
        const h = Math.sqrt(Math.max(0, rx * rx - halfChord * halfChord));
        // In y-down screen coordinates, sweep=1 (clockwise) puts the center to the right of chord.
        const sign = sweep === 1 ? 1 : -1;
        const ox = mx + sign * (-dy / d) * h;
        const oy = my + sign * (dx / d) * h;
        const startTangent = normalize(-sign * (cy - oy), sign * (cx - ox));
        const endTangent = normalize(-sign * (ny - oy), sign * (nx - ox));
        segments.push({
          kind: "A",
          p0: [cx, cy],
          p1: [nx, ny],
          r: rx,
          center: [ox, oy],
          sweep,
          startTangent,
          endTangent,
        });
      }
      cx = nx;
      cy = ny;
    } else if (cmd === "C") {
      const x1 = Number(tokens[i++]);
      const y1 = Number(tokens[i++]);
      const x2 = Number(tokens[i++]);
      const y2 = Number(tokens[i++]);
      const x3 = Number(tokens[i++]);
      const y3 = Number(tokens[i++]);
      const startTangent = normalize(x1 - cx, y1 - cy);
      const endTangent = normalize(x3 - x2, y3 - y2);
      segments.push({
        kind: "C",
        p0: [cx, cy],
        p1: [x1, y1],
        p2: [x2, y2],
        p3: [x3, y3],
        startTangent,
        endTangent,
      });
      cx = x3;
      cy = y3;
    } else if (cmd === "Z") {
      // Closed subpath.
    } else {
      throw new Error(`Unexpected SVG command: ${cmd}`);
    }
  }
  return segments;
}

function extractCubicBeziers(pathData: string) {
  return parsePathSegments(pathData).filter((seg): seg is Extract<ParsedSegment, { kind: "C" }> => seg.kind === "C");
}

function evalCubicMid(seg: { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 }): Vec2 {
  return [
    0.125 * seg.p0[0] + 0.375 * seg.p1[0] + 0.375 * seg.p2[0] + 0.125 * seg.p3[0],
    0.125 * seg.p0[1] + 0.375 * seg.p1[1] + 0.375 * seg.p2[1] + 0.125 * seg.p3[1],
  ];
}

function assertValidPath(pathData: string) {
  expect(pathData).not.toMatch(/NaN|Infinity|undefined/i);
  const trimmed = pathData.trim();
  expect(trimmed.startsWith("M ")).toBe(true);
  expect(trimmed.endsWith("Z")).toBe(true);
}

function flattenPathToPolygon(pathData: string, curveSteps = 24): Vec2[] {
  const segments = parsePathSegments(pathData);
  const points: Vec2[] = [];
  for (const seg of segments) {
    if (points.length === 0) points.push(seg.p0);
    if (seg.kind === "L") {
      points.push(seg.p1);
    } else if (seg.kind === "A") {
      const [ox, oy] = seg.center;
      const a0 = Math.atan2(seg.p0[1] - oy, seg.p0[0] - ox);
      const a1 = Math.atan2(seg.p1[1] - oy, seg.p1[0] - ox);
      let delta = a1 - a0;
      if (seg.sweep === 1 && delta < 0) delta += 2 * Math.PI;
      if (seg.sweep === 0 && delta > 0) delta -= 2 * Math.PI;
      for (let step = 1; step <= curveSteps; step += 1) {
        const a = a0 + (delta * step) / curveSteps;
        points.push([ox + seg.r * Math.cos(a), oy + seg.r * Math.sin(a)]);
      }
    } else {
      for (let step = 1; step <= curveSteps; step += 1) {
        const t = step / curveSteps;
        const mt = 1 - t;
        const x = mt * mt * mt * seg.p0[0]
          + 3 * mt * mt * t * seg.p1[0]
          + 3 * mt * t * t * seg.p2[0]
          + t * t * t * seg.p3[0];
        const y = mt * mt * mt * seg.p0[1]
          + 3 * mt * mt * t * seg.p1[1]
          + 3 * mt * t * t * seg.p2[1]
          + t * t * t * seg.p3[1];
        points.push([x, y]);
      }
    }
  }
  return points;
}

function polygonBounds(pts: Vec2[]): BondRect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function polygonArea(pts: Vec2[]): number {
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    sum += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return Math.abs(sum) / 2;
}

function pointInPolygon([px, py]: Vec2, pts: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    const intersects = (yi > py) !== (yj > py)
      && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

describe("bond shared fixtures — dock radii (DOCK-01..06)", () => {
  for (const testCase of fixtures.dockRadii.pointCases) {
    it(`${testCase.id}: ${testCase.description}`, () => {
      const result = computeDockRadii(testCase.d, testCase.config);
      expect(Math.abs(result.rIn - testCase.expected.rIn)).toBeLessThanOrEqual(fixtures.tolerances.radius);
      expect(Math.abs(result.rOut - testCase.expected.rOut)).toBeLessThanOrEqual(fixtures.tolerances.radius);
    });
  }

  for (const sweep of fixtures.dockRadii.sweepCases) {
    it(`${sweep.id}: ${sweep.description}`, () => {
      const ds: number[] = [];
      for (let d = sweep.start; d < sweep.end - 1e-9; d += sweep.step) {
        ds.push(d);
      }
      ds.push(sweep.end);

      let prevRIn: number | null = null;
      let prevROut: number | null = null;
      for (const d of ds) {
        const { rIn, rOut } = computeDockRadii(d, sweep.config);
        expect(Number.isFinite(rIn)).toBe(true);
        expect(Number.isFinite(rOut)).toBe(true);
        if (prevRIn !== null && prevROut !== null) {
          expect(rIn, `strictly decreasing rIn at d=${d}`).toBeLessThan(prevRIn);
          expect(rOut, `strictly increasing rOut at d=${d}`).toBeGreaterThan(prevROut);
        }
        const normalizedSum = rIn / sweep.config.rInMax + rOut / sweep.config.rCorner;
        expect(Math.abs(normalizedSum - 1), `cross-fade sum at d=${d}`).toBeLessThanOrEqual(
          fixtures.tolerances.radius,
        );
        prevRIn = rIn;
        prevROut = rOut;
      }
    });
  }

  for (const invalid of fixtures.dockRadii.invalidConfigs) {
    it(`${invalid.id}: rejects invalid dock config`, () => {
      expect(() => computeDockRadii(invalid.d, invalid.config)).toThrow();
    });
  }
});

describe("bond shared fixtures — state sequences (FSM-01..06)", () => {
  for (const seq of fixtures.stateSequences) {
    it(`${seq.id}: ${seq.description}`, () => {
      const fsm = createBondStateMachine(seq.config);
      for (const step of seq.steps) {
        const snap = step.action === "cancel"
          ? fsm.cancel()
          : fsm.update(step.gap!);
        expect(snap.state).toBe(step.expectedState);
        expect(Math.abs(snap.progress - step.expectedProgress)).toBeLessThanOrEqual(fixtures.tolerances.progress);
      }
    });
  }

  it("preserves hysteresis state when thresholds are updated via setConfig", () => {
    const fsm = createBondStateMachine({ gBond: 0, gBreak: 24 });
    expect(fsm.update(0).state).toBe("bonded");
    expect(fsm.update(14).state).toBe("bonded");

    // Raising gBreak while stretched must keep the active bond and rescale progress.
    fsm.setConfig({ gBond: 0, gBreak: 28 });
    const stretched = fsm.update(14);
    expect(stretched.state).toBe("bonded");
    expect(stretched.progress).toBeCloseTo(0.5, 6);

    // Lowering gBreak below current gap breaks the bond cleanly.
    fsm.setConfig({ gBond: 0, gBreak: 12 });
    const broken = fsm.update(14);
    expect(broken.state).toBe("detached");
    expect(broken.progress).toBe(0);

    // Raising gBreak while detached must not reconnect without contact.
    fsm.setConfig({ gBond: 0, gBreak: 32 });
    expect(fsm.update(10).state).toBe("detached");
  });
});

describe("bond shared fixtures — contact overlap", () => {
  for (const item of fixtures.overlap) {
    it(`dpr=${item.dpr} yields overlap=${item.expectedOverlap} (${item.expectedDevicePixels} device px)`, () => {
      const overlap = computeContactOverlap(item.dpr);
      expect(Math.abs(overlap - item.expectedOverlap)).toBeLessThanOrEqual(fixtures.tolerances.overlap);
      const devicePixels = overlap * item.dpr;
      expect(Math.abs(devicePixels - Math.round(devicePixels))).toBeLessThanOrEqual(fixtures.tolerances.overlap);
      expect(Math.round(devicePixels)).toBe(item.expectedDevicePixels);
    });
  }

  it("rejects non-positive or non-finite dpr", () => {
    expect(() => computeContactOverlap(0)).toThrow();
    expect(() => computeContactOverlap(-2)).toThrow();
    expect(() => computeContactOverlap(Number.NaN)).toThrow();
  });
});

describe("bond shared fixtures — rOut facing corners, t=s continuity, and G1 tangents", () => {
  it(`${fixtures.pathCases.rOutVariation.id}: ${fixtures.pathCases.rOutVariation.description}`, () => {
    const c = fixtures.pathCases.rOutVariation;
    const progress = c.gap / c.gBreak;
    const dockLow = computeDockRadii(c.gap, { D: c.D, s: c.s, rInMax: c.rInMax, rCorner: c.rCornerLow });
    const dockHigh = computeDockRadii(c.gap, { D: c.D, s: c.s, rInMax: c.rInMax, rCorner: c.rCornerHigh });

    const pathLow = computeBondPath({
      source: c.source,
      target: c.target,
      axis: c.axis as BondAxis,
      state: "bonded",
      progress,
      radii: { source: c.sourceRadius, target: c.targetRadius, dock: dockLow },
      dpr: c.dpr,
    });
    const pathHigh = computeBondPath({
      source: c.source,
      target: c.target,
      axis: c.axis as BondAxis,
      state: "bonded",
      progress,
      radii: { source: c.sourceRadius, target: c.targetRadius, dock: dockHigh },
      dpr: c.dpr,
    });

    assertValidPath(pathLow);
    assertValidPath(pathHigh);
    expect(pathHigh).not.toBe(pathLow);

    // rCorner=0 leaves only the 4 far-corner arcs (r=22); rCorner=22 restores all 4 facing-corner arcs at r=22.
    const arcsLow = parsePathSegments(pathLow).filter((seg): seg is Extract<ParsedSegment, { kind: "A" }> => seg.kind === "A");
    const arcsHigh = parsePathSegments(pathHigh).filter((seg): seg is Extract<ParsedSegment, { kind: "A" }> => seg.kind === "A");
    expect(arcsLow.length).toBe(4);
    expect(arcsHigh.length).toBe(8);
    for (const arc of arcsHigh) {
      expect(arc.r).toBeGreaterThanOrEqual(c.minFacingArcRadius);
    }
    expect(pointInPolygon([c.cornerProbe.x, c.cornerProbe.y], flattenPathToPolygon(pathLow))).toBe(true);
    expect(pointInPolygon([c.cornerProbe.x, c.cornerProbe.y], flattenPathToPolygon(pathHigh))).toBe(false);
  });

  it(`${fixtures.pathCases.splitContinuity.id}: ${fixtures.pathCases.splitContinuity.description}`, () => {
    const c = fixtures.pathCases.splitContinuity;
    let prevTop: Extract<ParsedSegment, { kind: "C" }> | null = null;
    let prevMid: Vec2 | null = null;

    for (const gap of c.gaps) {
      const target: BondRect = {
        x: c.targetContact.x + gap,
        y: c.targetContact.y,
        width: c.targetContact.width,
        height: c.targetContact.height,
      };
      const dock = computeDockRadii(gap, c.config);
      const pathData = computeBondPath({
        source: c.source,
        target,
        axis: c.axis as BondAxis,
        state: "bonded",
        progress: gap / c.gBreak,
        radii: { source: c.sourceRadius, target: c.targetRadius, dock },
        dpr: c.dpr,
      });
      assertValidPath(pathData);
      const cubics = extractCubicBeziers(pathData);
      expect(cubics).toHaveLength(2);
      const top = cubics[0];
      const mid = evalCubicMid(top);

      if (prevTop && prevMid) {
        const dp0 = Math.hypot(top.p0[0] - prevTop.p0[0], top.p0[1] - prevTop.p0[1]);
        const dp3 = Math.hypot(top.p3[0] - prevTop.p3[0], top.p3[1] - prevTop.p3[1]);
        const dMid = Math.hypot(mid[0] - prevMid[0], mid[1] - prevMid[1]);
        expect(dp0).toBeLessThanOrEqual(c.maxStepDelta);
        expect(dp3).toBeLessThanOrEqual(c.maxStepDelta);
        expect(dMid).toBeLessThanOrEqual(c.maxStepDelta);
      }
      prevTop = top;
      prevMid = mid;
    }
  });

  it(`${fixtures.pathCases.tangentContinuity.id}: ${fixtures.pathCases.tangentContinuity.description}`, () => {
    const c = fixtures.pathCases.tangentContinuity;

    for (const gap of c.gaps) {
      const target: BondRect = {
        x: c.targetContact.x + gap,
        y: c.targetContact.y,
        width: c.targetContact.width,
        height: c.targetContact.height,
      };
      const dock = computeDockRadii(gap, c.config);
      const pathData = computeBondPath({
        source: c.source,
        target,
        axis: c.axis as BondAxis,
        state: "bonded",
        progress: gap / c.gBreak,
        radii: { source: c.sourceRadius, target: c.targetRadius, dock },
        dpr: c.dpr,
      });
      assertValidPath(pathData);

      const segments = parsePathSegments(pathData);
      const cubicIndices = segments
        .map((seg, idx) => (seg.kind === "C" ? idx : -1))
        .filter((idx) => idx >= 0);
      expect(cubicIndices).toHaveLength(2);

      for (const idx of cubicIndices) {
        const prev = segments[(idx - 1 + segments.length) % segments.length];
        const cubic = segments[idx];
        const next = segments[(idx + 1) % segments.length];
        const startAngle = angleDegrees(prev.endTangent, cubic.startTangent);
        const endAngle = angleDegrees(cubic.endTangent, next.startTangent);
        expect(startAngle, `gap=${gap} cubic#${idx} start tangent mismatch`).toBeLessThan(c.maxAngleDegrees);
        expect(endAngle, `gap=${gap} cubic#${idx} end tangent mismatch`).toBeLessThan(c.maxAngleDegrees);
      }
    }
  });

  for (const c of fixtures.pathCases.fullOutlineG1) {
    it(`${c.id}: ${c.description}`, () => {
      const sharpSourceVertices: Vec2[] = c.sourceRadius === 0
        ? [
          [c.source.x, c.source.y],
          [c.source.x + c.source.width, c.source.y],
          [c.source.x + c.source.width, c.source.y + c.source.height],
          [c.source.x, c.source.y + c.source.height],
        ]
        : [];
      const isSharpSourceVertex = (pt: Vec2): boolean =>
        sharpSourceVertices.some(([vx, vy]) => Math.hypot(pt[0] - vx, pt[1] - vy) < 1e-2);

      for (const gap of c.gaps) {
        const target: BondRect = {
          x: c.targetContact.x + gap,
          y: c.targetContact.y,
          width: c.targetContact.width,
          height: c.targetContact.height,
        };
        const dock = computeDockRadii(gap, c.config);
        expect(dock.rOut, `${c.id} dock.rOut > 0 at gap=${gap}`).toBeGreaterThan(0);

        const pathData = computeBondPath({
          source: c.source,
          target,
          axis: c.axis as BondAxis,
          state: "bonded",
          progress: gap / c.gBreak,
          radii: { source: c.sourceRadius, target: c.targetRadius, dock },
          dpr: c.dpr,
        });
        assertValidPath(pathData);
        expect(pathData.match(/\bM\b/g)?.length).toBe(1);
        expect(pathData.match(/\bZ\b/g)?.length).toBe(1);

        const segments = parsePathSegments(pathData);
        expect(segments.length).toBeGreaterThan(2);

        // Check turning angle at EVERY segment join around the closed outline.
        for (let idx = 0; idx < segments.length; idx += 1) {
          const cur = segments[idx];
          const next = segments[(idx + 1) % segments.length];
          const joinPt: Vec2 = cur.kind === "C" ? cur.p3 : cur.p1;
          if (cur.kind === "L" && next.kind === "L" && isSharpSourceVertex(joinPt)) {
            continue;
          }
          const turn = angleDegrees(cur.endTangent, next.startTangent);
          expect(turn, `${c.id} gap=${gap} join#${idx} (${cur.kind}->${next.kind})`).toBeLessThan(c.maxAngleDegrees);
        }

        // Verify the rendered facing convex corner arcs exist and have positive radius.
        const cubicIndices = segments
          .map((seg, idx) => (seg.kind === "C" ? idx : -1))
          .filter((idx) => idx >= 0);
        expect(cubicIndices).toHaveLength(2);

        const facingArcs: Extract<ParsedSegment, { kind: "A" }>[] = [];
        const findAdjacentArc = (startIdx: number, step: -1 | 1) => {
          for (let offset = 1; offset <= 2; offset += 1) {
            const seg = segments[(startIdx + step * offset + segments.length) % segments.length];
            if (seg.kind === "A") return seg;
            if (seg.kind !== "L") break;
          }
          return null;
        };

        const [topIdx, botIdx] = cubicIndices;
        if (c.sourceRadius > 0) {
          const srcTop = findAdjacentArc(topIdx, -1);
          const srcBot = findAdjacentArc(botIdx, 1);
          expect(srcTop, `${c.id} source top facing arc at gap=${gap}`).not.toBeNull();
          expect(srcBot, `${c.id} source bottom facing arc at gap=${gap}`).not.toBeNull();
          if (srcTop) facingArcs.push(srcTop);
          if (srcBot) facingArcs.push(srcBot);
        }
        if (c.targetRadius > 0) {
          const tgtTop = findAdjacentArc(topIdx, 1);
          const tgtBot = findAdjacentArc(botIdx, -1);
          expect(tgtTop, `${c.id} target top facing arc at gap=${gap}`).not.toBeNull();
          expect(tgtBot, `${c.id} target bottom facing arc at gap=${gap}`).not.toBeNull();
          if (tgtTop) facingArcs.push(tgtTop);
          if (tgtBot) facingArcs.push(tgtBot);
        }
        expect(facingArcs).toHaveLength(c.expectedFacingArcCount);
        for (const arc of facingArcs) {
          expect(arc.r, `${c.id} facing convex corner radius > 0 at gap=${gap}`).toBeGreaterThan(0);
        }
      }
    });
  }

  it(`${fixtures.pathCases.degenerateEdgeContact.id}: ${fixtures.pathCases.degenerateEdgeContact.description}`, () => {
    const c = fixtures.pathCases.degenerateEdgeContact;
    const dock = computeDockRadii(c.gap, c.config);
    const pathData = computeBondPath({
      source: c.source,
      target: c.target,
      axis: c.axis as BondAxis,
      state: "bonded",
      progress: c.gap / c.gBreak,
      radii: { source: c.sourceRadius, target: c.targetRadius, dock },
      dpr: c.dpr,
    });
    assertValidPath(pathData);
    expect(pathData.match(/\bM\b/g)?.length).toBe(1);
    expect(pathData.match(/\bZ\b/g)?.length).toBe(1);

    const poly = flattenPathToPolygon(pathData);
    const bounds = polygonBounds(poly);
    expect(bounds.x).toBeCloseTo(c.expectedBounds.x, 1);
    expect(bounds.y).toBeCloseTo(c.expectedBounds.y, 1);
    expect(bounds.width).toBeCloseTo(c.expectedBounds.width, 1);
    expect(bounds.height).toBeCloseTo(c.expectedBounds.height, 1);

    const area = polygonArea(poly);
    expect(area).toBeGreaterThan(8000);
    expect(area).toBeLessThanOrEqual(c.maxArea);

    for (const pt of c.insideProbes) {
      expect(pointInPolygon([pt.x, pt.y], poly), `inside probe (${pt.x}, ${pt.y})`).toBe(true);
    }
    for (const pt of c.outsideProbes) {
      expect(pointInPolygon([pt.x, pt.y], poly), `outside probe (${pt.x}, ${pt.y})`).toBe(false);
    }
  });
});

describe("deriveBondConfig & computeBondGap", () => {
  it("derives bond geometry from hit size and corner radius", () => {
    const circle = deriveBondConfig({ hitSize: 44, cornerRadius: 22 });
    const larger = deriveBondConfig({ hitSize: 56, cornerRadius: 28 });
    expect(circle.D).toBeGreaterThan(0);
    expect(circle.s).toBe(0.48);
    expect(circle.gBreak).toBeGreaterThan(circle.gBond);
    expect(larger.D).toBeGreaterThan(circle.D);
    expect(larger.rInMax).toBeGreaterThan(circle.rInMax);
    expect(circle.rCorner).toBe(22);
    expect(larger.rCorner).toBe(28);
    expect(larger.gBreak).toBeGreaterThan(circle.gBreak);
  });

  it("computes signed edge-to-edge gap on both axes", () => {
    const source: BondRect = { x: 40, y: 100, width: 88, height: 44 };
    const rightTarget: BondRect = { x: 140, y: 100, width: 44, height: 44 };
    expect(computeBondGap(source, rightTarget, "x")).toBe(12);
    const leftTarget: BondRect = { x: -10, y: 100, width: 44, height: 44 };
    expect(computeBondGap(source, leftTarget, "x")).toBe(6);
    const belowTarget: BondRect = { x: 60, y: 150, width: 44, height: 44 };
    expect(computeBondGap(source, belowTarget, "y")).toBe(6);
  });
});

describe("computeBondPath", () => {
  const cfg = deriveBondConfig({ hitSize: 44, cornerRadius: 22 });

  it.each<BondAxis>(["x", "y"])("produces a single closed merged outline whose neck strictly narrows over p in [0, 0.99] on axis %s", (axis) => {
    const source: BondRect = axis === "x"
      ? { x: 40, y: 100, width: 96, height: 44 }
      : { x: 100, y: 40, width: 44, height: 96 };

    const samples = [0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 0.95, 0.99];
    let prevWidth = Number.POSITIVE_INFINITY;

    for (const p of samples) {
      const gap = p * cfg.gBreak;
      const target: BondRect = axis === "x"
        ? { x: source.x + source.width + gap, y: 100, width: 44, height: 44 }
        : { x: 100, y: source.y + source.height + gap, width: 44, height: 44 };
      const dock = computeDockRadii(gap, cfg);
      const pathData = computeBondPath({
        source,
        target,
        axis,
        state: "bonded",
        progress: p,
        radii: { source: 22, target: 22, dock },
        dpr: 2,
      });

      assertValidPath(pathData);
      // Single closed merged outline: exactly one M and one Z.
      expect(pathData.match(/\bM\b/g)?.length).toBe(1);
      expect(pathData.match(/\bZ\b/g)?.length).toBe(1);

      const cubics = extractCubicBeziers(pathData);
      expect(cubics).toHaveLength(2);
      const midA = evalCubicMid(cubics[0]);
      const midB = evalCubicMid(cubics[1]);
      const neckWidth = axis === "x" ? Math.abs(midB[1] - midA[1]) : Math.abs(midB[0] - midA[0]);

      expect(neckWidth).toBeGreaterThan(0);
      expect(neckWidth).toBeLessThan(prevWidth);
      prevWidth = neckWidth;
    }
  });

  it("supports tall screen-edge docking without NaN or neck inversion", () => {
    const edgeSource: BondRect = { x: 0, y: 20, width: 16, height: 280 };
    let prevWidth = Number.POSITIVE_INFINITY;
    for (const p of [0, 0.3, 0.6, 0.9, 0.99]) {
      const gap = p * cfg.gBreak;
      const target: BondRect = { x: 16 + gap, y: 138, width: 44, height: 44 };
      const dock = computeDockRadii(gap, cfg);
      const pathData = computeBondPath({
        source: edgeSource,
        target,
        axis: "x",
        state: "bonded",
        progress: p,
        radii: { source: 0, target: 22, dock },
        dpr: 2,
      });
      assertValidPath(pathData);
      const cubics = extractCubicBeziers(pathData);
      expect(cubics).toHaveLength(2);
      const width = Math.abs(evalCubicMid(cubics[1])[1] - evalCubicMid(cubics[0])[1]);
      expect(width).toBeGreaterThan(0);
      expect(width).toBeLessThan(prevWidth);
      prevWidth = width;
    }
  });

  it("preserves exact union silhouette under overlapping and bottom-edge degenerate contact with rInMax=0", () => {
    // Negative overlap (-4px) on left edge with rInMax=0 must not fill bounding-box corners.
    const leftEdge: BondRect = { x: 0, y: 24, width: 24, height: 272 };
    const overlappingOrb: BondRect = { x: 20, y: 138, width: 44, height: 44 };
    const zeroDock = computeDockRadii(0, { D: 35.2, s: 0.48, rInMax: 0, rCorner: 22 });
    const leftPath = computeBondPath({
      source: leftEdge,
      target: overlappingOrb,
      axis: "x",
      state: "bonded",
      progress: 0,
      radii: { source: 0, target: 22, dock: zeroDock },
      dpr: 2,
    });
    assertValidPath(leftPath);
    expect(leftPath.match(/\bM\b/g)?.length).toBe(1);
    expect(leftPath.match(/\bZ\b/g)?.length).toBe(1);
    const leftPoly = flattenPathToPolygon(leftPath);
    expect(pointInPolygon([40, 60], leftPoly)).toBe(false);
    expect(pointInPolygon([40, 260], leftPoly)).toBe(false);
    expect(pointInPolygon([12, 60], leftPoly)).toBe(true);
    expect(pointInPolygon([42, 160], leftPoly)).toBe(true);

    // Bottom edge (Y axis, dir=-1) docked with rInMax=0 must keep empty side corners outside.
    const bottomEdge: BondRect = { x: 24, y: 296, width: 272, height: 24 };
    const bottomOrb: BondRect = { x: 138, y: 252, width: 44, height: 44 };
    const bottomPath = computeBondPath({
      source: bottomEdge,
      target: bottomOrb,
      axis: "y",
      state: "bonded",
      progress: 0,
      radii: { source: 0, target: 22, dock: zeroDock },
      dpr: 2,
    });
    assertValidPath(bottomPath);
    expect(bottomPath.match(/\bM\b/g)?.length).toBe(1);
    expect(bottomPath.match(/\bZ\b/g)?.length).toBe(1);
    const bottomPoly = flattenPathToPolygon(bottomPath);
    expect(pointInPolygon([60, 270], bottomPoly)).toBe(false);
    expect(pointInPolygon([260, 270], bottomPoly)).toBe(false);
    expect(pointInPolygon([60, 308], bottomPoly)).toBe(true);
    expect(pointInPolygon([160, 274], bottomPoly)).toBe(true);
  });

  it("returns two separate closed subpaths when detached or approaching", () => {
    const source: BondRect = { x: 40, y: 100, width: 96, height: 44 };
    const target: BondRect = { x: 180, y: 100, width: 44, height: 44 };

    for (const state of ["detached", "approach"] as const) {
      const pathData = computeBondPath({
        source,
        target,
        axis: "x",
        state,
        progress: 0,
        radii: { source: 22, target: 22 },
        dpr: 2,
      });
      assertValidPath(pathData);
      expect(pathData.match(/\bM\b/g)?.length).toBe(2);
      expect(pathData.match(/\bZ\b/g)?.length).toBe(2);
    }
  });
});
