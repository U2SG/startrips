import {
  BufferGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Texture,
  Vector3,
} from "three";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildEarthData } from "../../scripts/build-earth-data.mjs";
import { describe, expect, it, vi } from "vitest";
import { GLOBE_MODE_CONFIG, type GlobeMode } from "./globeMode";
import { QUALITY_PROFILE } from "./renderBudget";
import { isLocalPointInsideClipViewport, isSphericalPointVisible } from "./projection";
import {
  GLOBE_IDLE_ALIGNMENT_SPEED,
  GLOBE_IDLE_RELEASE_BLEND_MS,
  GLOBE_IDLE_RESUME_DELAY_MS,
  GLOBE_IDLE_ROTATION_RADIANS_PER_SECOND,
  GLOBE_RENDER_ORDER,
  GLOBE_SURFACE_RADIUS,
  COASTLINE_DEPTH_BIAS_CHUNK,
  COASTLINE_DEPTH_POLICY,
  SURFACE_TESSELLATION_SAGITTA,
  applyCoastlineDepthBias,
  createCoastlineMaterial,
  GLOBE_TILT_LIMIT_RADIANS,
  GLOBE_UPRIGHT_ROTATION_X,
  MAX_RENDERED_JOURNEYS,
  MAX_RENDERED_MOBILE_ROUTE_LABELS,
  MAX_RENDERED_ROUTE_LABELS,
  MAX_RENDERED_ROUTE_LINE_VERTICES,
  MAX_RENDERED_ROUTE_POINTS,
  MAX_RENDERED_RECORDED_TRACK_POINTS,
  MAX_ROUTE_LABEL_CANDIDATES,
  resolveRouteLabelLimit,
  resolveRouteLabelSafeArea,
  resolveRouteVertexShare,
  buildJourneyConnector,
  buildJourneyConnectorPath,
  advanceGlobeIdleReleasePhase,
  buildProjectedRoutePath,
  buildRecordedTrackOverviewSamples,
  selectRecordedTrackOverviewLevel,
  collectJourneyDimDirections,
  focusSignalAnchor,
  focusViewportCenter,
  clampGlobeTilt,
  journeyConnectorAnchor,
  createRetryableParticleResourceLoader,
  createParticleEarthRenderer,
  getJourneyRouteVisualState,
  getGlobeIdleAlignmentRotation,
  getGlobeIdleRotationDelta,
  getShortestRotationDelta,
  getProjectedGlobeRadiusPx,
  getProjectedSurfaceInteractionRadiusPx,
  isFocusFlightActive,
  isIdleRotationSuppressed,
  isGlobeUpright,
  isProjectedPointInsideViewport,
  nearestEquivalentRotation,
  stepPlaybackPointFlight,
  releaseFailedParticleRefinementRequest,
  selectRenderableJourneyRoutes,
  selectRouteLabelPointIndexes,
  shouldFocusRevisionOwnState,
  shouldApplyFocusIntentRevision,
  solveScreenAnchorRotation,
  resolveGlobeFocusIntent,
  resolveAttentionLayerMeasurement,
  earthDiveDirectManipulationOwnsCamera,
  resolveParticleDiveAnchor,
  cityPointCoordinates,
  journeyRoutePointTargetEligible,
  selectJourneyRoutePointScreenTarget,
  selectHomeBasePointerTarget,
  isDashedJourneyLeg,
} from "./ParticleEarthScene";
import {
  buildRouteArcLegSamples,
  buildRouteArcSamples,
  GEOGRAPHIC_SURFACE_RADIUS,
  latLonToVector3,
  ROUTE_ANCHOR_RADIUS,
  routeArcVertexCount,
  routePointAnchor,
} from "./geo";
import { recordedTrackVisibleSampleCount } from "../journey/journeyModel";
import { disposeSceneGraph } from "./useThreeScene";

