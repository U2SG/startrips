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
  validateStateConfig(cfg);
  let state: BondState = "approach";
  let progress = 0;

  return {
    update(gap: number): BondSnapshot {
      const next = stepBondState(state, gap, cfg);
      state = next.state;
      progress = next.progress;
      return next;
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

function topAttachSource(rect: CanonicalRect, r: number, v: number): Attach {
  if (r > 1e-4 && v < rect.v0 + r) {
    const cosT = clamp(1 - (v - rect.v0) / r, 1e-4, 1 - 1e-6);
    const sinT = Math.sqrt(Math.max(1e-9, 1 - cosT * cosT));
    return { u: rect.u1 - r + r * sinT, v, tu: cosT, tv: sinT, onArc: true };
  }
  return { u: rect.u1, v, tu: 0, tv: 1, onArc: false };
}

function topAttachTarget(rect: CanonicalRect, r: number, v: number): Attach {
  if (r > 1e-4 && v < rect.v0 + r) {
    const cosT = clamp(1 - (v - rect.v0) / r, 1e-4, 1 - 1e-6);
    const sinT = Math.sqrt(Math.max(1e-9, 1 - cosT * cosT));
    return { u: rect.u0 + r - r * sinT, v, tu: cosT, tv: -sinT, onArc: true };
  }
  return { u: rect.u0, v, tu: 0, tv: -1, onArc: false };
}

function bottomAttachTarget(rect: CanonicalRect, r: number, v: number): Attach {
  if (r > 1e-4 && v > rect.v1 - r) {
    const cosT = clamp(1 - (rect.v1 - v) / r, 1e-4, 1 - 1e-6);
    const sinT = Math.sqrt(Math.max(1e-9, 1 - cosT * cosT));
    return { u: rect.u0 + r - r * sinT, v, tu: -cosT, tv: -sinT, onArc: true };
  }
  return { u: rect.u0, v, tu: 0, tv: -1, onArc: false };
}

function bottomAttachSource(rect: CanonicalRect, r: number, v: number): Attach {
  if (r > 1e-4 && v > rect.v1 - r) {
    const cosT = clamp(1 - (rect.v1 - v) / r, 1e-4, 1 - 1e-6);
    const sinT = Math.sqrt(Math.max(1e-9, 1 - cosT * cosT));
    return { u: rect.u1 - r + r * sinT, v, tu: -cosT, tv: sinT, onArc: true };
  }
  return { u: rect.u1, v, tu: 0, tv: 1, onArc: false };
}

function solveHalfNeckTop(
  source: CanonicalRect,
  rA: number,
  target: CanonicalRect,
  rB: number,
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

  const chooseInitialV = (rect: CanonicalRect, r: number): number => {
    const loEdge = rect.v0 + Math.max(1e-3, r * 0.015);
    const hiBound = Math.max(loEdge, vWaist - minBelowWaist);
    const hullFloor = Math.max(loEdge, cv - maxReach);
    const lo = Math.min(hullFloor, hiBound);
    // Tall source/target extending past the join span flares out smoothly on the wall.
    if (rect.v0 + r < vMin - 0.5) {
      const availableFlare = Math.max(0, vMin - (rect.v0 + r));
      const wallFlare = Math.min(availableFlare, rIn * (1 - 0.5 * p) + overlap * (1 - p));
      const flared = vMin - wallFlare;
      const stretched = vMin + 0.65 * Math.max(0, vWaist - vMin);
      const raw = flared + (stretched - flared) * p;
      return clamp(raw, lo, hiBound);
    }
    const lambda = 0.24 + 0.52 * p;
    const raw = rect.v0 + lambda * Math.max(0, vWaist - rect.v0);
    return clamp(raw, lo, hiBound);
  };

  let vA = chooseInitialV(source, rA);
  let vB = chooseInitialV(target, rB);
  let a = topAttachSource(source, rA, vA);
  let b = topAttachTarget(target, rB, vB);

  // Pull attachments slightly toward the outer top edge if rects overlap deeply so uA < uB.
  if (a.u >= b.u - 1e-3) {
    vA = Math.min(vA, source.v0 + Math.max(1e-3, rA * 0.02));
    vB = Math.min(vB, target.v0 + Math.max(1e-3, rB * 0.02));
    a = topAttachSource(source, rA, vA);
    b = topAttachTarget(target, rB, vB);
  }

  let du = b.u - a.u;
  if (du <= 1e-3) return null;

  // Keep tangent handles from overshooting the midpoint by sliding attachment down the arc.
  const refineSide = (
    initialV: number,
    rect: CanonicalRect,
    r: number,
    isSource: boolean,
    otherU: number,
  ): { v: number; attach: Attach } => {
    const evalAttach = (candidate: number) =>
      isSource ? topAttachSource(rect, r, candidate) : topAttachTarget(rect, r, candidate);
    let attach = evalAttach(initialV);
    const k = (4 / 3) * Math.max(0, vWaist - initialV) / Math.max(1e-4, Math.abs(attach.tv));
    const span = Math.max(1e-3, isSource ? otherU - attach.u : attach.u - otherU);
    if (!attach.onArc || k * attach.tu <= 0.48 * span) {
      return { v: initialV, attach };
    }
    let lo = initialV;
    let hi = Math.max(initialV, vWaist - 0.02 * wHalf);
    for (let step = 0; step < 10; step += 1) {
      const mid = (lo + hi) / 2;
      const cand = evalAttach(mid);
      const candK = (4 / 3) * Math.max(0, vWaist - mid) / Math.max(1e-4, Math.abs(cand.tv));
      const candSpan = Math.max(1e-3, isSource ? otherU - cand.u : cand.u - otherU);
      if (candK * cand.tu > 0.48 * candSpan) lo = mid;
      else hi = mid;
    }
    return { v: hi, attach: evalAttach(hi) };
  };

  const refinedA = refineSide(vA, source, rA, true, b.u);
  vA = refinedA.v;
  a = refinedA.attach;
  const refinedB = refineSide(vB, target, rB, false, a.u);
  vB = refinedB.v;
  b = refinedB.attach;

  du = b.u - a.u;
  if (du <= 1e-3) return null;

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
  rA: number,
  target: CanonicalRect,
  rB: number,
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

  const chooseInitialV = (rect: CanonicalRect, r: number): number => {
    const hiEdge = rect.v1 - Math.max(1e-3, r * 0.015);
    const loBound = Math.min(hiEdge, vWaist + minAboveWaist);
    const hullCeil = Math.min(hiEdge, cv + maxReach);
    const hi = Math.max(hullCeil, loBound);
    if (rect.v1 - r > vMax + 0.5) {
      const availableFlare = Math.max(0, (rect.v1 - r) - vMax);
      const wallFlare = Math.min(availableFlare, rIn * (1 - 0.5 * p) + overlap * (1 - p));
      const flared = vMax + wallFlare;
      const stretched = vMax - 0.65 * Math.max(0, vMax - vWaist);
      const raw = flared + (stretched - flared) * p;
      return clamp(raw, loBound, hi);
    }
    const lambda = 0.24 + 0.52 * p;
    const raw = rect.v1 - lambda * Math.max(0, rect.v1 - vWaist);
    return clamp(raw, loBound, hi);
  };

  let vB = chooseInitialV(target, rB);
  let vA = chooseInitialV(source, rA);
  let b = bottomAttachTarget(target, rB, vB);
  let a = bottomAttachSource(source, rA, vA);

  if (a.u >= b.u - 1e-3) {
    vA = Math.max(vA, source.v1 - Math.max(1e-3, rA * 0.02));
    vB = Math.max(vB, target.v1 - Math.max(1e-3, rB * 0.02));
    b = bottomAttachTarget(target, rB, vB);
    a = bottomAttachSource(source, rA, vA);
  }

  let du = b.u - a.u;
  if (du <= 1e-3) return null;

  const refineSide = (
    initialV: number,
    rect: CanonicalRect,
    r: number,
    isSource: boolean,
    otherU: number,
  ): { v: number; attach: Attach } => {
    const evalAttach = (candidate: number) =>
      isSource ? bottomAttachSource(rect, r, candidate) : bottomAttachTarget(rect, r, candidate);
    let attach = evalAttach(initialV);
    const k = (4 / 3) * Math.max(0, initialV - vWaist) / Math.max(1e-4, Math.abs(attach.tv));
    const span = Math.max(1e-3, isSource ? otherU - attach.u : attach.u - otherU);
    if (!attach.onArc || k * Math.abs(attach.tu) <= 0.48 * span) {
      return { v: initialV, attach };
    }
    let hi = initialV;
    let lo = Math.min(initialV, vWaist + 0.02 * wHalf);
    for (let step = 0; step < 10; step += 1) {
      const mid = (lo + hi) / 2;
      const cand = evalAttach(mid);
      const candK = (4 / 3) * Math.max(0, mid - vWaist) / Math.max(1e-4, Math.abs(cand.tv));
      const candSpan = Math.max(1e-3, isSource ? otherU - cand.u : cand.u - otherU);
      if (candK * Math.abs(cand.tu) > 0.48 * candSpan) hi = mid;
      else lo = mid;
    }
    return { v: lo, attach: evalAttach(lo) };
  };

  const refinedB = refineSide(vB, target, rB, false, a.u);
  vB = refinedB.v;
  b = refinedB.attach;
  const refinedA = refineSide(vA, source, rA, true, b.u);
  vA = refinedA.v;
  a = refinedA.attach;

  du = b.u - a.u;
  if (du <= 1e-3) return null;

  // Clockwise along bottom neck: starts at b (target bottom-left) going left-up,
  // ends at a (source bottom-right) going left-down.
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
 * - When `state === "bonded"`: ONE closed merged outline (source + tangent-continuous
 *   cubic-Bézier neck + target) whose neck width strictly narrows with `progress`.
 * - When `"approach"` or `"detached"`: two separate closed rounded-rect subpaths.
 */
export function computeBondPath(input: BondPathInput): string {
  validateRect(input.source, "source");
  validateRect(input.target, "target");
  if (!Number.isFinite(input.progress)) {
    throw new RangeError(`Bond progress must be finite (got ${input.progress})`);
  }
  const overlap = computeContactOverlap(input.dpr);

  if (input.state !== "bonded") {
    return `${roundedRectSubpath(input.source, input.radii.source)} ${roundedRectSubpath(input.target, input.radii.target)}`;
  }

  const dir: 1 | -1 = input.axis === "x"
    ? (input.target.x + input.target.width / 2 >= input.source.x + input.source.width / 2 ? 1 : -1)
    : (input.target.y + input.target.height / 2 >= input.source.y + input.source.height / 2 ? 1 : -1);

  const { fromCanonical, rectToCanonical } = makeTransform(input.axis, dir);
  const A = rectToCanonical(input.source);
  const B = rectToCanonical(input.target);
  const rA = clamp(Number.isFinite(input.radii.source) ? input.radii.source : 0, 0, Math.min(A.w, A.h) / 2);
  const rB = clamp(Number.isFinite(input.radii.target) ? input.radii.target : 0, 0, Math.min(B.w, B.h) / 2);

  const vMin = Math.max(A.v0, B.v0);
  const vMax = Math.min(A.v1, B.v1);
  const hasOverlapBand = vMax - vMin > 1e-3;
  const cv = hasOverlapBand ? (vMin + vMax) / 2 : ((A.v0 + A.v1) / 2 + (B.v0 + B.v1) / 2) / 2;
  const H = hasOverlapBand ? vMax - vMin : Math.min(A.h, B.h);

  const p = clamp(input.progress, 0, 1);
  const rIn = Math.max(0, Number.isFinite(input.radii.dock?.rIn) ? input.radii.dock!.rIn : 0);
  const wMin = Math.min(0.08 * H, Math.max(1.0, 0.04 * H));
  const wMax = 0.44 * H;
  const rInBonus = 0.04 * H * clamp(rIn / Math.max(1e-3, H / 2), 0, 1);
  const wHalf = wMin + (wMax - wMin) * Math.pow(1 - p, 1.35) + rInBonus * (1 - p);

  const top = solveHalfNeckTop(A, rA, B, rB, vMin, cv, wHalf, p, rIn, overlap);
  const bottom = solveHalfNeckBottom(A, rA, B, rB, vMax, cv, wHalf, p, rIn, overlap);

  // If the moving target is completely nested inside the source on the primary axis,
  // return a single clean merged bounding outline instead of a folded neck.
  if (!top || !bottom) {
    const x0 = Math.min(input.source.x, input.target.x);
    const y0 = Math.min(input.source.y, input.target.y);
    const x1 = Math.max(input.source.x + input.source.width, input.target.x + input.target.width);
    const y1 = Math.max(input.source.y + input.source.height, input.target.y + input.target.height);
    return roundedRectSubpath(
      { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
      Math.max(rA, rB),
    );
  }

  const pt = (u: number, v: number): string => {
    const p2 = fromCanonical(u, v);
    return `${fmt(p2.x)} ${fmt(p2.y)}`;
  };
  const arc = (r: number, u: number, v: number): string => `A ${fmt(r)} ${fmt(r)} 0 0 1 ${pt(u, v)}`;

  const parts: string[] = [];

  // 1. Start at source top-left corner exit and walk clockwise around source top edge.
  parts.push(`M ${pt(A.u0 + rA, A.v0)}`);
  parts.push(`L ${pt(A.u1 - rA, A.v0)}`);

  // 2. Source top-right corner/wall to top neck start.
  if (top.a.onArc) {
    parts.push(arc(rA, top.a.u, top.a.v));
  } else {
    if (rA > 1e-4) parts.push(arc(rA, A.u1, A.v0 + rA));
    parts.push(`L ${pt(top.a.u, top.a.v)}`);
  }

  // 3. Top neck cubic Bézier (source -> target).
  parts.push(`C ${pt(top.c1.u, top.c1.v)} ${pt(top.c2.u, top.c2.v)} ${pt(top.b.u, top.b.v)}`);

  // 4. Target top-left wall/corner to target top edge.
  if (top.b.onArc) {
    parts.push(arc(rB, B.u0 + rB, B.v0));
  } else {
    parts.push(`L ${pt(B.u0, B.v0 + rB)}`);
    if (rB > 1e-4) parts.push(arc(rB, B.u0 + rB, B.v0));
  }

  // 5. Target outer perimeter (top -> right -> bottom).
  parts.push(`L ${pt(B.u1 - rB, B.v0)}`);
  if (rB > 1e-4) parts.push(arc(rB, B.u1, B.v0 + rB));
  parts.push(`L ${pt(B.u1, B.v1 - rB)}`);
  if (rB > 1e-4) parts.push(arc(rB, B.u1 - rB, B.v1));
  parts.push(`L ${pt(B.u0 + rB, B.v1)}`);

  // 6. Target bottom-left corner/wall to bottom neck start.
  if (bottom.b.onArc) {
    parts.push(arc(rB, bottom.b.u, bottom.b.v));
  } else {
    if (rB > 1e-4) parts.push(arc(rB, B.u0, B.v1 - rB));
    parts.push(`L ${pt(bottom.b.u, bottom.b.v)}`);
  }

  // 7. Bottom neck cubic Bézier (target -> source).
  parts.push(`C ${pt(bottom.c1.u, bottom.c1.v)} ${pt(bottom.c2.u, bottom.c2.v)} ${pt(bottom.a.u, bottom.a.v)}`);

  // 8. Source bottom-right wall/corner back to source bottom edge.
  if (bottom.a.onArc) {
    parts.push(arc(rA, A.u1 - rA, A.v1));
  } else {
    parts.push(`L ${pt(A.u1, A.v1 - rA)}`);
    if (rA > 1e-4) parts.push(arc(rA, A.u1 - rA, A.v1));
  }

  // 9. Source outer perimeter (bottom -> left -> top-left) and close.
  parts.push(`L ${pt(A.u0 + rA, A.v1)}`);
  if (rA > 1e-4) parts.push(arc(rA, A.u0, A.v1 - rA));
  parts.push(`L ${pt(A.u0, A.v0 + rA)}`);
  if (rA > 1e-4) parts.push(arc(rA, A.u0 + rA, A.v0));
  parts.push("Z");

  return parts.join(" ");
}
