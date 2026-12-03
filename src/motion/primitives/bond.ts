// Pure geometry and state-machine primitive for `#7 bond` (single-axis surface
// docking, stretch, and detachment). No DOM dependencies; shares cross-platform
// contract fixtures in `./bond-fixtures.json` with `mobile/ios/Sources/Design/Bond.swift`.

export type BondAxis = "x" | "y";
export type BondState = "approach" | "bonded" | "detached";

export interface DockRadiiConfig {
  /** Distance at which the outer corner reaches rOutMax. Must be > 0. */
  D: number;
  /** Transition split in (0, 1) where R_in reaches 0 and R_out begins. Defaults to 0.48. */
  s?: number;
  /** Maximum concave inner fillet radius at d <= 0. Must be >= 0. */
  rInMax: number;
  /** Maximum outer corner radius at d >= D. Must be >= 0. */
  rOutMax: number;
}

export interface DockRadii {
  rIn: number;
  rOut: number;
}

export interface BondStateConfig {
  /** Gap at or below which contact establishes a bond. Defaults to 0. */
  gBond?: number;
  /** Gap at or above which an active bond breaks. Must be > gBond and > 0. */
  gBreak: number;
}

export interface BondSnapshot {
  state: BondState;
  progress: number;
}

export interface BondConfig extends DockRadiiConfig, BondStateConfig {
  s: number;
  gBond: number;
}

export interface ControlGeometry {
  /** Square hit dimension of the control (e.g. CSS `--control-height` / 44px). */
  hitSize: number;
  /** Control corner radius (e.g. half hitSize for a circle, or tile/surface radius). */
  cornerRadius: number;
}

export interface BondRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BondRadiiInput {
  source: number;
  target: number;
  dock?: DockRadii;
}

export interface BondPathInput {
  source: BondRect;
  target: BondRect;
  axis: BondAxis;
  state: BondState;
  progress: number;
  radii: BondRadiiInput;
  dpr: number;
}

export interface BondStateMachine {
  update(gap: number): BondSnapshot;
  /** Update gBond/gBreak thresholds while preserving the current hysteresis state. */
  setConfig(cfg: BondStateConfig): void;
  cancel(): BondSnapshot;
  snapshot(): BondSnapshot;
}

export const DEFAULT_DOCK_SPLIT = 0.48;
export const DEFAULT_BOND_GAP = 0;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const u = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * Derive bond geometry parameters from real control dimensions instead of
 * hard-coding pixel literals.
 */
export function deriveBondConfig(geometry: ControlGeometry): BondConfig {
  if (!Number.isFinite(geometry.hitSize) || geometry.hitSize <= 0) {
    throw new RangeError(`Bond control hitSize must be a finite number > 0 (got ${geometry.hitSize})`);
  }
  if (!Number.isFinite(geometry.cornerRadius) || geometry.cornerRadius < 0) {
    throw new RangeError(`Bond control cornerRadius must be a finite number >= 0 (got ${geometry.cornerRadius})`);
  }
  const effectiveRadius = Math.min(geometry.cornerRadius, geometry.hitSize / 2);
  return {
    D: geometry.hitSize * 0.8,
    s: DEFAULT_DOCK_SPLIT,
    rInMax: effectiveRadius * 0.75,
    rOutMax: effectiveRadius * 0.65,
    gBond: DEFAULT_BOND_GAP,
    gBreak: geometry.hitSize * 0.55,
  };
}

/**
 * Compute concave inner fillet (`rIn`) and outer corner (`rOut`) radii from
 * separation distance `d`. Both radii are never simultaneously non-zero.
 */
export function computeDockRadii(d: number, cfg: DockRadiiConfig): DockRadii {
  const s = cfg.s ?? DEFAULT_DOCK_SPLIT;
  if (!Number.isFinite(d)) {
    throw new RangeError(`Dock distance d must be finite (got ${d})`);
  }
  if (!Number.isFinite(cfg.D) || cfg.D <= 0) {
    throw new RangeError(`Dock config D must be a finite number > 0 (got ${cfg.D})`);
  }
  if (!Number.isFinite(s) || s <= 0 || s >= 1) {
    throw new RangeError(`Dock config s must be a finite number in (0, 1) (got ${s})`);
  }
  if (!Number.isFinite(cfg.rInMax) || cfg.rInMax < 0) {
    throw new RangeError(`Dock config rInMax must be a finite number >= 0 (got ${cfg.rInMax})`);
  }
  if (!Number.isFinite(cfg.rOutMax) || cfg.rOutMax < 0) {
    throw new RangeError(`Dock config rOutMax must be a finite number >= 0 (got ${cfg.rOutMax})`);
  }

  const t = clamp(d / cfg.D, 0, 1);
  if (t < s) {
    return { rIn: cfg.rInMax * (1 - smoothstep(0, s, t)), rOut: 0 };
  }
  return { rIn: 0, rOut: cfg.rOutMax * smoothstep(s, 1, t) };
}

/**
 * Pixel-snapped contact overlap `ceil(1.8 * dpr) / dpr` so bonded surfaces
 * never expose a subpixel seam on fractional or Retina displays.
 */
export function computeContactOverlap(dpr: number): number {
  if (!Number.isFinite(dpr) || dpr <= 0) {
    throw new RangeError(`Bond dpr must be a finite number > 0 (got ${dpr})`);
  }
  return Math.ceil(1.8 * dpr) / dpr;
}

