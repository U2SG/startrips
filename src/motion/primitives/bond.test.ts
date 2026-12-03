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

/** Parse cubic Bézier segments (`C x1 y1 x2 y2 x3 y3`) together with their start point. */
function extractCubicBeziers(pathData: string): Array<{
  p0: [number, number];
  p1: [number, number];
  p2: [number, number];
  p3: [number, number];
}> {
  const tokens = pathData.trim().split(/\s+/);
  const cubics: Array<{
    p0: [number, number];
    p1: [number, number];
    p2: [number, number];
    p3: [number, number];
  }> = [];
  let cx = 0;
  let cy = 0;
  let i = 0;
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === "M" || cmd === "L") {
      cx = Number(tokens[i++]);
      cy = Number(tokens[i++]);
    } else if (cmd === "A") {
      i += 5; // rx ry rot large sweep
      cx = Number(tokens[i++]);
      cy = Number(tokens[i++]);
    } else if (cmd === "C") {
      const x1 = Number(tokens[i++]);
      const y1 = Number(tokens[i++]);
      const x2 = Number(tokens[i++]);
      const y2 = Number(tokens[i++]);
      const x3 = Number(tokens[i++]);
      const y3 = Number(tokens[i++]);
      cubics.push({ p0: [cx, cy], p1: [x1, y1], p2: [x2, y2], p3: [x3, y3] });
      cx = x3;
      cy = y3;
    } else if (cmd === "Z") {
      // Closed subpath.
    } else {
      throw new Error(`Unexpected SVG command: ${cmd}`);
    }
  }
  return cubics;
}

function evalCubicMid(seg: {
  p0: [number, number];
  p1: [number, number];
  p2: [number, number];
  p3: [number, number];
}): [number, number] {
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
      let prevRIn = Number.POSITIVE_INFINITY;
      let prevROut = Number.NEGATIVE_INFINITY;
      for (let d = sweep.start; d <= sweep.end + 1e-9; d += sweep.step) {
        const { rIn, rOut } = computeDockRadii(d, sweep.config);
        expect(Number.isFinite(rIn)).toBe(true);
        expect(Number.isFinite(rOut)).toBe(true);
        expect(rIn).toBeLessThanOrEqual(prevRIn + fixtures.tolerances.radius);
        expect(rOut).toBeGreaterThanOrEqual(prevROut - fixtures.tolerances.radius);
        expect(Math.abs(rIn * rOut)).toBeLessThanOrEqual(fixtures.tolerances.radius);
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

describe("deriveBondConfig & computeBondGap", () => {
  it("derives bond geometry from hit size and corner radius", () => {
    const circle = deriveBondConfig({ hitSize: 44, cornerRadius: 22 });
    const larger = deriveBondConfig({ hitSize: 56, cornerRadius: 28 });
    expect(circle.D).toBeGreaterThan(0);
    expect(circle.s).toBe(0.48);
    expect(circle.gBreak).toBeGreaterThan(circle.gBond);
    expect(larger.D).toBeGreaterThan(circle.D);
    expect(larger.rInMax).toBeGreaterThan(circle.rInMax);
    expect(larger.rOutMax).toBeGreaterThan(circle.rOutMax);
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
