import { useCallback, useEffect, useRef, useState } from "react";
import {
  IconCheck,
  IconGripVertical,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconStar,
} from "@tabler/icons-react";
import { onMotionPreferenceChange, prefersReducedMotion } from "../motion/preferences";
import {
  computeBondGap,
  computeBondPath,
  computeContactOverlap,
  computeDockRadii,
  createBondStateMachine,
  deriveBondConfig,
  type BondAxis,
  type BondConfig,
  type BondRect,
  type BondState,
  type BondStateMachine,
} from "../motion/primitives/bond";
import { stepSpring, type SpringValue } from "../motion/springElement";
import { motionTokens } from "../motion/tokens";
import "../styles/organic-motion-lab.css";

type LabVariant = "pill" | "edge" | "bottom-edge";

type OrganicMotionLabSnapshot = {
  state: BondState;
  p: number;
  gap: number;
  path: string;
  variant: LabVariant;
  axis: BondAxis;
  reducedMotion: boolean;
  slowMotion: boolean;
};

declare global {
  interface Window {
    __organicMotionLab?: OrganicMotionLabSnapshot;
  }
}

const DEFAULT_HIT_SIZE = 44;
const DEFAULT_CORNER_RADIUS = DEFAULT_HIT_SIZE / 2;
const DEFAULT_CONFIG: BondConfig = deriveBondConfig({
  hitSize: DEFAULT_HIT_SIZE,
  cornerRadius: DEFAULT_CORNER_RADIUS,
});

const VARIANT_META: Record<LabVariant, { label: string; axis: BondAxis; dragSign: 1 | -1 }> = {
  pill: { label: "Pill (X)", axis: "x", dragSign: 1 },
  edge: { label: "Left edge (X)", axis: "x", dragSign: 1 },
  "bottom-edge": { label: "Bottom edge (Y)", axis: "y", dragSign: -1 },
};

type CachedLayout = {
  source: BondRect;
  targetBase: BondRect;
  sourceRadius: number;
  targetRadius: number;
  maxTravel: number;
  dpr: number;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readBorderRadius(element: HTMLElement, rect: BondRect): number {
  const raw = Number.parseFloat(getComputedStyle(element).borderTopLeftRadius);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, Math.min(rect.width, rect.height) / 2);
}