function validateStateConfig(cfg: BondStateConfig): { gBond: number; gBreak: number } {
  const gBond = cfg.gBond ?? DEFAULT_BOND_GAP;
  if (!Number.isFinite(gBond)) {
    throw new RangeError(`Bond config gBond must be finite (got ${gBond})`);
  }
  if (!Number.isFinite(cfg.gBreak) || cfg.gBreak <= 0 || cfg.gBreak <= gBond) {
    throw new RangeError(`Bond config gBreak must be finite, > 0, and > gBond (got ${cfg.gBreak}, gBond=${gBond})`);
  }
  return { gBond, gBreak: cfg.gBreak };
}

/** Pure single-step transition for the single-axis bond hysteresis state machine. */
export function stepBondState(
  current: BondState,
  gap: number,
  cfg: BondStateConfig,
): BondSnapshot {
  const { gBond, gBreak } = validateStateConfig(cfg);
  if (!Number.isFinite(gap)) {
    throw new RangeError(`Bond gap must be finite (got ${gap})`);
  }
  if (current === "bonded") {
    if (gap >= gBreak) return { state: "detached", progress: 0 };
    return { state: "bonded", progress: clamp(gap / gBreak, 0, 1) };
  }
  if (gap <= gBond) {
    return { state: "bonded", progress: clamp(gap / gBreak, 0, 1) };
  }
  return { state: current, progress: 0 };
}

/** Stateful wrapper for single-axis bond transitions with immediate `cancel()`. */
export function createBondStateMachine(cfg: BondStateConfig): BondStateMachine {
  let activeCfg = validateStateConfig(cfg);
  let state: BondState = "approach";
  let progress = 0;

  return {
    update(gap: number): BondSnapshot {
      const next = stepBondState(state, gap, activeCfg);
      state = next.state;
      progress = next.progress;
      return next;
    },
    setConfig(nextCfg: BondStateConfig): void {
      activeCfg = validateStateConfig(nextCfg);
    },
    cancel(): BondSnapshot {
      state = "detached";
      progress = 0;
      return { state, progress };
    },
    snapshot(): BondSnapshot {
      return { state, progress };
    },
  };
}

/** Edge-to-edge gap between two rectangles along a single axis (negative when overlapping). */
export function computeBondGap(source: BondRect, target: BondRect, axis: BondAxis): number {
  if (axis === "x") {
    const sourceCenter = source.x + source.width / 2;
    const targetCenter = target.x + target.width / 2;
    return targetCenter >= sourceCenter
      ? target.x - (source.x + source.width)
      : source.x - (target.x + target.width);
  }
  const sourceCenter = source.y + source.height / 2;
  const targetCenter = target.y + target.height / 2;
  return targetCenter >= sourceCenter
    ? target.y - (source.y + source.height)
    : source.y - (target.y + target.height);
}

type Point = { u: number; v: number };
type CanonicalRect = { u0: number; u1: number; v0: number; v1: number; w: number; h: number };
type Attach = { u: number; v: number; tu: number; tv: number; onArc: boolean };
type EnvelopePiece =
  | { kind: "line"; id: number; uStart: number; uEnd: number; v: number }
  | { kind: "arc"; id: number; uStart: number; uEnd: number; cx: number; cy: number; r: number; sign: -1 | 1 };
type EnvelopeRun = { u0: number; u1: number; piece: EnvelopePiece };

function fmt(value: number): string {
  const normalized = Math.abs(value) < 1e-7 ? 0 : value;
  return Number(normalized.toFixed(3)).toString();
}

function validateRect(rect: BondRect, label: string): void {
  if (
    !Number.isFinite(rect.x)
    || !Number.isFinite(rect.y)
    || !Number.isFinite(rect.width)
    || !Number.isFinite(rect.height)
    || rect.width <= 0
    || rect.height <= 0
  ) {
    throw new RangeError(`Bond ${label} rect must have finite coordinates and positive size`);
  }
}

function roundedRectSubpath(rect: BondRect, radiusInput: number): string {
  const r = clamp(Number.isFinite(radiusInput) ? radiusInput : 0, 0, Math.min(rect.width, rect.height) / 2);
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.width;
  const y1 = rect.y + rect.height;
  if (r <= 1e-4) {
    return `M ${fmt(x0)} ${fmt(y0)} L ${fmt(x1)} ${fmt(y0)} L ${fmt(x1)} ${fmt(y1)} L ${fmt(x0)} ${fmt(y1)} Z`;
  }
  const rs = fmt(r);
  return [
    `M ${fmt(x0 + r)} ${fmt(y0)}`,
    `L ${fmt(x1 - r)} ${fmt(y0)}`,
    `A ${rs} ${rs} 0 0 1 ${fmt(x1)} ${fmt(y0 + r)}`,
    `L ${fmt(x1)} ${fmt(y1 - r)}`,
    `A ${rs} ${rs} 0 0 1 ${fmt(x1 - r)} ${fmt(y1)}`,
    `L ${fmt(x0 + r)} ${fmt(y1)}`,
    `A ${rs} ${rs} 0 0 1 ${fmt(x0)} ${fmt(y1 - r)}`,
    `L ${fmt(x0)} ${fmt(y0 + r)}`,
    `A ${rs} ${rs} 0 0 1 ${fmt(x0 + r)} ${fmt(y0)}`,
    "Z",
  ].join(" ");
}