describe("ParticleEarthScene contracts", () => {
  it("bounds recorded-track overview geometry without joining independent gaps", () => {
    const dense = Array.from({ length: MAX_RENDERED_RECORDED_TRACK_POINTS + 500 }, (_, index) => ({
      lat: 20 + index / 10_000,
      lon: 110 + index / 10_000,
    }));
    const tracks = buildRecordedTrackOverviewSamples([
      { id: "a", points: dense },
      { id: "b", points: [{ lat: 30, lon: 120 }, { lat: 31, lon: 121 }] },
    ]);
    expect(tracks.map((track) => track.id)).toEqual(["a", "b"]);
    const pointCounts = tracks.map((track) => track.samples.lifts.length);
    expect(pointCounts.every((count) => count >= 2)).toBe(true);
    expect(pointCounts.reduce((sum, count) => sum + count, 0))
      .toBeLessThanOrEqual(MAX_RENDERED_RECORDED_TRACK_POINTS);
    expect(tracks.every((track) => track.levels.length >= 1)).toBe(true);
    expect(tracks.every((track) => track.levels.every((level) => (
      level.samples.lifts.length <= MAX_RENDERED_RECORDED_TRACK_POINTS
    )))).toBe(true);
    const far = selectRecordedTrackOverviewLevel(tracks[0].levels, 1_000);
    const near = selectRecordedTrackOverviewLevel(tracks[0].levels, 100_000);
    expect(far?.maxAngularErrorRad).toBe(0.00025);
    expect(near?.maxAngularErrorRad).toBe(0.00001);
    expect((far?.samples.lifts.length ?? Infinity)).toBeLessThanOrEqual(
      MAX_RENDERED_RECORDED_TRACK_POINTS,
    );
    expect(tracks.every((track) => track.levels.every((level) => level.sampleTimes === null)))
      .toBe(true);
  });

  it("uses sampled instants for dated evidence and keeps untimed gaps spatial", () => {
    const instant = Date.parse("2026-09-01T00:00:00.000Z");
    const tracks = buildRecordedTrackOverviewSamples([
      { id: "dated", points: [
        { lat: 0, lon: 0, recordedAt: new Date(instant).toISOString() },
        { lat: 0.2, lon: 0.3, recordedAt: new Date(instant + 10_000).toISOString() },
        { lat: 0, lon: 1, recordedAt: new Date(instant + 90_000).toISOString() },
      ] },
      { id: "future", points: [
        { lat: 1, lon: 1, recordedAt: new Date(instant + 120_000).toISOString() },
        { lat: 1, lon: 2, recordedAt: new Date(instant + 150_000).toISOString() },
      ] },
      { id: "spatial", points: [{ lat: 2, lon: 2 }, { lat: 2, lon: 3 }] },
      { id: "incomplete", points: [
        { lat: 3, lon: 3, recordedAt: new Date(instant).toISOString() },
        { lat: 3, lon: 3.5 },
        { lat: 3, lon: 4, recordedAt: new Date(instant + 90_000).toISOString() },
      ] },
    ]);
    expect(tracks.map((track) => track.id)).toEqual(["dated", "future", "spatial", "incomplete"]);
    const dated = tracks[0].levels[0].sampleTimes!;
    expect(recordedTrackVisibleSampleCount(dated, instant + 30_000)).toBe(2);
    expect(recordedTrackVisibleSampleCount(tracks[1].levels[0].sampleTimes!, instant + 30_000)).toBe(0);
    expect(tracks.slice(2).every((track) => track.levels.every((level) => level.sampleTimes === null)))
      .toBe(true);
  });

  it("keeps recorded tracks on their own points, unresampled and unlifted", () => {
    // Owner decision 2026-10-21 changes Journey legs only: a recorded GPS
    // track keeps its real geometry, sharp turns included.
    const zigzag = Array.from({ length: 9 }, (_, index) => ({
      lat: 30 + (index % 2 ? 0.4 : 0),
      lon: 120 + index * 0.05,
    }));
    const [track] = buildRecordedTrackOverviewSamples([{ id: "zigzag", points: zigzag }]);
    const level = track.levels[0];
    expect(level.maxAngularErrorRad).toBe(0);
    expect(level.samples.lifts).toHaveLength(zigzag.length);
    expect([...level.samples.lifts].every((lift) => lift === 0)).toBe(true);
    zigzag.forEach((point, index) => {
      const expected = latLonToVector3(point.lat, point.lon, 1);
      const offset = index * 3;
      expect(Math.hypot(
        level.samples.directions[offset] - expected.x,
        level.samples.directions[offset + 1] - expected.y,
        level.samples.directions[offset + 2] - expected.z,
      )).toBeLessThan(1e-6);
    });
  });

  it("draws every GPS fix once in order and restarts after each server gap", () => {
    const [odd, even] = buildRecordedTrackOverviewSamples([
      { id: "outbound", points: [-90, -60, -30].map(lon => ({ lat: 0, lon })) },
      { id: "return", points: [60, 30, 0, -30].map(lat => ({ lat, lon: 0 })) },
    ]);
    const project = vi.fn((x: number, y: number, _z: number, target: { x: number; y: number }) => {
      target.x = x;
      target.y = y;
      return true;
    });
    const world = { radius: 10, liftScale: 0 };
    const outbound = buildProjectedRoutePath(odd.levels[0].samples, project, world);
    const samples = even.levels[0].samples;
    const returning = buildProjectedRoutePath(samples, project, world);
    expect(outbound.d).toBe("M0.0 0.0L5.0 0.0L8.7 0.0");
    expect(returning.d).toBe("M5.0 8.7L8.7 5.0L10.0 0.0L8.7 -5.0");
    expect(project).toHaveBeenCalledTimes(7);
    // Rewinding an even-length recording to an odd prefix must keep its last
    // known fix and discard the next one, without joining the two recordings.
    expect(buildProjectedRoutePath(samples, project, world, undefined, 3).d)
      .toBe("M5.0 8.7L8.7 5.0L10.0 0.0");
    expect(buildProjectedRoutePath(samples, project, world, undefined, 1).d).toBe("");
    expect(buildProjectedRoutePath(samples, project, world, undefined, 0).d).toBe("");
    expect(buildProjectedRoutePath(samples, project, world).d).toBe(returning.d);
  });

  it("keeps LOD error bounds truthful when a tight point budget needs extra simplification", () => {
    const dense = Array.from({ length: 300 }, (_, index) => ({
      lat: 20 + index * 0.001,
      lon: 110 + index * 0.001 + Math.sin(index * 0.9) * 0.02,
    }));
    const [track] = buildRecordedTrackOverviewSamples([{ id: "tight", points: dense }], 8);
    expect(track.levels.length).toBeGreaterThan(0);
    expect(track.levels.every((level) => level.samples.lifts.length <= 8)).toBe(true);
    // The unsimplified level has zero error. It cannot survive this budget by
    // truncation while still advertising that bound.
    expect(track.levels.every((level) => level.maxAngularErrorRad > 0)).toBe(true);
    expect(track.samples.lifts.length).toBeLessThanOrEqual(8);
  });

  it("dashes every leg that cannot claim an actual route and keeps real geometry solid", () => {
    // Owner decision 2026-10-21: sparse legs are dashed great circles.
    expect(isDashedJourneyLeg("sparse-relation")).toBe(true);
    expect(isDashedJourneyLeg("user-shaped-route")).toBe(true);
    expect(isDashedJourneyLeg("suggested-route")).toBe(true);
    expect(isDashedJourneyLeg("user-confirmed-route")).toBe(false);
    expect(isDashedJourneyLeg("recorded-track")).toBe(false);

    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../app.css", import.meta.url), "utf8");
    // A dashed leg keeps a static pixel dash and grows in through a
    // normalized reveal path inside a user-space mask.
    expect(css).toMatch(
      /\.particle-earth-route\.has-provenance-legs \.particle-earth-route__leg\[data-route-dash="dashed"\] \{\s*stroke-dasharray: 4 3;\s*stroke-dashoffset: 0;/,
    );
    expect(css).toMatch(
      /\.particle-earth-route__leg-reveal \{[^}]*stroke-dashoffset: calc\(1 - var\(--journey-leg-temporal-progress, 0\)\);/,
    );
    expect(source).toContain('mask.setAttribute("maskUnits", "userSpaceOnUse")');
    expect(source).toContain('revealPath.setAttribute("pathLength", "1")');
    expect(source).toContain('leg.reveal?.path.setAttribute("d", legPath.d)');
    // Recorded tracks keep their real, solid geometry.
    expect(css).toMatch(/\.particle-earth-route__recorded-track \{[^}]*stroke-dasharray: none;/);
    // A focus flight may not resurrect the solid whole-route core over the legs.
    expect(css).not.toMatch(/data-route-focus-phase="flying"\][^{]*particle-earth-route__core/);
  });

  it("keeps all five provenance tiers visible in the particle route treatment", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../app.css", import.meta.url), "utf8");
    for (const tier of [
      "recorded-track",
      "user-confirmed-route",
      "user-shaped-route",
      "suggested-route",
      "sparse-relation",
    ]) {
      expect(source).toContain("routeProvenance");
      expect(css).toContain(`data-route-provenance="${tier}"`);
    }
    expect(source).toContain("particle-earth-route__recorded-track");
    expect(source).toContain("recordedTrackVisibleSampleCount(level.sampleTimes, latestTemporalReveal.current?.timestamp)");
    expect(css).toContain("stroke-dasharray: none;");
  });

  it("degrades renderer construction failures without escaping the scene effect", () => {
    const rendererFactory = vi.fn(() => {
      throw new Error("context unavailable");
    });
    expect(createParticleEarthRenderer(rendererFactory, () => true)).toBeNull();
    expect(rendererFactory).toHaveBeenCalledOnce();

    const hookSource = readFileSync(new URL("./useThreeScene.ts", import.meta.url), "utf8");
    expect(hookSource).toContain("try {");
    expect(hookSource).toContain("controller = factoryRef.current(host);");
    expect(hookSource).toContain("createErrorRef.current?.(error, host);");

    const sceneSource = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    expect(sceneSource).toContain("const renderer = createParticleEarthRenderer();");
    expect(sceneSource).toContain('host.dataset.particleEarthBackend = "unavailable"');
    expect(sceneSource).toContain('renderer.domElement.addEventListener("webglcontextlost", onWebGlContextLost)');
    expect(sceneSource).toContain('renderer.domElement.removeEventListener("webglcontextlost", onWebGlContextLost)');
    expect(sceneSource).toContain("if (disposed) return;");

    const rendererGuard = sceneSource.indexOf('if (!renderer) throw new Error("Particle Earth WebGL renderer unavailable")');
    expect(rendererGuard).toBeGreaterThan(-1);
    expect(sceneSource.indexOf("host.appendChild(renderer.domElement)")).toBeGreaterThan(rendererGuard);
    expect(sceneSource.indexOf("new ResizeObserver(resize)")).toBeGreaterThan(rendererGuard);
    expect(sceneSource.indexOf("requestAnimationFrame(render)")).toBeGreaterThan(rendererGuard);
    expect(sceneSource.indexOf('renderer.domElement.addEventListener("pointerdown", onPointerDown)')).toBeGreaterThan(rendererGuard);

    const factoryCall = hookSource.indexOf("controller = factoryRef.current(host);");
    expect(hookSource.indexOf("return;", factoryCall)).toBeGreaterThan(factoryCall);
    expect(hookSource.indexOf("}, []);", factoryCall)).toBeGreaterThan(factoryCall);
  });

  it("publishes attention-layer optical measurements from the shader DPR uniform", () => {
    const dpr1 = resolveAttentionLayerMeasurement({
      id: "personal-focus-signal",
      present: true,
      authoredCssSizePx: 58,
      shaderPixelRatio: 1,
      opacity: 1,
      rendererDpr: 1,
    });
    const dpr2 = resolveAttentionLayerMeasurement({
      id: "personal-focus-signal",
      present: true,
      authoredCssSizePx: 58,
      shaderPixelRatio: 2,
      opacity: 1,
      rendererDpr: 2,
    });
    const staleUniform = resolveAttentionLayerMeasurement({
      id: "personal-focus-signal",
      present: true,
      authoredCssSizePx: 58,
      shaderPixelRatio: 1,
      opacity: 1,
      rendererDpr: 2,
    });
    expect(dpr1.resolvedCssOpticalSizePx).toBe(58);
    expect(dpr2.resolvedCssOpticalSizePx).toBe(58);
    expect(dpr2.shaderPixelRatio).toBe(2);
    expect(staleUniform.resolvedCssOpticalSizePx).toBe(29);
    expect(dpr1.strongGlow).toBe(true);
    expect(resolveAttentionLayerMeasurement({
      id: "particle-halo",
      present: true,
      authoredCssSizePx: 10,
      shaderPixelRatio: 2,
      opacity: 0.35,
      rendererDpr: 2,
    }).strongGlow).toBe(false);
  });

  it("publishes attention measurements after renderer.render so onBeforeRender uniforms are current", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    const renderIndex = source.indexOf("renderer.render(scene, camera);");
    const publishIndex = source.indexOf("publishAttentionLayerMeasurements();", renderIndex);
    expect(renderIndex).toBeGreaterThan(0);
    expect(publishIndex).toBeGreaterThan(renderIndex);
    expect(source).toContain("shaderPixelRatio: material ? Number(material.uniforms.uPixelRatio.value) : null");
  });

  it("publishes every createParticleEarthMaterial consumer through data-attention-layers", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    expect(source).toContain("host.dataset.attentionLayers = payload");
    for (const id of [
      "base-particle-surface",
      "spatial-lod-refinement",
      "archive-signal",
      "archive-cluster",
      "cyan-cluster",
      "particle-shell",
      "particle-halo",
      "personal-focus-signal",
    ]) {
      expect(source).toContain(`measure("${id}"`);
    }
  });
  it("does not gate Route Point semantics on land-visual readiness", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    const hookSource = readFileSync(new URL("./useThreeScene.ts", import.meta.url), "utf8");
    const controllerAssignedIndex = hookSource.indexOf("controllerRef.current = controller;");
    const revisionPublishedIndex = hookSource.indexOf("setControllerRevision((revision) => revision + 1);");
    expect(controllerAssignedIndex).toBeGreaterThan(0);
    expect(revisionPublishedIndex).toBeGreaterThan(controllerAssignedIndex);
    expect(hookSource).toContain("return { hostRef, controllerRef, controllerRevision }");
    for (const setter of [
      "setFocusIntent(",
      "setJourneyRoutes(",
      "setSelectedJourneyRoutePoint(",
      "setNarrativeJourneyRoutePoint(",
      "setTemporalReveal(",
    ]) {
      const setterIndex = source.indexOf(`controllerRef.current?.${setter}`);
      const effectIndex = source.lastIndexOf("useEffect(() => {", setterIndex);
      expect(setterIndex).toBeGreaterThan(effectIndex);
      const effect = source.slice(effectIndex, setterIndex);
      expect(effect).not.toContain("if (!ready) return;");
      expect(effect).toContain("if (!controllerRevision) return;");
    }
    expect(source).toContain("const { hostRef, controllerRef, controllerRevision } = useThreeScene");
    expect(source).not.toContain("setControllerReady(true)");
  });

  it("wakes an idle renderer for Route Point semantic projection changes", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/setJourneyRoutes\([\s\S]*?applyJourneyRoutes\(routes\);[\s\S]*?wakeRenderLoop\(\);/);
    expect(source).toMatch(/setSelectedJourneyRoutePoint\([\s\S]*?routeProjectionRevision \+= 1;[\s\S]*?wakeRenderLoop\(\);/);
    expect(source).toMatch(/setNarrativeJourneyRoutePoint\([\s\S]*?routeProjectionRevision \+= 1;[\s\S]*?wakeRenderLoop\(\);/);
    expect(source).toMatch(/setTemporalReveal\([\s\S]*?syncRouteTemporalReveal\(\);[\s\S]*?wakeRenderLoop\(\);/);
  });

  it("lets a stable opaque cover refuse setter wakes instead of rendering one invisible frame each (#247)", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    const start = source.indexOf("const wakeRenderLoop = () => {");
    const wake = source.slice(start, source.indexOf("const pauseRenderLoop", start));
    const gate = wake.indexOf("if (!globeRenderStateRunsScene(state))");
    expect(wake).toContain("const state = resolveIdleRenderState();");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(wake.indexOf("requestAnimationFrame(render)"));
    // One idle-state spelling: the visibility update and the wake gate agree.
    expect(source).toMatch(/const updateRenderLoopVisibility = \(\) => \{\s*const state = resolveIdleRenderState\(\);/);
    // A Home camera seed is a flight; a stable cover must not postpone it to
    // reveal, where the user would watch the camera move.
    expect(source).toMatch(/focusFlightActive: isFocusFlightActive\(pointFocusSettling, routeFocusSettling\) \|\| initialCameraAnchorWakePending,/);
    expect(source).toMatch(/setInitialCameraAnchor\([\s\S]*?initialCameraAnchorWakePending = Boolean\(anchor\);\s*wakeRenderLoop\(\);/);
    expect(source).toContain("if (!initialCameraAnchorSettling) initialCameraAnchorWakePending = false;");
  });

  it("uses one geographic surface anchor for map semantics", () => {
    // #224 already unified place labels, the focus signal and route geometry
    // behind ROUTE_ANCHOR_RADIUS. #196 is the remaining half: that one anchor
    // is the real map surface, so there is no second shell left to drift.
    expect(GLOBE_SURFACE_RADIUS).toBe(GEOGRAPHIC_SURFACE_RADIUS);
    expect(ROUTE_ANCHOR_RADIUS).toBe(GEOGRAPHIC_SURFACE_RADIUS);
  });

  it("resolves one route intent instead of competing route and point intents", () => {
    const route = {
      id: "journey-a",
      color: "#fff",
      points: [
        { lat: 22.3, lon: 114.2, isStop: true },
        { lat: 35.7, lon: 139.7, isStop: true },
      ],
    };
    const intent = resolveGlobeFocusIntent({ lat: 31.2, lon: 121.5 }, route, 7);
    expect(intent).toMatchObject({ revision: 7, kind: "route", route });
    expect(intent?.zoom).not.toBe(1);
  });

  it("resolves route-point focus to exactly one point intent", () => {
    expect(resolveGlobeFocusIntent({ lat: 31.2, lon: 121.5 }, null, 8)).toEqual({
      revision: 8,
      kind: "point",
      point: { lat: 31.2, lon: 121.5 },
      zoom: 1,
      route: null,
    });
  });

  it("backs out over a long mobile crossing and settles into the stop without a zoom cut", () => {
    const target = { rotationX: 0.4, rotationY: Math.PI * 0.75, zoom: 2 };
    let flight = {
      pitch: { position: 0, velocity: 0 },
      yaw: { position: 0, velocity: 0 },
      zoom: { position: 2, velocity: 0 },
    };
    const samples: number[] = [];
    for (let i = 0; i < 90; i++) {
      flight = stepPlaybackPointFlight(flight, target, 1 / 60, 4.4);
      samples.push(flight.zoom.position);
    }
    expect(samples[0]).toBeGreaterThan(1.95);
    expect(Math.min(...samples)).toBeLessThan(1.5);
    expect(Math.max(...samples)).toBeLessThanOrEqual(2);
    expect(flight.pitch.position).toBeCloseTo(target.rotationX, 3);
    expect(flight.yaw.position).toBeCloseTo(target.rotationY, 3);
    expect(flight.zoom.position).toBeCloseTo(target.zoom, 2);
  });

  it("keeps the antimeridian crossing short and carries momentum into a reversal", () => {
    const start = Math.PI - 0.03;
    const target = { rotationX: 0, rotationY: nearestEquivalentRotation(start, -start), zoom: 2 };
    const moving = stepPlaybackPointFlight({
      pitch: { position: 0, velocity: 0 },
      yaw: { position: start, velocity: 0 },
      zoom: { position: 1.72, velocity: 0 },
    }, target, 0.05, 7.2);
    expect(moving.yaw.position).toBeGreaterThan(start);
    expect(moving.zoom.position).toBeGreaterThan(1.72);
    const reverse = { ...target, rotationY: start };
    const turning = stepPlaybackPointFlight(moving, reverse, 1 / 120, 7.2);
    expect(turning.yaw.position).toBeGreaterThan(moving.yaw.position);
    expect(turning.yaw.velocity).toBeLessThan(moving.yaw.velocity);
    expect(stepPlaybackPointFlight(turning, reverse, 0.3, 7.2).yaw.velocity).toBeLessThan(0);
  });

  it("publishes the camera owner as the Dive anchor before route or point focus", () => {
    const routeFrame = { center: { lat: 35.5, lon: 110.25 } };
    const point = { lat: 31.2, lon: 121.5 };
    const homeAnchor = { lat: 22.5431, lon: 114.0579 };
    expect(resolveParticleDiveAnchor(routeFrame, point, homeAnchor)).toBe(homeAnchor);
    expect(resolveParticleDiveAnchor(routeFrame, point)).toBe(routeFrame.center);
    expect(resolveParticleDiveAnchor(null, point)).toBe(point);
    expect(resolveParticleDiveAnchor(null, null)).toBeNull();
  });

  it("lets direct wheel/pinch input outrank programmatic focus only during Earth Dive overlap", () => {
    expect(earthDiveDirectManipulationOwnsCamera({
      overlapActive: true, activePointerCount: 0, now: 100, wheelInteractionUntil: 180,
    })).toBe(true);
    expect(earthDiveDirectManipulationOwnsCamera({
      overlapActive: true, activePointerCount: 1, now: 200, wheelInteractionUntil: 180,
    })).toBe(true);
    expect(earthDiveDirectManipulationOwnsCamera({
      overlapActive: true, activePointerCount: 0, now: 200, wheelInteractionUntil: 180,
    })).toBe(false);
    expect(earthDiveDirectManipulationOwnsCamera({
      overlapActive: false, activePointerCount: 1, now: 100, wheelInteractionUntil: 180,
    })).toBe(false);
  });

  it("invalidates a published Dive anchor when focus disappears", () => {
    const source = readFileSync(
      new URL("./ParticleEarthScene.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toMatch(
      /publishedAnchorFrame = null;\s+latestOnParticleAnchorFrame\.current\?\.\(null\);/,
    );
  });

  it("lets only a newer focus revision supersede the active owner", () => {
    expect(shouldApplyFocusIntentRevision(10, 10)).toBe(false);
    expect(shouldApplyFocusIntentRevision(10, 9)).toBe(false);
    expect(shouldApplyFocusIntentRevision(10, 11)).toBe(true);
    expect([1, 2, 3].reduce(
      (active, revision) => shouldApplyFocusIntentRevision(active, revision) ? revision : active,
      Number.NEGATIVE_INFINITY,
    )).toBe(3);
  });

  it("plans the nearest equivalent angle without changing direction at wrapping", () => {
    const current = Math.PI - 0.1;
    const equivalentTarget = -Math.PI + 0.1;
    const planned = nearestEquivalentRotation(current, equivalentTarget);
    expect(planned).toBeCloseTo(Math.PI + 0.1);
    expect(getShortestRotationDelta(current, planned)).toBeCloseTo(0.2);

    const samples = [current];
    for (let index = 0; index < 12; index += 1) {
      samples.push(samples.at(-1)! + (planned - samples.at(-1)!) * 0.35);
    }
    const deltas = samples.map((value) => getShortestRotationDelta(value, planned));
    expect(deltas.every((delta) => delta >= 0)).toBe(true);
    expect(deltas.at(-1)!).toBeLessThan(deltas[0]);
  });

  it("retries the same refinement region after source failures", async () => {
    let attempt = 0;
    let now = 0;
    const load = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) return null;
      if (attempt === 2) throw new Error("transient fetch failure");
      return { source: "land-mask" };
    });
    const loadResource = createRetryableParticleResourceLoader(load, {
      retryDelayMs: 1_000,
      now: () => now,
    });
    let requestedCacheKey: string | null = null;
    const requestRegion = async (cacheKey: string) => {
      if (requestedCacheKey === cacheKey) return "deduped";
      requestedCacheKey = cacheKey;
      const source = await loadResource();
      if (!source) {
        requestedCacheKey = releaseFailedParticleRefinementRequest({
          requestedCacheKey,
          failedCacheKey: cacheKey,
          requestIsCurrent: true,
        });
        return "unavailable";
      }
      return "ready";
    };

    const cacheKey = "high:12:108";
    const unavailableRequest = requestRegion(cacheKey);
    const unavailableSource = loadResource();
    expect(loadResource()).toBe(unavailableSource);
    await expect(unavailableSource).resolves.toBeNull();
    await expect(unavailableRequest).resolves.toBe("unavailable");
    expect(load).toHaveBeenCalledTimes(1);
    expect(requestedCacheKey).toBeNull();

    for (now = 160; now < 1_000; now += 160) {
      await expect(requestRegion(cacheKey)).resolves.toBe("unavailable");
    }
    expect(load).toHaveBeenCalledTimes(1);

    now = 1_000;
    await expect(requestRegion(cacheKey)).resolves.toBe("unavailable");
    expect(load).toHaveBeenCalledTimes(2);
    expect(requestedCacheKey).toBeNull();

    now = 1_999;
    await expect(requestRegion(cacheKey)).resolves.toBe("unavailable");
    expect(load).toHaveBeenCalledTimes(2);

    now = 2_000;
    await expect(requestRegion(cacheKey)).resolves.toBe("ready");
    const recovered = loadResource();
    await expect(recovered).resolves.toEqual({ source: "land-mask" });
    expect(loadResource()).toBe(recovered);
    expect(load).toHaveBeenCalledTimes(3);

    expect(releaseFailedParticleRefinementRequest({
      requestedCacheKey: "high:24:120",
      failedCacheKey: "high:12:108",
      requestIsCurrent: false,
    })).toBe("high:24:120");
  });

  it("projects a larger interaction radius at close globe zoom", () => {
    const viewportHeight = 844;
    const fov = (38 * Math.PI) / 180;
    const cameraDistance = 5.4;
    const wholeEarthRadius = getProjectedSurfaceInteractionRadiusPx(
      viewportHeight,
      fov,
      cameraDistance,
      GLOBE_SURFACE_RADIUS * 1.15,
    );
    const closeRadius = getProjectedSurfaceInteractionRadiusPx(
      viewportHeight,
      fov,
      cameraDistance,
      GLOBE_SURFACE_RADIUS * 1.15 * 3,
    );

    expect(closeRadius).toBeGreaterThan(wholeEarthRadius * 3);
  });

  it("solves a geographic pinch anchor to the moving gesture centroid", () => {
    const solved = solveScreenAnchorRotation(
      0,
      0,
      { x: 270, y: 170 },
      (rotationX, rotationY) => ({
        x: 210 + rotationY * 240,
        y: 220 - rotationX * 180,
      }),
    );

    expect(solved.converged).toBe(true);
    expect(solved.errorPx).toBeLessThanOrEqual(0.5);
    expect(solved.x).toBeCloseTo(50 / 180, 4);
    expect(solved.y).toBeCloseTo(60 / 240, 4);
  });

  it("projects a stable globe radius for pinch geometry", () => {
    expect(getProjectedGlobeRadiusPx(844, (38 * Math.PI) / 180, 5.4, 1.6))
      .toBeGreaterThan(300);
  });

  it("keeps stale focus revisions from reclaiming manually owned state", () => {
    expect(shouldFocusRevisionOwnState(null, 1000)).toBe(true);
    expect(shouldFocusRevisionOwnState(1000, 1000)).toBe(false);
    expect(shouldFocusRevisionOwnState(1000, 999)).toBe(false);
    expect(shouldFocusRevisionOwnState(1000, 1001)).toBe(true);
  });

  it("supports every globe mode without adding a second quality profile", () => {
    const modes: GlobeMode[] = [
      "particleSphere",
      "archiveBurst",
      "surfaceEarth",
      "focusPoint",
    ];
    expect(Object.keys(GLOBE_MODE_CONFIG)).toEqual(modes);
    expect(QUALITY_PROFILE.low).toEqual({ particleCount: 12_000, maxDpr: 1, maxDrawingBufferPixels: 1_500_000 });
    expect(QUALITY_PROFILE.high).toEqual({
      particleCount: 28_000,
      maxDpr: 2,
      maxDrawingBufferPixels: 4_000_000,
    });
  });

  it("routes initial and resize DPR through the single render-budget resolver", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    expect(source.match(/resolveRenderBudget\(/g)?.length).toBe(1);
    expect(source).not.toMatch(/Math\.min\(window\.devicePixelRatio/);
    expect(source).toMatch(/renderer\.setPixelRatio\(resolvedRenderBudget\.effectiveDpr\)/);
  });

  it("keeps visibility suspension on the existing hidden-tab lifecycle and removes the listener on dispose", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    expect(source).toContain('document.addEventListener("visibilitychange", onVisibilityChange)');
    expect(source).toContain('document.removeEventListener("visibilitychange", onVisibilityChange)');
    expect(source).toMatch(/lastTime = performance\.now\(\);\s+lastFrameDeltaMs = 0;/);
  });

  it("keeps local coastline refinement on the existing visibility/cancellation owner (#154)", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    expect(source).toContain("const coastlineRefinementBuildGuard = new ParticleRefinementBuildGuard();");
    expect(source).toContain("coastlineRefinementBuildGuard.setVisible(false);");
    expect(source).toContain("coastlineRefinementBuildGuard.setVisible(true);");
    expect(source).toMatch(/requestedCoastlineCacheKey = null;\s+coastlineRefinementState = "paused";/);
    expect(source).toContain('`${qualityAtRequest}:10m:${localCell.id}`');
    expect(source).toContain('setDebugValue("coastlineLocalChunkCache", String(coastlineLocalChunkCache.size))');
    expect(source).toContain('setDebugValue("coastlineLocalVertices", String(activeCoastlineLocalVertices))');
  });

  it("allows full globe rotation", () => {
    expect(GLOBE_TILT_LIMIT_RADIANS).toBe(Number.POSITIVE_INFINITY);
    expect(clampGlobeTilt(Math.PI * 3)).toBe(Math.PI * 3);
    expect(clampGlobeTilt(-Math.PI * 3)).toBe(-Math.PI * 3);
    expect(clampGlobeTilt(0.18)).toBe(0.18);
  });

  it("auto-rotates only after idle time and ramps into the idle rate", () => {
    expect(getGlobeIdleRotationDelta(
      1,
      GLOBE_IDLE_RESUME_DELAY_MS - 1,
      false,
      false,
    )).toBe(0);
    expect(getGlobeIdleRotationDelta(
      1,
      GLOBE_IDLE_RESUME_DELAY_MS,
      true,
      false,
    )).toBe(0);
    expect(getGlobeIdleRotationDelta(
      1,
      GLOBE_IDLE_RESUME_DELAY_MS,
      false,
      true,
    )).toBe(0);
    expect(getGlobeIdleRotationDelta(
      0.05,
      GLOBE_IDLE_RESUME_DELAY_MS,
      false,
      false,
      true,
      0,
    )).toBe(0);
    expect(getGlobeIdleRotationDelta(
      0.05,
      GLOBE_IDLE_RESUME_DELAY_MS + GLOBE_IDLE_RELEASE_BLEND_MS,
      false,
      false,
      true,
      1,
    )).toBeCloseTo(0.05 * GLOBE_IDLE_ROTATION_RADIANS_PER_SECOND);
  });

  it("treats journey focus as a one-shot flight and releases idle rotation after arrival", () => {
    expect(isFocusFlightActive(true, false)).toBe(true);
    expect(isFocusFlightActive(false, true)).toBe(true);
    expect(isFocusFlightActive(false, false)).toBe(false);
    expect(isIdleRotationSuppressed(true, true, false)).toBe(true);
    expect(isIdleRotationSuppressed(true, false, true)).toBe(true);
    expect(isIdleRotationSuppressed(true, false, false)).toBe(false);
    expect(isIdleRotationSuppressed(false, false, false)).toBe(true);
  });

  it("holds focus, then blends upright recovery and longitude idle rotation", () => {
    expect(GLOBE_UPRIGHT_ROTATION_X).toBe(0);
    expect(GLOBE_IDLE_ALIGNMENT_SPEED).toBeCloseTo((Math.PI * 15) / 180);
    expect(GLOBE_IDLE_RELEASE_BLEND_MS).toBe(2_400);
    expect(getGlobeIdleAlignmentRotation(
      0.8,
      1 / 60,
      GLOBE_IDLE_RESUME_DELAY_MS - 1,
      false,
      false,
      0,
    )).toBe(0.8);

    const firstPhase = advanceGlobeIdleReleasePhase(
      0,
      0.05,
      GLOBE_IDLE_RESUME_DELAY_MS,
      false,
      false,
    );
    const resumedPhase = advanceGlobeIdleReleasePhase(
      firstPhase,
      5,
      GLOBE_IDLE_RESUME_DELAY_MS + 5_000,
      false,
      false,
    );
    expect(firstPhase).toBeCloseTo(50 / GLOBE_IDLE_RELEASE_BLEND_MS);
    expect(resumedPhase - firstPhase).toBeCloseTo(50 / GLOBE_IDLE_RELEASE_BLEND_MS);

    const earlyAligned = getGlobeIdleAlignmentRotation(
      0.8,
      0.05,
      GLOBE_IDLE_RESUME_DELAY_MS,
      false,
      false,
      firstPhase,
    );
    expect(earlyAligned).toBeLessThan(0.8);
    expect(earlyAligned).toBeGreaterThan(0.79);
    expect(getGlobeIdleRotationDelta(
      0.05,
      GLOBE_IDLE_RESUME_DELAY_MS,
      false,
      false,
      false,
      firstPhase,
    )).toBeGreaterThan(0);
    const lowFrameSteadyDelta = getGlobeIdleRotationDelta(
      0.15,
      GLOBE_IDLE_RESUME_DELAY_MS + GLOBE_IDLE_RELEASE_BLEND_MS,
      false,
      false,
      true,
      1,
    );
    expect(lowFrameSteadyDelta).toBeCloseTo(
      0.15 * GLOBE_IDLE_ROTATION_RADIANS_PER_SECOND,
    );

    const fullPhaseAligned = getGlobeIdleAlignmentRotation(
      0.8,
      0.05,
      GLOBE_IDLE_RESUME_DELAY_MS + GLOBE_IDLE_RELEASE_BLEND_MS,
      false,
      false,
      1,
    );
    const fullPhaseStep = 0.8 - fullPhaseAligned;
    expect(fullPhaseStep).toBeCloseTo(GLOBE_IDLE_ALIGNMENT_SPEED * 0.05);
    expect(isGlobeUpright(fullPhaseAligned)).toBe(false);
    expect(isGlobeUpright(0)).toBe(true);
    expect(isGlobeUpright(Math.PI * 2)).toBe(true);
  });

  it("anchors the journey connector to the card edge the layout uses", () => {
    const card = { left: 900, top: 200, right: 1200, bottom: 500 };
    expect(journeyConnectorAnchor(card, false)).toEqual({ x: 900, y: 350 });
    expect(journeyConnectorAnchor(card, true)).toEqual({ x: 1050, y: 200 });
  });

  it("draws an elbow that starts at the card and ends on the projected point", () => {
    const desktop = buildJourneyConnectorPath(
      { x: 900, y: 350 },
      { x: 500, y: 260 },
      false,
    );
    expect(desktop).toBe("M900 350H720V260H500");
    const compact = buildJourneyConnectorPath(
      { x: 200, y: 600 },
      { x: 320, y: 300 },
      true,
    );
    expect(compact).toBe("M200 600V465H320V300");
    // A nearly aligned pair would kink, so it stays a straight line.
    expect(buildJourneyConnectorPath({ x: 900, y: 350 }, { x: 500, y: 356 }, false))
      .toBe("M900 350L500 356");
  });

  it("shows no connector unless it can truthfully reach the point", () => {
    const scene = { width: 1440, height: 900 };
    const card = { left: 900, top: 200, right: 1200, bottom: 500 };
    expect(buildJourneyConnector({
      card,
      point: { x: 500, y: 260 },
      scene,
      compact: false,
    })).toBe("M900 350H720V260H500");
    // No card, no focus point, an off-scene projection, and a point that lands
    // inside the card all resolve to nothing rather than a stub.
    expect(buildJourneyConnector({ card: null, point: { x: 500, y: 260 }, scene, compact: false }))
      .toBe("");
    expect(buildJourneyConnector({ card, point: null, scene, compact: false }))
      .toBe("");
    expect(buildJourneyConnector({ card, point: { x: -4, y: 260 }, scene, compact: false }))
      .toBe("");
    expect(buildJourneyConnector({ card, point: { x: 500, y: 1200 }, scene, compact: false }))
      .toBe("");
    expect(buildJourneyConnector({ card, point: { x: 1000, y: 300 }, scene, compact: false }))
      .toBe("");
    expect(buildJourneyConnector({ card, point: { x: 896, y: 300 }, scene, compact: false }))
      .toBe("");
    expect(buildJourneyConnector({
      card,
      point: { x: Number.NaN, y: 260 },
      scene,
      compact: false,
    })).toBe("");
  });

  it("computes the real visible center from measured chrome instead of a magic offset", () => {
    expect(focusViewportCenter({ width: 1200, height: 800 })).toEqual({ x: 600, y: 400 });
    expect(focusViewportCenter(
      { width: 1200, height: 800 },
      {
        left: { left: 20, top: 140, right: 300, bottom: 700 },
        right: { left: 930, top: 180, right: 1180, bottom: 680 },
      },
    )).toEqual({ x: 615, y: 400 });
    expect(focusViewportCenter(
      { width: 390, height: 844 },
      {
        top: { left: 0, top: 0, right: 390, bottom: 62 },
        bottom: { left: 0, top: 650, right: 390, bottom: 844 },
      },
    )).toEqual({ x: 195, y: 356 });
  });

  it("samples lit-journey dim anchors fairly across routes and deduplicates places", () => {
    const routes = [
      {
        id: "journey-a",
        color: "#f4ce73",
        points: [
          { lat: 0, lon: 0, isStop: true },
          { lat: 10, lon: 10, isStop: true },
        ],
      },
      {
        id: "journey-b",
        color: "#76e3d0",
        points: [
          { lat: 20, lon: 20, isStop: true },
          { lat: 0, lon: 0, isStop: true },
        ],
      },
    ];
    const directions = collectJourneyDimDirections(routes, 3);
    expect(directions).toHaveLength(3);
    expect(directions.every((direction) => Math.abs(direction.length() - 1) < 0.00001)).toBe(true);
    // Round-robin means each journey contributes before route A's second stop.
    expect(directions[0].equals(directions[1])).toBe(false);
    expect(directions[2].equals(directions[0])).toBe(false);
    expect(collectJourneyDimDirections(routes, 1)).toHaveLength(1);
  });

  it("does not let future Rewind points dim ambient particles before reveal", () => {
    const routes = [{
      id: "journey-rewind",
      color: "#76e3d0",
      points: [
        { lat: 22, lon: 114, isStop: true },
        { lat: 31, lon: 121, isStop: true },
      ],
    }];
    const hiddenFuture = collectJourneyDimDirections(routes, 8, {
      points: new Map([
        ["journey-rewind:0", 1],
        ["journey-rewind:1", 0],
      ]),
    });
    expect(hiddenFuture).toHaveLength(1);
    expect(hiddenFuture[0].length()).toBeCloseTo(1);

    const partiallyRevealed = collectJourneyDimDirections(routes, 8, {
      points: new Map([
        ["journey-rewind:0", 1],
        ["journey-rewind:1", 0.4],
      ]),
    });
    expect(partiallyRevealed).toHaveLength(2);
    expect(partiallyRevealed[1].length()).toBeCloseTo(0.4);
  });

  it("holds the focused arrival for twenty seconds before release starts", () => {
    expect(GLOBE_IDLE_RESUME_DELAY_MS).toBe(20_000);
    expect(advanceGlobeIdleReleasePhase(0, 0.05, 19_999, false, false)).toBe(0);
    expect(advanceGlobeIdleReleasePhase(0, 0.05, 20_000, false, false)).toBeGreaterThan(0);
    expect(getGlobeIdleRotationDelta(0.05, 20_000, false, false, true, 0)).toBe(0);
  });

  it("keeps geographic context behind journey and personal signals", () => {
    expect(GLOBE_RENDER_ORDER.relief).toBeLessThan(GLOBE_RENDER_ORDER.particle);
    expect(GLOBE_RENDER_ORDER.particle).toBeLessThan(GLOBE_RENDER_ORDER.coastline);
    expect(GLOBE_RENDER_ORDER.coastline).toBeLessThan(GLOBE_RENDER_ORDER.signal);
    expect(GLOBE_RENDER_ORDER.signal).toBeLessThan(GLOBE_RENDER_ORDER.routeLine);
    expect(GLOBE_RENDER_ORDER.routeLine).toBeLessThan(GLOBE_RENDER_ORDER.routePoint);
    expect(GLOBE_RENDER_ORDER.routePoint).toBeLessThan(
      GLOBE_RENDER_ORDER.personalPoint,
    );
    expect(GLOBE_MODE_CONFIG.focusPoint.clusterOpacity).toBe(0);
    expect(GLOBE_MODE_CONFIG.archiveBurst.clusterOpacity).toBeGreaterThan(0);
  });

  it("only persists city anchors that remain inside the projected viewport", () => {
    expect(isProjectedPointInsideViewport(0, 0, 390, 844)).toBe(true);
    expect(isProjectedPointInsideViewport(390, 844, 390, 844)).toBe(true);
    expect(isProjectedPointInsideViewport(-0.1, 200, 390, 844)).toBe(false);
    expect(isProjectedPointInsideViewport(390.1, 200, 390, 844)).toBe(false);
    expect(isProjectedPointInsideViewport(100, 844.1, 390, 844)).toBe(false);
    expect(isProjectedPointInsideViewport(Number.NaN, 100, 390, 844)).toBe(false);
  });

  it("matches full camera projection with a precomputed local clip viewport", () => {
    const camera = new PerspectiveCamera(38, 16 / 9, 0.1, 100);
    camera.position.set(0, 0, 5.4);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    const globe = new Group();
    globe.position.set(0.18, -0.12, 0);
    globe.rotation.set(0.2, -0.7, 0);
    globe.scale.setScalar(2.4);
    globe.updateWorldMatrix(true, false);

    const clip = new Matrix4()
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(globe.matrixWorld);
    const samples = [
      new Vector3(0, 0, 1.46),
      new Vector3(1.46, 0, 0),
      new Vector3(-1.46, 0, 0),
      new Vector3(0, 1.46, 0),
      new Vector3(0, -1.46, 0),
      new Vector3(0, 0, -1.46),
    ];

    for (const point of samples) {
      const projected = point.clone().applyMatrix4(globe.matrixWorld).project(camera);
      const expected = Number.isFinite(projected.x)
        && Number.isFinite(projected.y)
        && Number.isFinite(projected.z)
        && projected.x >= -1
        && projected.x <= 1
        && projected.y >= -1
        && projected.y <= 1
        && projected.z >= -1
        && projected.z <= 1;
      expect(isLocalPointInsideClipViewport(
        clip.elements,
        point.x,
        point.y,
        point.z,
      )).toBe(expected);
    }
  });

  it("keeps every journey neutral until one route is selected", () => {
    expect(getJourneyRouteVisualState("journey-a", null)).toBe("is-idle");
    expect(getJourneyRouteVisualState("journey-a", "journey-a")).toBe("is-active");
    expect(getJourneyRouteVisualState("journey-b", "journey-a")).toBe("is-muted");
  });

  it("publishes identity on rendered Route Point markers without publishing a second coordinate state", () => {
    const source = readFileSync(new URL("./ParticleEarthScene.tsx", import.meta.url), "utf8");
    const markerStart = source.indexOf("element.dataset.journeyRoute = route.id;");
    const markerBlock = source.slice(markerStart, markerStart + 260);
    expect(markerStart).toBeGreaterThan(0);
    expect(markerBlock).toContain("element.dataset.routePointId = point.id");
    expect(markerBlock).not.toContain("anchorX");
    expect(markerBlock).not.toContain("anchorY");
  });

  it("hides vector route geometry occluded by the globe", () => {
    const camera = new Vector3(0, 0, 5.4);
    expect(isSphericalPointVisible(camera, new Vector3(0, 0, 1.445))).toBe(true);
    expect(isSphericalPointVisible(camera, new Vector3(0, 0, -1.445))).toBe(false);
  });

  it("projects connected route segments and breaks paths across hidden spans", () => {
    const samples = {
      directions: new Float32Array([
        0, 0, 1, 1, 0, 0,
        1, 0, 0, -1, 0, 0,
        0, 1, 0, 0, 0, -1,
      ]),
      lifts: new Float32Array([0, 0, 0, 0, 0, 0]),
    };
    const path = buildProjectedRoutePath(
      samples,
      (x, y, _z, target) => {
        target.x = x * 10;
        target.y = y * 10;
        return x >= 0 && y >= 0;
      },
      { radius: 1, liftScale: 0 },
    );
    // The middle segment leaves the visible half, so it is clipped at the
    // crossing instead of joining the two visible spans.
    expect(path.d.startsWith("M0.0 0.0L10.0 0.0")).toBe(true);
    expect(path.d.endsWith("M0.0 10.0L0.0 0.0")).toBe(true);
    expect(path.start).toEqual({ x: 0, y: 0 });
    expect(path.end).toEqual({ x: 0, y: 0 });
  });

  it("projects the continuous route and rewinding legs in one pass across the horizon", () => {
    const points = [-90, -60, 5, 80, 50, -45, -130].map((lon, lat) => ({ lat, lon }));
    const camera = new Vector3(0, 0, 5.4);
    const world = { radius: ROUTE_ANCHOR_RADIUS, liftScale: 0 };
    let projections = 0;
    const project = (x: number, y: number, z: number, target: { x: number; y: number }) => {
      projections += 1;
      if (!isSphericalPointVisible(camera, new Vector3(x, y, z))) return false;
      target.x = 400 + x * 100;
      target.y = 400 - y * 100;
      return true;
    };
    const angle = Math.PI / 96;
    const whole = buildProjectedRoutePath(buildRouteArcSamples(points, angle), project, world);
    expect(whole.d.match(/M/g)).toHaveLength(2);
    const legs = buildRouteArcLegSamples(points, angle);
    projections = 0;
    const standalone = legs.map((leg) => buildProjectedRoutePath(leg, project, world));
    const legProjections = projections;

    projections = 0;
    const stroke = { d: "", end: null };
    const rewind = legs.map((leg) => buildProjectedRoutePath(leg, project, world, stroke));
    expect(projections).toBe(legProjections);
    expect(stroke.d).toBe(whole.d);
    expect(rewind).toEqual(standalone);
  });

  it("resolves stored lift with the frame's lift strength (#193)", () => {
    const samples = {
      directions: new Float32Array([0, 0, 1, 0, 0, 1]),
      lifts: new Float32Array([0, 0.25]),
    };
    const radii: number[] = [];
    const project = (world: { radius: number; liftScale: number }) => {
      buildProjectedRoutePath(
        samples,
        (x, y, z, target) => {
          radii.push(Math.hypot(x, y, z));
          target.x = 0;
          target.y = 0;
          return true;
        },
        world,
      );
    };
    project({ radius: 1.46, liftScale: 1 });
    project({ radius: 1.46, liftScale: 0 });
    // Endpoint radius never moves; only the lifted interior vertex responds.
    expect(radii[0]).toBeCloseTo(1.46, 6);
    expect(radii[1]).toBeCloseTo(1.46 * 1.25, 6);
    expect(radii[2]).toBeCloseTo(1.46, 6);
    expect(radii[3]).toBeCloseTo(1.46, 6);
  });

  it("clips a route into the horizon instead of dropping the endpoint (#193)", () => {
    const camera = new Vector3(0, 0, 5.4);
    const anchor = routePointAnchor(0, -90);
    // A leg that runs from the camera-facing surface anchor around the globe
    // until the far vertices fall behind the limb.
    const samples = buildRouteArcSamples(
      [{ lat: 0, lon: -90 }, { lat: 0, lon: 80 }],
      Math.PI / 96,
      8192,
    );
    const project = (x: number, y: number, z: number, target: { x: number; y: number }) => {
      if (!isSphericalPointVisible(camera, new Vector3(x, y, z))) return false;
      target.x = 400 + x * 100;
      target.y = 400 - y * 100;
      return true;
    };
    const path = buildProjectedRoutePath(
      samples,
      project,
      { radius: ROUTE_ANCHOR_RADIUS, liftScale: 1 },
    );
    const marker = { x: 0, y: 0 };
    expect(project(anchor.x, anchor.y, anchor.z, marker)).toBe(true);
    // The visible Route Point keeps its line: the path starts on the marker.
    expect(path.start).not.toBe(null);
    expect(
      Math.hypot(path.start!.x - marker.x, path.start!.y - marker.y),
    ).toBeLessThan(0.01);
    // The far end is behind the globe, so the line stops at the horizon.
    expect(path.end).toBe(null);
    expect(path.d.startsWith(`M${marker.x.toFixed(1)} ${marker.y.toFixed(1)}`)).toBe(true);
  });

  // #196: a Route Point now sits ON the occluding surface instead of a shell
  // above it, so the straight chord between two zero-lift vertices is a secant
  // that dips inside the globe. These two cases pin the clip walk to the arc
  // the route actually occupies.
  describe("#196 horizon clipping of surface-level route geometry", () => {
    const camera = new Vector3(0, 0, 5.4);
    // Where the surface turns away from the camera. Everything at a greater
    // polar angle than this is behind the limb.
    const limbAngle = Math.acos(GLOBE_SURFACE_RADIUS / camera.z);
    // Screen units per world unit. buildProjectedRoutePath rounds path
    // coordinates to 0.1, so the probe has to be projected large enough for
    // that rounding not to swallow the effect being measured.
    const scale = 1000;

    /**
     * One flat segment in the y = 0 plane, from `startAngle` to `endAngle`
     * measured from the camera axis. The projection is deliberately the
     * identity on (x, z) so a path coordinate can be read straight back as a
     * world position and its radius and polar angle recovered.
     */
    function clipFlatSegment(startAngle: number, endAngle: number) {
      const samples = {
        directions: new Float32Array([
          Math.sin(startAngle), 0, Math.cos(startAngle),
          Math.sin(endAngle), 0, Math.cos(endAngle),
        ]),
        lifts: new Float32Array([0, 0]),
      };
      const path = buildProjectedRoutePath(
        samples,
        (x, y, z, target) => {
          if (!isSphericalPointVisible(camera, new Vector3(x, y, z))) return false;
          target.x = x * scale;
          target.y = z * scale;
          return true;
        },
        { radius: ROUTE_ANCHOR_RADIUS, liftScale: 1 },
      );
      const points = [...path.d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(
        ([, x, z]) => ({ x: Number(x) / scale, z: Number(z) / scale }),
      );
      return { path, points };
    }

    it("ends the clipped line on the surface at the limb, not inside the globe", () => {
      const { path, points } = clipFlatSegment(limbAngle - 0.25, limbAngle + 0.25);
      expect(path.d).not.toBe("");
      const crossing = points[points.length - 1];
      // On the chord the crossing landed at radius ~1.347 and ~0.47 degrees
      // past the limb, i.e. the line was drawn into the globe's silhouette.
      expect(Math.hypot(crossing.x, crossing.z)).toBeCloseTo(ROUTE_ANCHOR_RADIUS, 3);
      expect(Math.atan2(crossing.x, crossing.z)).toBeLessThanOrEqual(limbAngle + 1e-6);
    });

    it("still draws a segment whose visible part is a fraction of a percent", () => {
      // Visible for ~0.2% of its length: below the 2^-8 the previous eight
      // bisection steps could resolve, so the whole segment used to vanish.
      const startAngle = limbAngle - 0.0004;
      const { path, points } = clipFlatSegment(startAngle, limbAngle + 0.2);
      expect(path.d).not.toBe("");
      // Path coordinates are rounded to 0.1 screen units, i.e. 1e-4 of a world
      // unit at this scale, so the endpoint is pinned no tighter than that.
      expect(points[0].x).toBeCloseTo(ROUTE_ANCHOR_RADIUS * Math.sin(startAngle), 3);
      expect(points[0].z).toBeCloseTo(ROUTE_ANCHOR_RADIUS * Math.cos(startAngle), 3);
    });
  });

  it("keeps route labels bounded while preserving the first and last stops", () => {
    const stops = Array.from({ length: 10 }, (_, index) => ({
      isStop: true,
      label: `Stop ${index}`,
    }));
    expect(selectRouteLabelPointIndexes(stops)).toEqual([0, 2, 4, 5, 7, 9]);
    expect(selectRouteLabelPointIndexes(stops, MAX_RENDERED_MOBILE_ROUTE_LABELS))
      .toEqual([0, 5, 9]);
    expect(selectRouteLabelPointIndexes([
      { isStop: false, label: "Single place" },
    ])).toEqual([0]);
    expect(selectRouteLabelPointIndexes([
      { isStop: true, label: "" },
    ])).toEqual([]);
    expect(MAX_RENDERED_ROUTE_LABELS).toBe(6);
  });

  it("prepares a wider bounded label pool than it renders (#374)", () => {
    // Attention moves without rebuilding the route layer, so every stop of a
    // normal Journey must already own a label element while the rendered budget
    // stays at `resolveRouteLabelLimit(...)`.
    const stops = Array.from({ length: 10 }, (_, index) => ({
      isStop: true,
      label: `Stop ${index}`,
    }));
    expect(selectRouteLabelPointIndexes(stops, MAX_ROUTE_LABEL_CANDIDATES))
      .toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(MAX_ROUTE_LABEL_CANDIDATES).toBeGreaterThan(MAX_RENDERED_ROUTE_LABELS);
    expect(resolveRouteLabelLimit(false)).toBe(MAX_RENDERED_ROUTE_LABELS);
    expect(resolveRouteLabelLimit(true)).toBe(MAX_RENDERED_MOBILE_ROUTE_LABELS);
  });

  it("disposes geometry, material, and mapped textures", () => {
    const root = new Group();
    const geometry = new BufferGeometry();
    const texture = new Texture();
    const material = new MeshBasicMaterial({ map: texture });
    const geometryDispose = vi.spyOn(geometry, "dispose");
    const materialDispose = vi.spyOn(material, "dispose");
    const textureDispose = vi.spyOn(texture, "dispose");
    root.add(new Mesh(geometry, material));

    disposeSceneGraph(root);

    expect(geometryDispose).toHaveBeenCalledOnce();
    expect(materialDispose).toHaveBeenCalledOnce();
    expect(textureDispose).toHaveBeenCalledOnce();
  });

  it("keeps complete recent routes inside the route and point budgets", () => {
    const routes = Array.from(
      { length: MAX_RENDERED_JOURNEYS + 2 },
      (_, index) => ({
        id: String(index),
        color: "#f4ce73",
        points: Array.from({ length: 8 }, (_, pointIndex) => ({
          lat: pointIndex,
          lon: pointIndex,
          isStop: pointIndex === 0,
        })),
      }),
    );
    const visible = selectRenderableJourneyRoutes(routes);
    expect(visible.length).toBeLessThanOrEqual(MAX_RENDERED_JOURNEYS);
    expect(
      visible.reduce((total, route) => total + route.points.length, 0),
    ).toBeLessThanOrEqual(MAX_RENDERED_ROUTE_POINTS);
    expect(visible.at(-1)?.id).toBe(String(routes.length - 1));
    expect(QUALITY_PROFILE.low.maxDpr).toBe(1);
  });
});