export function OrganicMotionLab() {
  const [variant, setVariant] = useState<LabVariant>("pill");
  const [config, setConfig] = useState<BondConfig>(DEFAULT_CONFIG);
  const [slowMotion, setSlowMotion] = useState(false);
  const [showOutline, setShowOutline] = useState(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion());

  const stageRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLDivElement>(null);
  const orbRef = useRef<HTMLButtonElement>(null);
  const hairlinePathRef = useRef<SVGPathElement>(null);
  const outlinePathRef = useRef<SVGPathElement>(null);

  // Direct DOM refs for per-frame readout updates without React re-renders.
  const stateOutRef = useRef<HTMLElement>(null);
  const progressOutRef = useRef<HTMLElement>(null);
  const gapOutRef = useRef<HTMLElement>(null);
  const rInOutRef = useRef<HTMLElement>(null);
  const rOutOutRef = useRef<HTMLElement>(null);
  const overlapOutRef = useRef<HTMLElement>(null);

  const configRef = useRef(config);
  configRef.current = config;
  const variantRef = useRef(variant);
  variantRef.current = variant;
  const slowMotionRef = useRef(slowMotion);
  slowMotionRef.current = slowMotion;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const fsmRef = useRef<BondStateMachine>(createBondStateMachine({ gBond: config.gBond, gBreak: config.gBreak }));
  const layoutRef = useRef<CachedLayout | null>(null);
  const draggingRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const pointerStartRef = useRef<{ coord: number; offset: number }>({ coord: 0, offset: 0 });
  const offsetRef = useRef<SpringValue>({ position: 0, velocity: 0 });
  const targetOffsetRef = useRef(0);
  const lastSampleRef = useRef<{ coord: number; time: number }>({ coord: 0, time: 0 });
  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef<number>(0);

  const measureLayoutOnce = useCallback((): CachedLayout | null => {
    const stage = stageRef.current;
    const sourceEl = sourceRef.current;
    const orbEl = orbRef.current;
    if (!stage || !sourceEl || !orbEl) return null;

    // Read layout once at interaction start (or mount/resize), never per frame.
    const stageRect = stage.getBoundingClientRect();
    const sRect = sourceEl.getBoundingClientRect();
    const prevTransform = orbEl.style.transform;
    orbEl.style.transform = "none";
    const tRect = orbEl.getBoundingClientRect();
    orbEl.style.transform = prevTransform;

    const source: BondRect = {
      x: sRect.left - stageRect.left,
      y: sRect.top - stageRect.top,
      width: sRect.width,
      height: sRect.height,
    };
    const targetBase: BondRect = {
      x: tRect.left - stageRect.left,
      y: tRect.top - stageRect.top,
      width: tRect.width,
      height: tRect.height,
    };
    const meta = VARIANT_META[variantRef.current];
    const maxTravel = meta.axis === "x"
      ? Math.max(80, stageRect.width - targetBase.x - targetBase.width - 20)
      : Math.max(80, targetBase.y - 20);
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const cached: CachedLayout = {
      source,
      targetBase,
      sourceRadius: readBorderRadius(sourceEl, source),
      targetRadius: readBorderRadius(orbEl, targetBase),
      maxTravel,
      dpr,
    };
    layoutRef.current = cached;
    return cached;
  }, []);

  const renderFrame = useCallback(() => {
    const layout = layoutRef.current;
    const stage = stageRef.current;
    const surface = surfaceRef.current;
    const orb = orbRef.current;
    if (!layout || !stage || !surface || !orb) return;

    const cfg = configRef.current;
    const activeVariant = variantRef.current;
    const meta = VARIANT_META[activeVariant];
    const offset = offsetRef.current.position;
    const dx = meta.axis === "x" ? offset * meta.dragSign : 0;
    const dy = meta.axis === "y" ? offset * meta.dragSign : 0;
    const target: BondRect = {
      x: layout.targetBase.x + dx,
      y: layout.targetBase.y + dy,
      width: layout.targetBase.width,
      height: layout.targetBase.height,
    };

    const gap = computeBondGap(layout.source, target, meta.axis);
    const snap = fsmRef.current.update(gap);
    const reduced = reducedMotionRef.current;
    // Reduced motion honours principle #5: skip elastic stretch and jump to end state.
    const effectiveState: BondState = reduced && snap.state === "bonded" && gap > 0 ? "detached" : snap.state;
    const effectiveProgress = reduced ? 0 : snap.progress;
    const dock = computeDockRadii(gap, cfg);
    const overlap = computeContactOverlap(layout.dpr);
    const path = computeBondPath({
      source: layout.source,
      target,
      axis: meta.axis,
      state: effectiveState,
      progress: effectiveProgress,
      radii: {
        source: layout.sourceRadius,
        target: layout.targetRadius,
        dock,
      },
      dpr: layout.dpr,
    });

    const isBonded = effectiveState === "bonded";
    stage.dataset.bonded = isBonded ? "true" : "false";
    orb.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`;
    surface.style.clipPath = isBonded ? `path("${path}")` : "none";
    hairlinePathRef.current?.setAttribute("d", path);
    outlinePathRef.current?.setAttribute("d", path);

    if (stateOutRef.current) stateOutRef.current.textContent = effectiveState;
    if (progressOutRef.current) progressOutRef.current.textContent = effectiveProgress.toFixed(3);
    if (gapOutRef.current) gapOutRef.current.textContent = `${gap.toFixed(1)} px`;
    if (rInOutRef.current) rInOutRef.current.textContent = `${dock.rIn.toFixed(1)} px`;
    if (rOutOutRef.current) rOutOutRef.current.textContent = `${dock.rOut.toFixed(1)} px`;
    if (overlapOutRef.current) overlapOutRef.current.textContent = `${overlap.toFixed(2)} px (@${layout.dpr}x)`;

    window.__organicMotionLab = {
      state: effectiveState,
      p: effectiveProgress,
      gap,
      path,
      variant: activeVariant,
      axis: meta.axis,
      reducedMotion: reduced,
      slowMotion: slowMotionRef.current,
    };
  }, []);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const startLoop = useCallback(() => {
    if (rafRef.current !== null) return;
    lastTickRef.current = performance.now();
    const tick = (now: number) => {
      rafRef.current = null;
      const rawDt = Math.min(0.05, Math.max(0, (now - lastTickRef.current) / 1000));
      lastTickRef.current = now;

      if (!draggingRef.current) {
        if (reducedMotionRef.current) {
          offsetRef.current = { position: targetOffsetRef.current, velocity: 0 };
        } else {
          const dt = slowMotionRef.current ? rawDt * 0.2 : rawDt;
          offsetRef.current = stepSpring(
            offsetRef.current,
            targetOffsetRef.current,
            dt,
            motionTokens.spring.stiffness,
            motionTokens.spring.damping,
          );
        }
      }

      renderFrame();

      const settled = !draggingRef.current
        && Math.abs(offsetRef.current.position - targetOffsetRef.current) < 0.05
        && Math.abs(offsetRef.current.velocity) < 0.5;
      if (settled) {
        offsetRef.current = { position: targetOffsetRef.current, velocity: 0 };
        renderFrame();
        return;
      }
      if (draggingRef.current || !settled) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [renderFrame]);

  useEffect(() => {
    const unsubscribe = onMotionPreferenceChange((reduced) => {
      setReducedMotion(reduced);
      if (reduced) {
        stopLoop();
        offsetRef.current = { position: targetOffsetRef.current, velocity: 0 };
        renderFrame();
      }
    });
    return unsubscribe;
  }, [renderFrame, stopLoop]);

  useEffect(() => {
    // Re-create FSM whenever gBreak / gBond change, keeping current position rendered.
    fsmRef.current = createBondStateMachine({ gBond: config.gBond, gBreak: config.gBreak });
    if (!layoutRef.current) measureLayoutOnce();
    renderFrame();
  }, [config, measureLayoutOnce, renderFrame]);

  useEffect(() => {
    stopLoop();
    draggingRef.current = false;
    pointerIdRef.current = null;
    offsetRef.current = { position: 0, velocity: 0 };
    targetOffsetRef.current = 0;
    fsmRef.current = createBondStateMachine({ gBond: configRef.current.gBond, gBreak: configRef.current.gBreak });
    const frame = requestAnimationFrame(() => {
      measureLayoutOnce();
      renderFrame();
    });
    return () => cancelAnimationFrame(frame);
  }, [measureLayoutOnce, renderFrame, stopLoop, variant]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (draggingRef.current) return;
      measureLayoutOnce();
      renderFrame();
    });
    observer.observe(stage);
    return () => {
      observer.disconnect();
      stopLoop();
    };
  }, [measureLayoutOnce, renderFrame, stopLoop]);

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (pointerIdRef.current !== null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerIdRef.current = event.pointerId;
    draggingRef.current = true;
    // Read layout once at pointerdown.
    measureLayoutOnce();
    const meta = VARIANT_META[variantRef.current];
    const coord = meta.axis === "x" ? event.clientX : event.clientY;
    pointerStartRef.current = { coord, offset: offsetRef.current.position };
    lastSampleRef.current = { coord, time: performance.now() };
    offsetRef.current = { position: offsetRef.current.position, velocity: 0 };
    startLoop();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!draggingRef.current || pointerIdRef.current !== event.pointerId) return;
    const layout = layoutRef.current;
    if (!layout) return;
    const meta = VARIANT_META[variantRef.current];
    const coord = meta.axis === "x" ? event.clientX : event.clientY;
    const now = performance.now();
    const dt = (now - lastSampleRef.current.time) / 1000;
    const delta = (coord - pointerStartRef.current.coord) * meta.dragSign;
    const nextPos = clamp(pointerStartRef.current.offset + delta, -6, layout.maxTravel);
    const vel = dt > 0.001 ? ((coord - lastSampleRef.current.coord) * meta.dragSign) / dt : 0;
    lastSampleRef.current = { coord, time: now };
    offsetRef.current = { position: nextPos, velocity: clamp(vel, -2400, 2400) };
  };

  const finishDrag = (event: React.PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    if (pointerIdRef.current !== event.pointerId) return;
    // Clear pointer ownership before releasing capture so a synchronous
    // lostpointercapture event cannot misclassify a normal pointerup as cancel.
    pointerIdRef.current = null;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (cancelled) {
      fsmRef.current.cancel();
      targetOffsetRef.current = 0;
      offsetRef.current = { position: 0, velocity: 0 };
      stopLoop();
      renderFrame();
      return;
    }

    const snap = fsmRef.current.snapshot();
    // If still bonded on release, spring back to docked contact (0); if detached, rest at 76px.
    const layout = layoutRef.current;
    const detachedRest = Math.min(layout?.maxTravel ?? 84, Math.max(configRef.current.gBreak + 28, 64));
    targetOffsetRef.current = snap.state === "bonded" ? 0 : detachedRest;
    startLoop();
  };

  const updateField = (key: keyof Pick<BondConfig, "D" | "s" | "rInMax" | "rOutMax" | "gBreak">, value: number) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  const snapToContact = () => {
    targetOffsetRef.current = 0;
    startLoop();
  };

  const resetDefaults = () => {
    setConfig(DEFAULT_CONFIG);
    setSlowMotion(false);
    setShowOutline(false);
    targetOffsetRef.current = 0;
    offsetRef.current = { position: 0, velocity: 0 };
    stopLoop();
    fsmRef.current = createBondStateMachine({ gBond: DEFAULT_CONFIG.gBond, gBreak: DEFAULT_CONFIG.gBreak });
    renderFrame();
  };

  return (
    <main className="organic-motion-lab" data-organic-motion-lab>
      <header className="organic-motion-lab__header">
        <div>
          <small>STARTRIPS · DEV LAB</small>
          <h1>Organic Motion Lab</h1>
          <p>
            Dev-only verification surface for primitive #6 press and primitive #7 single-axis bond
            with single-surface glass clipping over high-contrast imagery.
          </p>
        </div>
        <a href="/">Exit lab</a>
      </header>

      <div className="organic-motion-lab__layout">
        <div className="organic-motion-lab__stages">
          <section className="organic-motion-lab__card" aria-label="Press primitive row">
            <div className="organic-motion-lab__card-head">
              <div>
                <h2>#6 Press — Glass Icon Circles</h2>
                <p>Surface-only scale(1.04, 0.94) deformation; glyphs and 44px hit targets stay still.</p>
              </div>
            </div>
            <div className="organic-motion-lab__backdrop organic-motion-lab__press-stage">
              <button type="button" className="st-icon-btn" aria-label="Add"><IconPlus size={18} /></button>
              <button type="button" className="st-icon-btn" aria-label="Play"><IconPlayerPlay size={18} /></button>
              <button type="button" className="st-icon-btn" aria-label="Favorite"><IconStar size={18} /></button>
              <button type="button" className="st-icon-btn" aria-label="Refresh"><IconRefresh size={18} /></button>
              <button type="button" className="st-icon-btn" aria-label="Confirm" aria-busy="true"><IconCheck size={18} /></button>
              <button type="button" className="st-icon-btn" aria-label="Disabled" disabled><IconPlus size={18} /></button>
            </div>
          </section>

          <section className="organic-motion-lab__card" aria-label="Bond primitive stage">
            <div className="organic-motion-lab__card-head">
              <div>
                <h2>#7 Bond — Single-Surface Glass</h2>
                <p>Drag the orb away from the source to stretch and break, then return to contact to re-bond.</p>
              </div>
              <div className="organic-motion-lab__variants" role="group" aria-label="Bond source variant">
                {(Object.keys(VARIANT_META) as LabVariant[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    className="organic-motion-lab__variant-btn"
                    aria-pressed={variant === key}
                    onClick={() => setVariant(key)}
                  >
                    {VARIANT_META[key].label}
                  </button>
                ))}
              </div>
            </div>

            <div
              ref={stageRef}
              className="organic-motion-lab__backdrop organic-motion-lab__bond-stage"
              data-bonded="false"
              data-variant={variant}
            >
              <div ref={surfaceRef} className="organic-motion-lab__bond-surface" aria-hidden="true" />
              <svg className="organic-motion-lab__bond-svg" aria-hidden="true">
                <path ref={hairlinePathRef} className="organic-motion-lab__bond-hairline" />
                <path
                  ref={outlinePathRef}
                  className="organic-motion-lab__bond-outline"
                  style={{ display: showOutline ? undefined : "none" }}
                />
              </svg>

              <div
                ref={sourceRef}
                className={`organic-motion-lab__source organic-motion-lab__source--${variant}`}
              >
                {variant === "pill" ? <span>SOURCE</span> : null}
              </div>

              <button
                ref={orbRef}
                type="button"
                className={`organic-motion-lab__orb organic-motion-lab__orb--${variant}`}
                aria-label="Draggable bond orb"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={(event) => finishDrag(event, false)}
                onPointerCancel={(event) => finishDrag(event, true)}
                onLostPointerCapture={(event) => finishDrag(event, true)}
              >
                <IconGripVertical size={18} />
              </button>
            </div>
            <p className="organic-motion-lab__hint">
              Single-surface rendering: while bonded, source and orb surfaces turn transparent so
              the clipped glass surface blurs the background once.
            </p>
          </section>
        </div>

        <aside className="organic-motion-lab__panel" aria-label="Bond parameters and readout">
          <div>
            <h2>Readout</h2>
            <dl className="organic-motion-lab__readout">
              <dt>State</dt><dd ref={stateOutRef} data-lab-state>approach</dd>
              <dt>Progress (p)</dt><dd ref={progressOutRef} data-lab-progress>0.000</dd>
              <dt>Gap</dt><dd ref={gapOutRef} data-lab-gap>0.0 px</dd>
              <dt>R_in</dt><dd ref={rInOutRef}>0.0 px</dd>
              <dt>R_out</dt><dd ref={rOutOutRef}>0.0 px</dd>
              <dt>Overlap</dt><dd ref={overlapOutRef}>2.00 px</dd>
              <dt>Reduced motion</dt><dd>{reducedMotion ? "reduce" : "no-preference"}</dd>
            </dl>
          </div>

          <div className="organic-motion-lab__sliders">
            <h2>Geometry Parameters</h2>
            <label className="organic-motion-lab__slider">
              <span className="organic-motion-lab__slider-row">
                <span>D (dock distance)</span>
                <output>{config.D.toFixed(1)} px</output>
              </span>
              <input
                type="range"
                min={12}
                max={72}
                step={0.5}
                value={config.D}
                onChange={(event) => updateField("D", Number(event.target.value))}
              />
            </label>

            <label className="organic-motion-lab__slider">
              <span className="organic-motion-lab__slider-row">
                <span>s (split)</span>
                <output>{config.s.toFixed(2)}</output>
              </span>
              <input
                type="range"
                min={0.1}
                max={0.9}
                step={0.02}
                value={config.s}
                onChange={(event) => updateField("s", Number(event.target.value))}
              />
            </label>

            <label className="organic-motion-lab__slider">
              <span className="organic-motion-lab__slider-row">
                <span>R_in_max</span>
                <output>{config.rInMax.toFixed(1)} px</output>
              </span>
              <input
                type="range"
                min={0}
                max={28}
                step={0.5}
                value={config.rInMax}
                onChange={(event) => updateField("rInMax", Number(event.target.value))}
              />
            </label>

            <label className="organic-motion-lab__slider">
              <span className="organic-motion-lab__slider-row">
                <span>R_out_max</span>
                <output>{config.rOutMax.toFixed(1)} px</output>
              </span>
              <input
                type="range"
                min={0}
                max={28}
                step={0.5}
                value={config.rOutMax}
                onChange={(event) => updateField("rOutMax", Number(event.target.value))}
              />
            </label>

            <label className="organic-motion-lab__slider">
              <span className="organic-motion-lab__slider-row">
                <span>gBreak</span>
                <output>{config.gBreak.toFixed(1)} px</output>
              </span>
              <input
                type="range"
                min={8}
                max={56}
                step={0.5}
                value={config.gBreak}
                onChange={(event) => updateField("gBreak", Number(event.target.value))}
              />
            </label>
          </div>

          <div className="organic-motion-lab__toggles">
            <label className="organic-motion-lab__toggle">
              <input
                type="checkbox"
                className="st-check"
                checked={slowMotion}
                onChange={(event) => setSlowMotion(event.target.checked)}
              />
              <span>0.2× slow-motion release</span>
            </label>
            <label className="organic-motion-lab__toggle">
              <input
                type="checkbox"
                className="st-check"
                checked={showOutline}
                onChange={(event) => setShowOutline(event.target.checked)}
              />
              <span>Path outline overlay</span>
            </label>
          </div>

          <div className="organic-motion-lab__actions">
            <button type="button" className="st-btn" onClick={snapToContact}>
              Dock to source
            </button>
            <button type="button" className="st-btn st-btn--quiet" onClick={resetDefaults}>
              Reset defaults
            </button>
          </div>
        </aside>
      </div>
    </main>
  );
}