function canonicalRoundedRectSubpath(
  rect: CanonicalRect,
  rLeft: number,
  rRight: number,
  fromCanonical: (u: number, v: number) => { x: number; y: number },
): string {
  const pt = (u: number, v: number): string => {
    const p2 = fromCanonical(u, v);
    return `${fmt(p2.x)} ${fmt(p2.y)}`;
  };
  const arc = (r: number, u: number, v: number): string => `A ${fmt(r)} ${fmt(r)} 0 0 1 ${pt(u, v)}`;
  const parts: string[] = [];
  parts.push(`M ${pt(rect.u0 + rLeft, rect.v0)}`);
  parts.push(`L ${pt(rect.u1 - rRight, rect.v0)}`);
  if (rRight > 1e-4) parts.push(arc(rRight, rect.u1, rect.v0 + rRight));
  parts.push(`L ${pt(rect.u1, rect.v1 - rRight)}`);
  if (rRight > 1e-4) parts.push(arc(rRight, rect.u1 - rRight, rect.v1));
  parts.push(`L ${pt(rect.u0 + rLeft, rect.v1)}`);
  if (rLeft > 1e-4) parts.push(arc(rLeft, rect.u0, rect.v1 - rLeft));
  parts.push(`L ${pt(rect.u0, rect.v0 + rLeft)}`);
  if (rLeft > 1e-4) parts.push(arc(rLeft, rect.u0 + rLeft, rect.v0));
  parts.push("Z");
  return parts.join(" ");
}

function makeEnvelopePieces(
  rect: CanonicalRect,
  rLeft: number,
  rRight: number,
  isTop: boolean,
  idOffset: number,
): EnvelopePiece[] {
  const sign: -1 | 1 = isTop ? -1 : 1;
  const pieces: EnvelopePiece[] = [];
  if (rLeft > 1e-4) {
    pieces.push({
      kind: "arc",
      id: idOffset,
      uStart: rect.u0,
      uEnd: rect.u0 + rLeft,
      cx: rect.u0 + rLeft,
      cy: isTop ? rect.v0 + rLeft : rect.v1 - rLeft,
      r: rLeft,
      sign,
    });
  }
  if (rect.u1 - rRight > rect.u0 + rLeft + 1e-6) {
    pieces.push({
      kind: "line",
      id: idOffset + 1,
      uStart: rect.u0 + rLeft,
      uEnd: rect.u1 - rRight,
      v: isTop ? rect.v0 : rect.v1,
    });
  }
  if (rRight > 1e-4) {
    pieces.push({
      kind: "arc",
      id: idOffset + 2,
      uStart: rect.u1 - rRight,
      uEnd: rect.u1,
      cx: rect.u1 - rRight,
      cy: isTop ? rect.v0 + rRight : rect.v1 - rRight,
      r: rRight,
      sign,
    });
  }
  return pieces;
}

function evalEnvelopePiece(piece: EnvelopePiece, u: number): number {
  if (piece.kind === "line") return piece.v;
  const dx = clamp(u - piece.cx, -piece.r, piece.r);
  const dy = Math.sqrt(Math.max(0, piece.r * piece.r - dx * dx));
  return piece.cy + piece.sign * dy;
}

function findEnvelopePieceAt(pieces: EnvelopePiece[], u: number): EnvelopePiece | null {
  for (const piece of pieces) {
    if (u >= piece.uStart - 1e-7 && u <= piece.uEnd + 1e-7) return piece;
  }
  return null;
}

function evalEnvelopeAt(pieces: EnvelopePiece[], u: number): number | null {
  const piece = findEnvelopePieceAt(pieces, u);
  return piece ? evalEnvelopePiece(piece, u) : null;
}

function intersectEnvelopePieces(a: EnvelopePiece, b: EnvelopePiece): number[] {
  const lo = Math.max(a.uStart, b.uStart);
  const hi = Math.min(a.uEnd, b.uEnd);
  if (hi <= lo + 1e-7) return [];

  if (a.kind === "line" && b.kind === "line") return [];

  if (a.kind === "line" || b.kind === "line") {
    const line = a.kind === "line" ? a : (b as Extract<EnvelopePiece, { kind: "line" }>);
    const arc = a.kind === "arc" ? a : (b as Extract<EnvelopePiece, { kind: "arc" }>);
    const dy = line.v - arc.cy;
    const disc = arc.r * arc.r - dy * dy;
    if (arc.sign * dy < -1e-7 || disc < 0) return [];
    const du = Math.sqrt(Math.max(0, disc));
    const hits: number[] = [];
    for (const candidate of [arc.cx - du, arc.cx + du]) {
      if (candidate > lo + 1e-7 && candidate < hi - 1e-7) hits.push(candidate);
    }
    return hits;
  }

  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const d2 = dx * dx + dy * dy;
  const d = Math.sqrt(d2);
  if (d <= 1e-7 || d > a.r + b.r + 1e-7 || d < Math.abs(a.r - b.r) - 1e-7) return [];

  const aDist = (a.r * a.r - b.r * b.r + d2) / (2 * d);
  const h2 = a.r * a.r - aDist * aDist;
  if (h2 < -1e-7) return [];
  const h = Math.sqrt(Math.max(0, h2));
  const mx = a.cx + (aDist * dx) / d;
  const my = a.cy + (aDist * dy) / d;
  const hits: number[] = [];
  for (const s of [1, -1]) {
    const px = mx + (s * h * -dy) / d;
    const py = my + (s * h * dx) / d;
    if (
      px > lo + 1e-7
      && px < hi - 1e-7
      && a.sign * (py - a.cy) >= -1e-5
      && b.sign * (py - b.cy) >= -1e-5
    ) {
      hits.push(px);
    }
  }
  return hits;
}