describe("#194 compact mobile layout is injected, never inferred", () => {
  // The globe overlays used to read `window.innerWidth <= 760` themselves, so a
  // 932x430 coarse-pointer phone was Mobile V2 in the shell and desktop in the
  // scene. These cases pin the two layout helpers to the injected boolean and
  // set a desktop-width global to prove the global is not consulted.
  const desktopViewport = <T,>(run: () => T) => {
    const original = globalThis.innerWidth;
    Object.defineProperty(globalThis, "innerWidth", {
      configurable: true,
      value: 1440,
      writable: true,
    });
    try {
      return run();
    } finally {
      Object.defineProperty(globalThis, "innerWidth", {
        configurable: true,
        value: original,
        writable: true,
      });
    }
  };

  const host = { width: 932, height: 430 };

  it("caps route labels from the injected flag while the viewport reads desktop", () => {
    expect(desktopViewport(() => resolveRouteLabelLimit(true)))
      .toBe(MAX_RENDERED_MOBILE_ROUTE_LABELS);
    expect(desktopViewport(() => resolveRouteLabelLimit(false)))
      .toBe(MAX_RENDERED_ROUTE_LABELS);
  });

  it("takes the compact header inset from the injected flag, not the viewport", () => {
    const compact = desktopViewport(() => resolveRouteLabelSafeArea({
      host,
      headerBottom: null,
      card: null,
      compactMobileLayout: true,
    }));
    const roomy = desktopViewport(() => resolveRouteLabelSafeArea({
      host,
      headerBottom: null,
      card: null,
      compactMobileLayout: false,
    }));
    expect(compact.top).toBe(62);
    expect(roomy.top).toBe(74);
    expect(compact.right).toBe(host.width - 16);
    expect(compact.bottom).toBe(host.height - 18);
  });

  it("measures the header when one is present, in host-relative pixels", () => {
    const safeArea = resolveRouteLabelSafeArea({
      host,
      headerBottom: 90,
      card: null,
      compactMobileLayout: true,
    });
    expect(safeArea.top).toBe(100);
    expect(resolveRouteLabelSafeArea({
      host,
      headerBottom: -40,
      card: null,
      compactMobileLayout: false,
    }).top).toBe(16);
  });

  it("yields the bottom edge to the active card when compact", () => {
    const safeArea = desktopViewport(() => resolveRouteLabelSafeArea({
      host,
      headerBottom: null,
      card: { left: 0, top: 260, right: host.width, bottom: host.height },
      compactMobileLayout: true,
    }));
    expect(safeArea.bottom).toBe(244);
    expect(safeArea.right).toBe(host.width - 16);
  });

  it("yields the right edge to the active card when not compact", () => {
    const safeArea = resolveRouteLabelSafeArea({
      host,
      headerBottom: null,
      card: { left: 600, top: 0, right: host.width, bottom: host.height },
      compactMobileLayout: false,
    });
    expect(safeArea.right).toBe(582);
    expect(safeArea.bottom).toBe(host.height - 18);
  });

  it("keeps the full host box when the card does not overlap it", () => {
    const safeArea = resolveRouteLabelSafeArea({
      host,
      headerBottom: null,
      card: { left: host.width + 20, top: 40, right: host.width + 300, bottom: 200 },
      compactMobileLayout: true,
    });
    expect(safeArea.bottom).toBe(host.height - 18);
    expect(safeArea.right).toBe(host.width - 16);
  });
});