function buildEnvelopeRuns(
  piecesA: EnvelopePiece[],
  piecesB: EnvelopePiece[],
  bridge: EnvelopePiece | null,
  isTop: boolean,
): EnvelopeRun[] {
  const rawUs: number[] = [];
  for (const p of piecesA) rawUs.push(p.uStart, p.uEnd);
  for (const p of piecesB) rawUs.push(p.uStart, p.uEnd);
  if (bridge) rawUs.push(bridge.uStart, bridge.uEnd);
  for (const pa of piecesA) {
    for (const pb of piecesB) {
      rawUs.push(...intersectEnvelopePieces(pa, pb));
    }
  }
  rawUs.sort((x, y) => x - y);
  const us: number[] = [];
  for (const u of rawUs) {
    if (us.length === 0 || u - us[us.length - 1] > 1e-6) us.push(u);
  }

  const runs: EnvelopeRun[] = [];
  for (let i = 0; i + 1 < us.length; i += 1) {
    const u0 = us[i];
    const u1 = us[i + 1];
    if (u1 - u0 <= 1e-6) continue;
    const uMid = (u0 + u1) / 2;
    const candidates: EnvelopePiece[] = [];
    const pa = findEnvelopePieceAt(piecesA, uMid);
    const pb = findEnvelopePieceAt(piecesB, uMid);
    if (pa) candidates.push(pa);
    if (pb) candidates.push(pb);
    if (bridge && uMid >= bridge.uStart - 1e-7 && uMid <= bridge.uEnd + 1e-7) candidates.push(bridge);
    if (candidates.length === 0) continue;

    let winner = candidates[0];
    let bestV = evalEnvelopePiece(winner, uMid);
    for (let j = 1; j < candidates.length; j += 1) {
      const v = evalEnvelopePiece(candidates[j], uMid);
      if (isTop ? v < bestV - 1e-7 : v > bestV + 1e-7) {
        winner = candidates[j];
        bestV = v;
      }
    }

    const prev = runs[runs.length - 1];
    const sameLine = prev
      && prev.piece.kind === "line"
      && winner.kind === "line"
      && Math.abs(prev.piece.v - winner.v) <= 1e-6;
    if (prev && Math.abs(prev.u1 - u0) <= 1e-5 && (prev.piece.id === winner.id || sameLine)) {
      prev.u1 = u1;
    } else {
      runs.push({ u0, u1, piece: winner });
    }
  }
  return runs;
}

/**
 * Exact union outline of two canonical rounded rectangles when the neck solver degenerates
 * (e.g. zero gap with zero facing radii, or overlapping/nested rects). Never fills area
 * outside `shape(A) ∪ shape(B)`: emits one merged closed subpath when the shapes share a
 * valid vertical contact/overlap span across their primary-axis overlap, or two separate
 * rounded-rect subpaths if they are geometrically disjoint.
 */
function canonicalUnionSubpath(
  A: CanonicalRect,
  rAFar: number,
  rAFace: number,
  B: CanonicalRect,
  rBFace: number,
  rBFar: number,
  fromCanonical: (u: number, v: number) => { x: number; y: number },
): string {
  const twoSeparate = () => [
    canonicalRoundedRectSubpath(A, rAFar, rAFace, fromCanonical),
    canonicalRoundedRectSubpath(B, rBFace, rBFar, fromCanonical),
  ].join(" ");

  const topA = makeEnvelopePieces(A, rAFar, rAFace, true, 0);
  const botA = makeEnvelopePieces(A, rAFar, rAFace, false, 10);
  const topB = makeEnvelopePieces(B, rBFace, rBFar, true, 20);
  const botB = makeEnvelopePieces(B, rBFace, rBFar, false, 30);

  let topBridge: EnvelopePiece | null = null;
  let botBridge: EnvelopePiece | null = null;

  const uOverlap0 = Math.max(A.u0, B.u0);
  const uOverlap1 = Math.min(A.u1, B.u1);

  if (uOverlap0 > uOverlap1) {
    // Allow bridging only the sub-millipixel tolerance (<= 1e-3) where du <= 1e-3 triggers fallback.
    if (uOverlap0 - uOverlap1 > 1e-3) return twoSeparate();
    const aFirst = A.u1 <= B.u0;
    const uLeft = aFirst ? A.u1 : B.u1;
    const uRight = aFirst ? B.u0 : A.u0;
    const tL = evalEnvelopeAt(aFirst ? topA : topB, uLeft);
    const bL = evalEnvelopeAt(aFirst ? botA : botB, uLeft);
    const tR = evalEnvelopeAt(aFirst ? topB : topA, uRight);
    const bR = evalEnvelopeAt(aFirst ? botB : botA, uRight);
    if (tL === null || bL === null || tR === null || bR === null) return twoSeparate();
    const vTop = Math.max(tL, tR);
    const vBot = Math.min(bL, bR);
    if (vBot - vTop <= 1e-3) return twoSeparate();
    topBridge = { kind: "line", id: 40, uStart: uLeft, uEnd: uRight, v: vTop };
    botBridge = { kind: "line", id: 41, uStart: uLeft, uEnd: uRight, v: vBot };
  } else {
    // Because vTop(u) and -vBot(u) are convex on [uOverlap0, uOverlap1], the intervals I_A(u) and
    // I_B(u) intersect across the entire overlap iff they intersect at both endpoints and share a
    // positive contact span at the midpoint.
    const checkU = (u: number): number => {
      const tA = evalEnvelopeAt(topA, u);
      const bA = evalEnvelopeAt(botA, u);
      const tB = evalEnvelopeAt(topB, u);
      const bB = evalEnvelopeAt(botB, u);
      if (tA === null || bA === null || tB === null || bB === null) return -1;
      return Math.min(bA, bB) - Math.max(tA, tB);
    };
    const spanStart = checkU(uOverlap0);
    const spanEnd = checkU(uOverlap1);
    const spanMid = checkU((uOverlap0 + uOverlap1) / 2);
    if (spanStart < -1e-3 || spanEnd < -1e-3 || spanMid <= 1e-3) {
      return twoSeparate();
    }
  }

  const topRuns = buildEnvelopeRuns(topA, topB, topBridge, true);
  const botRuns = buildEnvelopeRuns(botA, botB, botBridge, false);
  if (topRuns.length === 0 || botRuns.length === 0) return twoSeparate();

  const pt = (u: number, v: number): string => {
    const p2 = fromCanonical(u, v);
    return `${fmt(p2.x)} ${fmt(p2.y)}`;
  };
  const arc = (r: number, u: number, v: number): string => `A ${fmt(r)} ${fmt(r)} 0 0 1 ${pt(u, v)}`;

  const startU = topRuns[0].u0;
  const startV = evalEnvelopePiece(topRuns[0].piece, startU);
  let curU = startU;
  let curV = startV;
  const parts: string[] = [`M ${pt(curU, curV)}`];

  const emitLineTo = (u: number, v: number) => {
    if (Math.hypot(u - curU, v - curV) > 1e-4) {
      parts.push(`L ${pt(u, v)}`);
      curU = u;
      curV = v;
    }
  };

  for (const run of topRuns) {
    const p0v = evalEnvelopePiece(run.piece, run.u0);
    const p1v = evalEnvelopePiece(run.piece, run.u1);
    emitLineTo(run.u0, p0v);
    if (run.piece.kind === "line") {
      emitLineTo(run.u1, p1v);
    } else if (Math.hypot(run.u1 - curU, p1v - curV) > 1e-4) {
      parts.push(arc(run.piece.r, run.u1, p1v));
      curU = run.u1;
      curV = p1v;
    }
  }

  for (let i = botRuns.length - 1; i >= 0; i -= 1) {
    const run = botRuns[i];
    const p0v = evalEnvelopePiece(run.piece, run.u1);
    const p1v = evalEnvelopePiece(run.piece, run.u0);
    emitLineTo(run.u1, p0v);
    if (run.piece.kind === "line") {
      emitLineTo(run.u0, p1v);
    } else if (Math.hypot(run.u0 - curU, p1v - curV) > 1e-4) {
      parts.push(arc(run.piece.r, run.u0, p1v));
      curU = run.u0;
      curV = p1v;
    }
  }

  emitLineTo(startU, startV);
  parts.push("Z");
  return parts.join(" ");
}

function makeTransform(axis: BondAxis, dir: 1 | -1) {
  const toCanonical = (x: number, y: number): Point => {
    if (axis === "x") return dir === 1 ? { u: x, v: y } : { u: -x, v: -y };
    return dir === 1 ? { u: y, v: -x } : { u: -y, v: x };
  };
  const fromCanonical = (u: number, v: number): { x: number; y: number } => {
    if (axis === "x") return dir === 1 ? { x: u, y: v } : { x: -u, y: -v };
    return dir === 1 ? { x: -v, y: u } : { x: v, y: -u };
  };
  const rectToCanonical = (rect: BondRect): CanonicalRect => {
    const a = toCanonical(rect.x, rect.y);
    const b = toCanonical(rect.x + rect.width, rect.y + rect.height);
    const u0 = Math.min(a.u, b.u);
    const u1 = Math.max(a.u, b.u);
    const v0 = Math.min(a.v, b.v);
    const v1 = Math.max(a.v, b.v);
    return { u0, u1, v0, v1, w: u1 - u0, h: v1 - v0 };
  };
  return { fromCanonical, rectToCanonical };
}

function topAttachSource(rect: CanonicalRect, rFace: number, v: number): Attach {
  if (rFace > 1e-4 && v < rect.v0 + rFace - 1e-6) {
    const cosT = clamp(1 - (v - rect.v0) / rFace, 1e-4, 1 - 1e-6);
    const sinT = Math.sqrt(Math.max(1e-9, 1 - cosT * cosT));
    return { u: rect.u1 - rFace + rFace * sinT, v, tu: cosT, tv: sinT, onArc: true };
  }
  return { u: rect.u1, v, tu: 0, tv: 1, onArc: false };
}

function topAttachTarget(rect: CanonicalRect, rFace: number, v: number): Attach {
  if (rFace > 1e-4 && v < rect.v0 + rFace - 1e-6) {
    const cosT = clamp(1 - (v - rect.v0) / rFace, 1e-4, 1 - 1e-6);
    const sinT = Math.sqrt(Math.max(1e-9, 1 - cosT * cosT));
    return { u: rect.u0 + rFace - rFace * sinT, v, tu: cosT, tv: -sinT, onArc: true };
  }
  return { u: rect.u0, v, tu: 0, tv: -1, onArc: false };
}

function bottomAttachTarget(rect: CanonicalRect, rFace: number, v: number): Attach {
  if (rFace > 1e-4 && v > rect.v1 - rFace + 1e-6) {
    const cosT = clamp(1 - (rect.v1 - v) / rFace, 1e-4, 1 - 1e-6);
    const sinT = Math.sqrt(Math.max(1e-9, 1 - cosT * cosT));
    return { u: rect.u0 + rFace - rFace * sinT, v, tu: -cosT, tv: -sinT, onArc: true };
  }
  return { u: rect.u0, v, tu: 0, tv: -1, onArc: false };
}

function bottomAttachSource(rect: CanonicalRect, rFace: number, v: number): Attach {
  if (rFace > 1e-4 && v > rect.v1 - rFace + 1e-6) {
    const cosT = clamp(1 - (rect.v1 - v) / rFace, 1e-4, 1 - 1e-6);
    const sinT = Math.sqrt(Math.max(1e-9, 1 - cosT * cosT));
    return { u: rect.u1 - rFace + rFace * sinT, v, tu: -cosT, tv: sinT, onArc: true };
  }
  return { u: rect.u1, v, tu: 0, tv: 1, onArc: false };
}