describe("#219 the focus signal shares the Route Point anchor", () => {
  // qa-p-17 of the qa-route-southwest fixture in src/preview/qaEntry.tsx: the Route Point
  // scripts/qa-route-anchoring.mjs frames the focus signal on.
  const lasVegas = { lat: 36.1699, lon: -115.1398 };
  const fallback = { lat: 34.0522, lon: -118.2437 };

  it("places a focused Route Point on ROUTE_ANCHOR_RADIUS, not a radius of its own", () => {
    const focus = focusSignalAnchor(lasVegas, fallback);
    expect(focus.length()).toBeCloseTo(ROUTE_ANCHOR_RADIUS, 12);
    // The focus layer and the route layer resolve the same Route Point to the
    // same world position, so one geographic object is drawn once, not twice.
    expect(focus.distanceTo(routePointAnchor(lasVegas.lat, lasVegas.lon))).toBe(0);
  });

  it("puts the fallback on the same anchor when no Route Point is focused", () => {
    for (const point of [null, undefined]) {
      const focus = focusSignalAnchor(point, fallback);
      expect(focus.length()).toBeCloseTo(ROUTE_ANCHOR_RADIUS, 12);
      expect(focus.distanceTo(routePointAnchor(fallback.lat, fallback.lon))).toBe(0);
    }
  });

  it("leaves no focus radius literal behind in the scene", () => {
    // focusSignalAnchor cannot cover the pointRadius parameter defaults of
    // projectFocusPointForRotation and solveFocusRotationForViewport, so the
    // superseded 1.45 is asserted gone from the whole module instead.
    const source = readFileSync(
      new URL("./ParticleEarthScene.tsx", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/\b1\.45\b/);
    // Place labels agreed with the route layer only because they repeated the
    // same number; they now name the constant, so no Route Point radius in the
    // module is a literal that could silently drift from ROUTE_ANCHOR_RADIUS.
    expect(source).not.toMatch(/\b1\.46\b/);
    expect(source.match(/pointRadius = ROUTE_ANCHOR_RADIUS,/g)).toHaveLength(2);
  });

  it("keeps the personal focus signal on the canonical radius and biases only its material (#240)", () => {
    const source = readFileSync(
      new URL("./ParticleEarthScene.tsx", import.meta.url),
      "utf8",
    );
    expect(source).not.toContain("PERSONAL_SIGNAL_RENDER_LIFT");
    expect(source).not.toContain("multiplyScalar(PERSONAL_SIGNAL");
    expect(source.match(/clipDepthBias:/g)).toHaveLength(1);
    expect(source).toMatch(/const personalMaterial = createParticleEarthMaterial\(\{[\s\S]*?clipDepthBias: PERSONAL_SIGNAL_CLIP_DEPTH_BIAS,/);
    for (const materialName of ["clusterMaterial", "cyanClusterMaterial", "shellMaterial", "haloMaterial"]) {
      const start = source.indexOf(`const ${materialName} = createParticleEarthMaterial({`);
      expect(start).toBeGreaterThan(-1);
      expect(source.slice(start, source.indexOf("});", start) + 3)).not.toContain("clipDepthBias");
    }
    expect(source).toContain("host.dataset.focusSignalRadius = GLOBE_SURFACE_RADIUS.toFixed(3)");
    expect(source).toContain("host.dataset.geographicSurfaceRadius = GLOBE_SURFACE_RADIUS.toFixed(3)");
    expect(GLOBE_SURFACE_RADIUS.toFixed(3)).toBe("1.390");
  });

  it("keeps the coastline above the surface with depth, not with radius (#237)", () => {
    // The coastline shares the surface radius now, so what makes it READ above
    // the particle body has to be a render policy. It is drawn after the
    // particles and before every journey signal...
    expect(GLOBE_RENDER_ORDER.particle).toBeLessThan(GLOBE_RENDER_ORDER.coastline);
    expect(GLOBE_RENDER_ORDER.coastline).toBeLessThan(GLOBE_RENDER_ORDER.signal);

    // ...and it still depth-tests against the surface sphere, so the far side of
    // the planet stays hidden. It never WRITES depth, which is why no bias
    // magnitude can let it occlude a route line or a marker.
    const material = createCoastlineMaterial();
    expect(material.depthTest).toBe(COASTLINE_DEPTH_POLICY.depthTest);
    expect(material.depthTest).toBe(true);
    expect(material.depthWrite).toBe(COASTLINE_DEPTH_POLICY.depthWrite);
    expect(material.depthWrite).toBe(false);
    expect(material.transparent).toBe(true);
    // Cloning drops onBeforeCompile, so every LOD must be built by the factory.
    expect(material.onBeforeCompile).toBe(applyCoastlineDepthBias);
    const cloned = material.clone();
    expect(cloned.onBeforeCompile).not.toBe(applyCoastlineDepthBias);
    const source = readFileSync(
      new URL("./ParticleEarthScene.tsx", import.meta.url),
      "utf8",
    );
    expect(source.match(/createCoastlineMaterial\(\)/g)).toHaveLength(4);
    expect(source).not.toMatch(/coastlineMaterial\.clone\(\)/);

    // The bias clears the worst gap between the analytic sphere the coastline
    // sits on and the inscribed mesh that occludes it, with margin.
    expect(SURFACE_TESSELLATION_SAGITTA).toBeGreaterThan(0);
    expect(SURFACE_TESSELLATION_SAGITTA).toBeLessThan(0.003);
    expect(COASTLINE_DEPTH_POLICY.ndcDepthBias).toBeGreaterThan(0);
    expect(COASTLINE_DEPTH_POLICY.ndcDepthBias).toBeLessThan(0.01);

    // The patch may move clip Z and nothing else: the projected screen position
    // of a coastline vertex has to stay the position the shared frame computes
    // for the same latitude/longitude.
    expect(COASTLINE_DEPTH_BIAS_CHUNK).toContain("gl_Position.z -=");
    expect(COASTLINE_DEPTH_BIAS_CHUNK).not.toMatch(/gl_Position\.(x|y|w)\s*[-+*\/]?=/);
    expect(COASTLINE_DEPTH_BIAS_CHUNK).toContain("coastlineFacing");
    const shader = { vertexShader: "void main() { #include <fog_vertex> }" };
    applyCoastlineDepthBias(shader);
    expect(shader.vertexShader).toContain("#include <fog_vertex>");
    expect(shader.vertexShader).toContain(COASTLINE_DEPTH_BIAS_CHUNK);
  });

  it("keeps every coastline path on the geographic surface radius (#237)", async () => {
    const source = readFileSync(
      new URL("./ParticleEarthScene.tsx", import.meta.url),
      "utf8",
    );
    // The two surviving 1.405 literals are the decorative archive shell and its
    // cluster jitter - nothing reads a latitude/longitude off either, so they
    // are not geographic reference layers and deliberately keep their radii.
    const shells = source.match(/\b1\.405\b/g) ?? [];
    expect(shells).toHaveLength(2);
    expect(source).toMatch(/shellPositions\[index\] \*= 1\.405;/);
    expect(source).toMatch(/const radius = 1\.405 \+ \(\(index \* 31\) % 17\) \* 0\.002;/);
    const { assets, manifest } = await buildEarthData(fileURLToPath(new URL("../..", import.meta.url)));
    for (const path of new Set(Object.values(manifest.coastline))) {
      const positions = assets.get(path)?.source;
      if (!positions?.length) throw new Error(`Missing coastline asset: ${path}`);
      expect(positions.length % 12).toBe(0);
      let largestRadiusError = 0;
      for (let offset = 0; offset < positions.length; offset += 12) {
        const radius = Math.hypot(
          positions.readFloatLE(offset),
          positions.readFloatLE(offset + 4),
          positions.readFloatLE(offset + 8),
        );
        largestRadiusError = Math.max(largestRadiusError, Math.abs(radius - GEOGRAPHIC_SURFACE_RADIUS));
      }
      expect(largestRadiusError).toBeLessThan(2e-7);
    }

    // The decorative layers named out of scope by #237 keep their own scales.
    expect(source).toMatch(/wire\.scale\.setScalar\(1\.006\);/);
    expect(source).toMatch(/reliefSupport\.scale\.setScalar\(1\.0015\);/);

    // One projection authority: the only surviving direct camera projection is
    // the globe interaction centre, which is drag math rather than a
    // geographic anchor.
    const projections = source.match(/\.project\(camera\)/g) ?? [];
    expect(projections).toHaveLength(1);
    expect(source).toMatch(/interactionWorldCenter\.copy\(globe\.position\)\.project\(camera\);/);
  });
});

// #242: the sawtooth is an INTERIOR defect. Exact endpoints and a shared
// projection say nothing about whether the curve between two Route Points is
// drawn faithfully, so these cases grade the interior: one evaluator behind
// both consumers, and a bounded screen-space error against the curve the
// geometry stands for.
describe("#242 route curve fidelity", () => {
  const camera = new Vector3(0, 0, 5.4);
  const SEGMENT_ANGLE = Math.PI / 96;
  const scale = 900;

  /**
   * A synthetic evenly spaced chain of ~0.5 degree legs - the local multi-stop
   * shape the issue reports as a row of steep takeoffs. Every fixture here
   * sits on the camera-facing hemisphere so a path is one unbroken fragment;
   * occlusion has its own case at the end.
   */
  const shortLegRoute = Array.from({ length: 7 }, (_, index) => ({
    lat: 34 + index * 0.3,
    lon: -118 + index * 0.4,
  }));
  /** Short, regional and intercontinental legs in one route. */
  const mixedRoute = [
    { lat: 34.0522, lon: -118.2437 },
    { lat: 37.8651, lon: -119.5383 },
    { lat: 36.1699, lon: -115.1398 },
    { lat: 19.4326, lon: -99.1332 },
    { lat: -12.0464, lon: -77.0428 },
  ];

  /** The projector both the drawn path and its reference are measured through. */
  function project(x: number, y: number, z: number, target: { x: number; y: number }) {
    if (!isSphericalPointVisible(camera, new Vector3(x, y, z))) return false;
    target.x = 640 + x * scale;
    target.y = 400 - y * scale;
    return true;
  }

  /** Screen points of each drawn fragment of a path, fragment by fragment. */
  function readFragments(d: string) {
    const fragments: Array<Array<{ x: number; y: number }>> = [];
    for (const command of d.match(/[ML]-?[\d.]+ -?[\d.]+/g) ?? []) {
      const [x, y] = command.slice(1).split(" ").map(Number);
      if (command.startsWith("M") || fragments.length === 0) fragments.push([]);
      fragments[fragments.length - 1].push({ x, y });
    }
    return fragments;
  }

  function distanceToSegment(
    point: { x: number; y: number },
    a: { x: number; y: number },
    b: { x: number; y: number },
  ) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = (dx * dx) + (dy * dy);
    if (lengthSquared === 0) return Math.hypot(point.x - a.x, point.y - a.y);
    const t = Math.min(1, Math.max(
      0,
      (((point.x - a.x) * dx) + ((point.y - a.y) * dy)) / lengthSquared,
    ));
    return Math.hypot(point.x - a.x - (t * dx), point.y - a.y - (t * dy));
  }

  function drawPath(points: typeof mixedRoute, segmentAngle: number, budget: number, liftScale: number) {
    return buildProjectedRoutePath(
      buildRouteArcSamples(points, segmentAngle, budget),
      project,
      { radius: ROUTE_ANCHOR_RADIUS, liftScale },
    );
  }

  /**
   * Worst screen distance from a high-resolution sampling of the SAME great
   * circle to the polyline actually drawn. The reference comes from the same
   * builder at a far finer segment angle, so it is that curve at a density the
   * drawn path is graded against, not a second model of it. Both are in curve
   * order, so the search walks forward with a window instead of comparing
   * every reference sample against every drawn segment.
   */
  function referenceErrorPx(points: typeof mixedRoute, liftScale: number) {
    const drawn = readFragments(drawPath(
      points,
      SEGMENT_ANGLE,
      MAX_RENDERED_ROUTE_LINE_VERTICES,
      liftScale,
    ).d);
    const reference = readFragments(drawPath(
      points,
      Math.PI / 4000,
      1_000_000,
      liftScale,
    ).d);
    // Both fixtures are fully visible, so each is a single fragment; a broken
    // one would make this metric meaningless rather than merely lenient.
    expect(drawn).toHaveLength(1);
    expect(reference).toHaveLength(1);
    const polyline = drawn[0];
    expect(polyline.length).toBeGreaterThan(2);

    let worst = 0;
    let cursor = 1;
    for (const sample of reference[0]) {
      let nearest = Number.POSITIVE_INFINITY;
      let nearestIndex = cursor;
      const from = Math.max(1, cursor - 8);
      const to = Math.min(polyline.length - 1, cursor + 8);
      for (let index = from; index <= to; index += 1) {
        const distance = distanceToSegment(
          sample,
          polyline[index - 1],
          polyline[index],
        );
        if (distance < nearest) {
          nearest = distance;
          nearestIndex = index;
        }
      }
      cursor = nearestIndex;
      worst = Math.max(worst, nearest);
    }
    return worst;
  }

  it("shares the line-vertex pool across every visible route (#242 review)", () => {
    // One route may not starve the rest. A curvature-aware count asks for
    // several times the vertices the old angular rule did, so spending the
    // pool front to back would leave later Journeys as single-segment traces.
    const routes = 8;
    let spent = 0;
    const shares = [];
    for (let index = 0; index < routes; index += 1) {
      const share = resolveRouteVertexShare(spent, routes - index);
      shares.push(share);
      // Each route asks for its whole share, the worst case for the ones after.
      spent += share;
    }
    expect(shares).toHaveLength(routes);
    expect(spent).toBeLessThanOrEqual(MAX_RENDERED_ROUTE_LINE_VERTICES);
    // Nobody is starved, and the last route is not left with a stub.
    for (const share of shares) {
      expect(share).toBeGreaterThan(MAX_RENDERED_ROUTE_LINE_VERTICES / (routes * 2));
    }

    // A frugal route leaves its surplus to the ones after it.
    expect(resolveRouteVertexShare(0, 4)).toBe(MAX_RENDERED_ROUTE_LINE_VERTICES / 4);
    expect(resolveRouteVertexShare(64, 3))
      .toBeGreaterThan(resolveRouteVertexShare(0, 4));

    // A pool already spent yields no budget rather than a negative one, and a
    // single route may still take all of it.
    expect(resolveRouteVertexShare(MAX_RENDERED_ROUTE_LINE_VERTICES, 3)).toBe(0);
    expect(resolveRouteVertexShare(MAX_RENDERED_ROUTE_LINE_VERTICES + 500, 2)).toBe(0);
    expect(resolveRouteVertexShare(0, 1)).toBe(MAX_RENDERED_ROUTE_LINE_VERTICES);
    expect(resolveRouteVertexShare(0, 0)).toBe(MAX_RENDERED_ROUTE_LINE_VERTICES);

    // #242 review: an equal share is a different unfairness when one route
    // needs more than a share just to pass through its own Route Points. A
    // route's topology floor is reserved, never competed for.
    const bigRouteFloor = 400 * 2;
    expect(resolveRouteVertexShare(0, 64, bigRouteFloor, 0)).toBe(bigRouteFloor);
    // And the floors still owed to later routes are held back, so an early
    // route's fair share cannot eat the minimum a later one needs.
    const owedToOthers = 300 * 2;
    expect(resolveRouteVertexShare(0, 2, 0, owedToOthers))
      .toBe((MAX_RENDERED_ROUTE_LINE_VERTICES - owedToOthers) / 2);
    expect(
      resolveRouteVertexShare(0, 2, 0, owedToOthers) + owedToOthers,
    ).toBeLessThanOrEqual(MAX_RENDERED_ROUTE_LINE_VERTICES);
    // The floor is honoured only as far as the pool actually reaches.
    expect(resolveRouteVertexShare(
      MAX_RENDERED_ROUTE_LINE_VERTICES - 10,
      1,
      bigRouteFloor,
      0,
    )).toBe(10);

    // The rendered point cap keeps every floor affordable at once: even the
    // largest legal set of routes needs far less than the pool to keep all of
    // its topology.
    expect((MAX_RENDERED_ROUTE_POINTS - 1) * 2)
      .toBeLessThan(MAX_RENDERED_ROUTE_LINE_VERTICES);
  });

  it("draws the whole route and its rewind legs from one evaluator", () => {
    for (const points of [shortLegRoute, mixedRoute]) {
      const whole = buildRouteArcSamples(
        points,
        SEGMENT_ANGLE,
        MAX_RENDERED_ROUTE_LINE_VERTICES,
      );
      const legs = buildRouteArcLegSamples(
        points,
        SEGMENT_ANGLE,
        MAX_RENDERED_ROUTE_LINE_VERTICES,
      );
      expect(legs).toHaveLength(points.length - 1);
      expect(routeArcVertexCount(whole))
        .toBeLessThanOrEqual(MAX_RENDERED_ROUTE_LINE_VERTICES);

      // Each leg is the corresponding SPAN of the whole-route samples, vertex
      // for vertex. Before #242 the two carried different vertex budgets from
      // the same points, so the static stroke and the leg that redraws it
      // could disagree and double a bright peak where they did.
      let offset = 0;
      let legVertices = 0;
      for (const leg of legs) {
        const count = routeArcVertexCount(leg);
        legVertices += count;
        for (let vertex = 0; vertex < count; vertex += 1) {
          expect(leg.lifts[vertex]).toBeCloseTo(whole.lifts[offset + vertex], 6);
          for (let axis = 0; axis < 3; axis += 1) {
            expect(leg.directions[(vertex * 3) + axis]).toBeCloseTo(
              whole.directions[((offset + vertex) * 3) + axis],
              6,
            );
          }
        }
        offset += count;
      }
      expect(legVertices).toBe(routeArcVertexCount(whole));
      expect(legVertices).toBeLessThanOrEqual(MAX_RENDERED_ROUTE_LINE_VERTICES);
    }
  });

  it("stays within a CSS pixel of the curve it stands for", () => {
    expect(referenceErrorPx(shortLegRoute, 0)).toBeLessThanOrEqual(1);
    expect(referenceErrorPx(mixedRoute, 0)).toBeLessThanOrEqual(1);
  });

  it("holds that tolerance for a dense route inside the vertex budget", () => {
    // 60 Route Points around a small circle: many more legs than a front-to-
    // back build could pay for, so the old build returned early and dropped
    // the tail of the route - and with it the Route Points on it.
    const dense = Array.from({ length: 60 }, (_, index) => ({
      lat: 10 + (6 * Math.sin((index / 60) * Math.PI * 2)),
      lon: -90 + (6 * Math.cos((index / 60) * Math.PI * 2)),
    }));
    const samples = buildRouteArcSamples(
      dense,
      SEGMENT_ANGLE,
      MAX_RENDERED_ROUTE_LINE_VERTICES,
    );
    expect(routeArcVertexCount(samples))
      .toBeLessThanOrEqual(MAX_RENDERED_ROUTE_LINE_VERTICES);
    // Every stored Route Point still appears in the sampled route.
    for (const point of dense) {
      const anchor = routePointAnchor(point.lat, point.lon);
      let nearest = Number.POSITIVE_INFINITY;
      for (let vertex = 0; vertex < routeArcVertexCount(samples); vertex += 1) {
        const offset = vertex * 3;
        const lift = 1 + samples.lifts[vertex];
        nearest = Math.min(nearest, anchor.distanceTo(new Vector3(
          samples.directions[offset] * ROUTE_ANCHOR_RADIUS * lift,
          samples.directions[offset + 1] * ROUTE_ANCHOR_RADIUS * lift,
          samples.directions[offset + 2] * ROUTE_ANCHOR_RADIUS * lift,
        )));
      }
      expect(nearest).toBeLessThan(1e-5);
    }
    expect(referenceErrorPx(dense, 0)).toBeLessThanOrEqual(1);
  });

  it("never bridges two visible fragments across an occluded span", () => {
    // A route whose middle runs behind the globe.
    const aroundTheGlobe = [
      { lat: 0, lon: -80 },
      { lat: 0, lon: -20 },
      { lat: 10, lon: 100 },
      { lat: 0, lon: 175 },
      { lat: 0, lon: -100 },
    ];
    const fragments = readFragments(drawPath(
      aroundTheGlobe,
      SEGMENT_ANGLE,
      MAX_RENDERED_ROUTE_LINE_VERTICES,
      1,
    ).d);
    expect(fragments.length).toBeGreaterThan(1);
    // Within one fragment every step is a real step of the sampled curve, so
    // no single line joins two spans separated by hidden geometry. The globe
    // spans 2 * ROUTE_ANCHOR_RADIUS * scale pixels; a bridged span would be a
    // sizeable fraction of that, while a sampled step is far smaller.
    const globeWidthPx = 2 * ROUTE_ANCHOR_RADIUS * scale;
    for (const fragment of fragments) {
      for (let index = 1; index < fragment.length; index += 1) {
        expect(Math.hypot(
          fragment[index].x - fragment[index - 1].x,
          fragment[index].y - fragment[index - 1].y,
        )).toBeLessThan(globeWidthPx / 10);
      }
    }
  });
});


describe("ST-065 renderer interaction arbitration", () => {
  it("preserves full-precision city coordinates for delegated globe pick", () => {
    const coordinates = cityPointCoordinates({
      latitude: 35.689487123,
      longitude: 139.691706789,
    });
    expect(coordinates).toEqual({ latitude: 35.689487123, longitude: 139.691706789 });
  });

  it("lets an ineligible sibling Route Point fall through instead of consuming Home arbitration", () => {
    expect(journeyRoutePointTargetEligible(
      { journeyId: "journey-b", routePointId: "point-b", routePointIndex: 0 },
      "journey-a",
      true,
    )).toBe(false);
    expect(journeyRoutePointTargetEligible(
      { journeyId: "journey-a", routePointId: "point-a", routePointIndex: 0 },
      "journey-a",
      true,
    )).toBe(true);
  });

  it("lets temporally hidden active Route Points fall through to Home", () => {
    const temporalReveal = {
      journeys: new Map([["journey-a", 1]]),
      points: new Map([
        ["journey-a:0", 1],
        ["journey-a:1", 0],
      ]),
    };
    expect(journeyRoutePointTargetEligible(
      { journeyId: "journey-a", routePointId: "visible", routePointIndex: 0 },
      "journey-a",
      true,
      temporalReveal,
    )).toBe(true);
    expect(journeyRoutePointTargetEligible(
      { journeyId: "journey-a", routePointId: "future", routePointIndex: 1 },
      "journey-a",
      true,
      temporalReveal,
    )).toBe(false);
    expect(journeyRoutePointTargetEligible(
      { journeyId: "journey-a", routePointId: "future", routePointIndex: 0 },
      "journey-a",
      true,
      {
        journeys: new Map([["journey-a", 0]]),
        points: new Map([["journey-a:0", 1]]),
      },
    )).toBe(false);
  });

  it("keeps Particle Earth Route Point hits touch-safe in screen space", () => {
    const first = { journeyId: "journey-a", routePointId: "first", routePointIndex: 0 };
    const second = { journeyId: "journey-a", routePointId: "second", routePointIndex: 1 };
    const candidates = [
      { target: first, x: 100, y: 100 },
      { target: second, x: 118, y: 100 },
    ];

    expect(selectJourneyRoutePointScreenTarget(candidates, 121, 100)).toEqual(second);
    expect(selectJourneyRoutePointScreenTarget(candidates, 78, 100)).toEqual(first);
    expect(selectJourneyRoutePointScreenTarget(candidates, 150, 100)).toBeNull();
  });

  it("uses stable route order only when screen-space Route Point hits tie", () => {
    const later = { journeyId: "journey-a", routePointId: "later", routePointIndex: 4 };
    const earlier = { journeyId: "journey-a", routePointId: "earlier", routePointIndex: 1 };
    expect(selectJourneyRoutePointScreenTarget([
      { target: later, x: 100, y: 100 },
      { target: earlier, x: 100, y: 100 },
    ], 100, 100)).toEqual(earlier);
  });

  it("selects the last-painted Home marker when Home periods overlap", () => {
    const frames = [
      { periodId: "historical", x: 100, y: 100, visible: true },
      { periodId: "current", x: 100, y: 100, visible: true },
    ];
    const descriptors = [
      { periodId: "historical", touchTargetPx: 44 },
      { periodId: "current", touchTargetPx: 44 },
    ];
    expect(selectHomeBasePointerTarget(frames, descriptors, 100, 100)).toBe("current");
  });

  it("keeps interactive city labels under the renderer touch-action policy", () => {
    const css = readFileSync(new URL("../styles/living-atlas.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.particle-earth-city\s*\{[\s\S]*?touch-action:\s*none;/);
  });
});