function solveHalfNeckTop(
  source: CanonicalRect,
  rAFace: number,
  target: CanonicalRect,
  rBFace: number,
  vMin: number,
  cv: number,
  wHalf: number,
  p: number,
  rIn: number,
  overlap: number,
) {
  const vWaist = cv - wHalf;
  const maxReach = 3.5 * wHalf;
  const minBelowWaist = 0.12 * wHalf;
  const lambda = 0.24 + 0.52 * p;

  const chooseInitialV = (rect: CanonicalRect, rFace: number): number => {
    const loEdge = rect.v0 + Math.max(1e-3, rFace * 0.015);
    const hiBound = Math.max(loEdge, vWaist - minBelowWaist);
    const hullFloor = Math.max(loEdge, cv - maxReach);
    const lo = Math.min(hullFloor, hiBound);
    // Tall source/target extending past the join span flares smoothly on its straight wall.
    if (rect.v0 + rFace < vMin - 0.5) {
      const availableFlare = Math.max(0, vMin - (rect.v0 + rFace));
      const wallFlare = Math.min(availableFlare, rIn * (1 - 0.5 * p) + overlap * (1 - p));
      const flared = vMin - wallFlare;
      const stretched = vMin + 0.65 * Math.max(0, vWaist - vMin);
      return clamp(flared + (stretched - flared) * p, lo, hiBound);
    }
    const raw = rect.v0 + lambda * Math.max(0, vWaist - rect.v0);
    return clamp(raw, lo, hiBound);
  };

  let a = topAttachSource(source, rAFace, chooseInitialV(source, rAFace));
  let b = topAttachTarget(target, rBFace, chooseInitialV(target, rBFace));

  // Pull attachments slightly toward the outer top edge if rects overlap deeply so uA < uB.
  if (a.u >= b.u - 1e-3) {
    if (a.onArc) a = topAttachSource(source, rAFace, source.v0 + Math.max(1e-3, rAFace * 0.02));
    if (b.onArc) b = topAttachTarget(target, rBFace, target.v0 + Math.max(1e-3, rBFace * 0.02));
  }

  let du = b.u - a.u;
  if (du <= 1e-3) return null;

  // Keep tangent handles from overshooting the midpoint by sliding attachment down the arc.
  const refineSide = (
    initial: Attach,
    rect: CanonicalRect,
    rFace: number,
    isSource: boolean,
    otherU: number,
  ): Attach => {
    if (!initial.onArc) return initial;
    const evalAttach = (candidate: number) =>
      isSource ? topAttachSource(rect, rFace, candidate) : topAttachTarget(rect, rFace, candidate);
    const k = (4 / 3) * Math.max(0, vWaist - initial.v) / Math.max(1e-4, Math.abs(initial.tv));
    const span = Math.max(1e-3, isSource ? otherU - initial.u : initial.u - otherU);
    if (k * initial.tu <= 0.48 * span) return initial;
    let lo = initial.v;
    let hi = Math.max(initial.v, Math.min(rect.v0 + rFace, vWaist - 0.02 * wHalf));
    for (let step = 0; step < 10; step += 1) {
      const mid = (lo + hi) / 2;
      const cand = evalAttach(mid);
      const candK = (4 / 3) * Math.max(0, vWaist - mid) / Math.max(1e-4, Math.abs(cand.tv));
      const candSpan = Math.max(1e-3, isSource ? otherU - cand.u : cand.u - otherU);
      if (candK * cand.tu > 0.48 * candSpan) lo = mid;
      else hi = mid;
    }
    return evalAttach(hi);
  };

  a = refineSide(a, source, rAFace, true, b.u);
  b = refineSide(b, target, rBFace, false, a.u);

  du = b.u - a.u;
  if (du <= 1e-3) return null;

  // Control handles lie strictly on the exact boundary tangent ray (arc or vertical wall),
  // guaranteeing G1 tangent continuity at both endpoints while hitting v(0.5) = vWaist.
  const kA = (4 / 3) * Math.max(0, vWaist - a.v) / Math.max(1e-4, Math.abs(a.tv));
  const kB = (4 / 3) * Math.max(0, vWaist - b.v) / Math.max(1e-4, Math.abs(b.tv));

  return {
    a,
    b,
    c1: { u: a.u + kA * a.tu, v: a.v + kA * a.tv },
    c2: { u: b.u - kB * b.tu, v: b.v - kB * b.tv },
  };
}

function solveHalfNeckBottom(
  source: CanonicalRect,
  rAFace: number,
  target: CanonicalRect,
  rBFace: number,
  vMax: number,
  cv: number,
  wHalf: number,
  p: number,
  rIn: number,
  overlap: number,
) {
  const vWaist = cv + wHalf;
  const maxReach = 3.5 * wHalf;
  const minAboveWaist = 0.12 * wHalf;
  const lambda = 0.24 + 0.52 * p;

  const chooseInitialV = (rect: CanonicalRect, rFace: number): number => {
    const hiEdge = rect.v1 - Math.max(1e-3, rFace * 0.015);
    const loBound = Math.min(hiEdge, vWaist + minAboveWaist);
    const hullCeil = Math.min(hiEdge, cv + maxReach);
    const hi = Math.max(hullCeil, loBound);
    if (rect.v1 - rFace > vMax + 0.5) {
      const availableFlare = Math.max(0, (rect.v1 - rFace) - vMax);
      const wallFlare = Math.min(availableFlare, rIn * (1 - 0.5 * p) + overlap * (1 - p));
      const flared = vMax + wallFlare;
      const stretched = vMax - 0.65 * Math.max(0, vMax - vWaist);
      return clamp(flared + (stretched - flared) * p, loBound, hi);
    }
    const raw = rect.v1 - lambda * Math.max(0, rect.v1 - vWaist);
    return clamp(raw, loBound, hi);
  };

  let b = bottomAttachTarget(target, rBFace, chooseInitialV(target, rBFace));
  let a = bottomAttachSource(source, rAFace, chooseInitialV(source, rAFace));

  if (a.u >= b.u - 1e-3) {
    if (a.onArc) a = bottomAttachSource(source, rAFace, source.v1 - Math.max(1e-3, rAFace * 0.02));
    if (b.onArc) b = bottomAttachTarget(target, rBFace, target.v1 - Math.max(1e-3, rBFace * 0.02));
  }

  let du = b.u - a.u;
  if (du <= 1e-3) return null;

  const refineSide = (
    initial: Attach,
    rect: CanonicalRect,
    rFace: number,
    isSource: boolean,
    otherU: number,
  ): Attach => {
    if (!initial.onArc) return initial;
    const evalAttach = (candidate: number) =>
      isSource ? bottomAttachSource(rect, rFace, candidate) : bottomAttachTarget(rect, rFace, candidate);
    const k = (4 / 3) * Math.max(0, initial.v - vWaist) / Math.max(1e-4, Math.abs(initial.tv));
    const span = Math.max(1e-3, isSource ? otherU - initial.u : initial.u - otherU);
    if (k * Math.abs(initial.tu) <= 0.48 * span) return initial;
    let hi = initial.v;
    let lo = Math.min(initial.v, Math.max(rect.v1 - rFace, vWaist + 0.02 * wHalf));
    for (let step = 0; step < 10; step += 1) {
      const mid = (lo + hi) / 2;
      const cand = evalAttach(mid);
      const candK = (4 / 3) * Math.max(0, mid - vWaist) / Math.max(1e-4, Math.abs(cand.tv));
      const candSpan = Math.max(1e-3, isSource ? otherU - cand.u : cand.u - otherU);
      if (candK * Math.abs(cand.tu) > 0.48 * candSpan) hi = mid;
      else lo = mid;
    }
    return evalAttach(lo);
  };

  b = refineSide(b, target, rBFace, false, a.u);
  a = refineSide(a, source, rAFace, true, b.u);

  du = b.u - a.u;
  if (du <= 1e-3) return null;

  // Clockwise along bottom neck: starts at b (target bottom-left) going left-up,
  // ends at a (source bottom-right) going left-down, strictly along boundary tangents.
  const kB = (4 / 3) * Math.max(0, b.v - vWaist) / Math.max(1e-4, Math.abs(b.tv));
  const kA = (4 / 3) * Math.max(0, a.v - vWaist) / Math.max(1e-4, Math.abs(a.tv));

  return {
    b,
    a,
    c1: { u: b.u + kB * b.tu, v: b.v + kB * b.tv },
    c2: { u: a.u - kA * a.tu, v: a.v - kA * a.tv },
  };
}

/**
 * Compute an SVG path string for two rects along a single axis:
 * - When `state === "bonded"`: ONE closed merged outline (source + G1 tangent-continuous
 *   cubic-Bézier neck + target) whose neck width strictly narrows with `progress` and
 *   whose facing corners transition smoothly through `rIn -> 0 -> rOut`.
 * - When `"approach"` or `"detached"`: two separate closed rounded-rect subpaths.
 */
export function computeBondPath(input: BondPathInput): string {
  validateRect(input.source, "source");
  validateRect(input.target, "target");
  if (!Number.isFinite(input.progress)) {
    throw new RangeError(`Bond progress must be finite (got ${input.progress})`);
  }
  const overlap = computeContactOverlap(input.dpr);

  const dir: 1 | -1 = input.axis === "x"
    ? (input.target.x + input.target.width / 2 >= input.source.x + input.source.width / 2 ? 1 : -1)
    : (input.target.y + input.target.height / 2 >= input.source.y + input.source.height / 2 ? 1 : -1);

  const { fromCanonical, rectToCanonical } = makeTransform(input.axis, dir);
  const A = rectToCanonical(input.source);
  const B = rectToCanonical(input.target);
  const rAFar = clamp(Number.isFinite(input.radii.source) ? input.radii.source : 0, 0, Math.min(A.w, A.h) / 2);
  const rBFar = clamp(Number.isFinite(input.radii.target) ? input.radii.target : 0, 0, Math.min(B.w, B.h) / 2);

  const dock = input.radii.dock;
  const rIn = dock && Number.isFinite(dock.rIn) ? Math.max(0, dock.rIn) : 0;
  const rOut = dock && Number.isFinite(dock.rOut) ? Math.max(0, dock.rOut) : 0;

  if (input.state !== "bonded") {
    if (!dock) {
      return `${roundedRectSubpath(input.source, rAFar)} ${roundedRectSubpath(input.target, rBFar)}`;
    }
    const rAFaceDetached = rAFar > 1e-4 ? clamp(rOut, 0, Math.min(A.w, A.h) / 2) : 0;
    const rBFaceDetached = rBFar > 1e-4 ? clamp(rOut, 0, Math.min(B.w, B.h) / 2) : 0;
    return [
      canonicalRoundedRectSubpath(A, rAFar, rAFaceDetached, fromCanonical),
      canonicalRoundedRectSubpath(B, rBFaceDetached, rBFar, fromCanonical),
    ].join(" ");
  }

  // Because rIn * rOut === 0, `rIn + rOut` smoothly shrinks from rInMax -> 0 at t = s
  // and grows from 0 -> rOutMax past t = s, keeping facing corners tangent-continuous.
  const activeFacingRadius = rIn + rOut;
  const rAFace = dock
    ? (rAFar > 1e-4 ? clamp(activeFacingRadius, 0, Math.min(A.w, A.h) / 2) : 0)
    : rAFar;
  const rBFace = dock
    ? (rBFar > 1e-4 ? clamp(activeFacingRadius, 0, Math.min(B.w, B.h) / 2) : 0)
    : rBFar;

  const vMin = Math.max(A.v0, B.v0);
  const vMax = Math.min(A.v1, B.v1);
  const hasOverlapBand = vMax - vMin > 1e-3;
  const cv = hasOverlapBand ? (vMin + vMax) / 2 : ((A.v0 + A.v1) / 2 + (B.v0 + B.v1) / 2) / 2;
  const H = hasOverlapBand ? vMax - vMin : Math.min(A.h, B.h);

  const p = clamp(input.progress, 0, 1);
  const wMin = Math.min(0.08 * H, Math.max(1.0, 0.04 * H));
  const wMax = 0.44 * H;
  const rInBonus = 0.04 * H * clamp(rIn / Math.max(1e-3, H / 2), 0, 1);
  const wHalf = wMin + (wMax - wMin) * Math.pow(1 - p, 1.35) + rInBonus * (1 - p);

  const top = solveHalfNeckTop(A, rAFace, B, rBFace, vMin, cv, wHalf, p, rIn, overlap);
  const bottom = solveHalfNeckBottom(A, rAFace, B, rBFace, vMax, cv, wHalf, p, rIn, overlap);

  // When the neck degenerates (zero gap with zero facing radii, or overlapping/nested rects),
  // emit the exact union silhouette of source and target instead of their bounding box.
  if (!top || !bottom) {
    return canonicalUnionSubpath(A, rAFar, rAFace, B, rBFace, rBFar, fromCanonical);
  }

  const pt = (u: number, v: number): string => {
    const p2 = fromCanonical(u, v);
    return `${fmt(p2.x)} ${fmt(p2.y)}`;
  };
  const arc = (r: number, u: number, v: number): string => `A ${fmt(r)} ${fmt(r)} 0 0 1 ${pt(u, v)}`;

  const parts: string[] = [];

  // 1. Start at source top-left far corner exit and walk clockwise along source top edge.
  parts.push(`M ${pt(A.u0 + rAFar, A.v0)}`);
  parts.push(`L ${pt(A.u1 - rAFace, A.v0)}`);

  // 2. Source top-right facing corner/wall to top neck start.
  if (top.a.onArc) {
    parts.push(arc(rAFace, top.a.u, top.a.v));
  } else {
    if (rAFace > 1e-4) parts.push(arc(rAFace, A.u1, A.v0 + rAFace));
    if (Math.abs(top.a.v - (A.v0 + rAFace)) > 1e-4) parts.push(`L ${pt(top.a.u, top.a.v)}`);
  }

  // 3. Top neck cubic Bézier (source -> target).
  parts.push(`C ${pt(top.c1.u, top.c1.v)} ${pt(top.c2.u, top.c2.v)} ${pt(top.b.u, top.b.v)}`);

  // 4. Target top-left facing wall/corner to target top edge.
  if (top.b.onArc) {
    parts.push(arc(rBFace, B.u0 + rBFace, B.v0));
  } else {
    if (Math.abs(top.b.v - (B.v0 + rBFace)) > 1e-4) parts.push(`L ${pt(B.u0, B.v0 + rBFace)}`);
    if (rBFace > 1e-4) parts.push(arc(rBFace, B.u0 + rBFace, B.v0));
  }

  // 5. Target far perimeter (top -> right -> bottom).
  parts.push(`L ${pt(B.u1 - rBFar, B.v0)}`);
  if (rBFar > 1e-4) parts.push(arc(rBFar, B.u1, B.v0 + rBFar));
  parts.push(`L ${pt(B.u1, B.v1 - rBFar)}`);
  if (rBFar > 1e-4) parts.push(arc(rBFar, B.u1 - rBFar, B.v1));
  parts.push(`L ${pt(B.u0 + rBFace, B.v1)}`);

  // 6. Target bottom-left facing corner/wall to bottom neck start.
  if (bottom.b.onArc) {
    parts.push(arc(rBFace, bottom.b.u, bottom.b.v));
  } else {
    if (rBFace > 1e-4) parts.push(arc(rBFace, B.u0, B.v1 - rBFace));
    if (Math.abs(bottom.b.v - (B.v1 - rBFace)) > 1e-4) parts.push(`L ${pt(bottom.b.u, bottom.b.v)}`);
  }

  // 7. Bottom neck cubic Bézier (target -> source).
  parts.push(`C ${pt(bottom.c1.u, bottom.c1.v)} ${pt(bottom.c2.u, bottom.c2.v)} ${pt(bottom.a.u, bottom.a.v)}`);

  // 8. Source bottom-right facing wall/corner back to source bottom edge.
  if (bottom.a.onArc) {
    parts.push(arc(rAFace, A.u1 - rAFace, A.v1));
  } else {
    if (Math.abs(bottom.a.v - (A.v1 - rAFace)) > 1e-4) parts.push(`L ${pt(A.u1, A.v1 - rAFace)}`);
    if (rAFace > 1e-4) parts.push(arc(rAFace, A.u1 - rAFace, A.v1));
  }

  // 9. Source far perimeter (bottom -> left -> top-left) and close.
  parts.push(`L ${pt(A.u0 + rAFar, A.v1)}`);
  if (rAFar > 1e-4) parts.push(arc(rAFar, A.u0, A.v1 - rAFar));
  parts.push(`L ${pt(A.u0, A.v0 + rAFar)}`);
  if (rAFar > 1e-4) parts.push(arc(rAFar, A.u0 + rAFar, A.v0));
  parts.push("Z");

  return parts.join(" ");
}
