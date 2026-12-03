// #196 place-label anchoring QA.
//
// A place name is an annotation of a geographic point, so its screen anchor
// must be the projection of that point on the map surface - not of a point on
// some larger shell that happens to share the latitude/longitude. The failure
// this lane exists to catch is invisible in a screenshot and grows with zoom:
// an annotation lifted above the surface travels along a different projected
// trajectory than the geography it names, so it drifts while dragging.
//
// The measurement is a containment ratio, and it needs no reference
// implementation of the projection. The globe's own interaction geometry
// publishes the projected silhouette of the geographic surface - centre and
// radius in CSS pixels, computed from GLOBE_SURFACE_RADIUS through a code path
// that has nothing to do with label projection. A point ON that surface can
// never project outside its own silhouette, so for every rendered label:
//
//     hypot(anchor - silhouetteCentre) / silhouetteRadius <= 1
//
// On the superseded 1.46 shell this ratio reached 1.056 at 1x, 1.081 at 2x and
// 1.340 at max zoom - the drift, quantified. Anything at or under 1 is a label
// that lives on the map.
//
// One correction makes that exact rather than approximate. A sphere seen
// off-axis projects to an ELLIPSE, not a circle, so a surface point near the
// far limb legitimately sits slightly outside the on-axis silhouette radius.
// The globe is deliberately off-axis in focus mode - it is offset so the
// focused place lands on the focus centre rather than the middle of the window
// - and at 1x that alone buys a real 6% excess, which is more than the defect
// being looked for. `offAxisAllowance` computes it exactly from published
// pixel quantities instead of absorbing it into a loose tolerance.
import { mkdir } from "node:fs/promises";
import { launchQaBrowser } from "./qa-browser.mjs";
import { setParticleZoom } from "./qa-particle-zoom.mjs";
import { qaOrigin, stubApi } from "./qa-harness/index.mjs";

const baseUrl = qaOrigin("QA_BASE_URL");

// A surface point projects exactly onto the silhouette at the limb, so on top
// of the exact off-axis allowance the budget only has to absorb the 0.01px the
// anchor is published at.
const CONTAINMENT_MARGIN = 0.005;
// Two projection paths for one clicked place: the label anchor goes through
// the city vector layer, the focus signal through the focus solver.
const FOCUS_MATCH_TOLERANCE_PX = 1.5;
// The readability offset the place-label layer applies after projection.
const TEXT_OFFSET = { x: 6, y: -5 };

// #237: the coastline is the layer a viewer READS as the map. A place label
// that is mathematically correct against a 1.39 sphere still looks wrong while
// the coastline it is compared against lives on 1.405, so this lane measures
// the map itself, not only the annotation.
//
// Two points on the same sphere, separated by a small angle, do not move
// identically on screen - the projected motion field varies across the visible
// cap. The allowance is therefore derived from the separation the frame
// PUBLISHES rather than picked: the field varies by order one per radian, and
// SEPARATION_GAIN is a deliberate factor-of-three margin over that. A coastline
// back on the old shell moves about 5% faster than a label beside it at maximum
// zoom, which is far outside this allowance for a drag step of any size.
const SEPARATION_GAIN = 3;
// Anchors are published to 0.01px, so a difference of two differences carries
// up to 0.04px of rounding.
const MOTION_FLOOR_PX = 0.2;
// Beyond this the two samples are no longer "the same geographic vicinity".
const MAX_PAIR_SEPARATION_DEG = 1.5;
// Enough paired steps across the dense-coastline pass that a thin frame or a
// label lost to #79 collision cannot quietly empty the measurement.
const MIN_MOTION_PAIRS = 10;
// A pair whose anchors did not move is the SAME rendered frame read twice: the
// pointermove landed but no animation frame ran before the DOM was sampled.
// Comparing it would report a perfect match for a measurement that never
// happened, so it is excluded and counted separately.
const MIN_STEP_MOTION_PX = 1;

// #196 acceptance: a dense-coastline city, a large US city, an island city and
// an inland control. Coordinates are the fixture framing; the label matched in
// the DOM is whichever rendered place is nearest to them.
const FIXTURES = [
  { key: "dense-coastline", name: "Shenzhen", lat: 22.54554, lon: 114.0683 },
  { key: "large-us", name: "San Francisco", lat: 37.77493, lon: -122.41942 },
  { key: "island", name: "Singapore", lat: 1.28967, lon: 103.85007 },
  { key: "inland-control", name: "Denver", lat: 39.73915, lon: -104.9847 },
];

const COASTLINE_DETAIL_FIXTURES = [
  { key: "hk-prd", lat: 22.54554, lon: 114.0683, primaryChunk: "+22_+114" },
  { key: "japan", lat: 35.6762, lon: 139.6503, primaryChunk: "+34_+138" },
  { key: "mediterranean", lat: 42.6507, lon: 18.0944, primaryChunk: "+42_+018" },
  { key: "norway-fjords", lat: 60.3913, lon: 5.3221, primaryChunk: "+60_+004" },
];

// A frame must measure at least one place this close to the view centre, and
// must reach at least this fraction of the way out to whatever the framing can
// physically reach.
const CENTRED_WITHIN = 0.12;
const OUTWARD_COVERAGE = 0.8;

const VIEWPORT = { width: 1280, height: 800 };

const browser = await launchQaBrowser({
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

function debug(page) {
  return page.evaluate(() => window.__particleEarthDebug?.() ?? null);
}

/**
 * Every rendered place label with its published geographic anchor, measured
 * against the projected silhouette of the geographic surface.
 */
function measure(page) {
  return page.evaluate(() => {
    const host = document.querySelector(".particle-earth-scene");
    const state = window.__particleEarthDebug?.();
    if (!host || !state) return { error: "scene debug state is unavailable" };
    const labels = [];
    for (const element of document.querySelectorAll(".particle-earth-city")) {
      // A pooled label keeps its last anchor after it is hidden.
      if (element.style.display === "none") continue;
      const x = Number(element.dataset.anchorX);
      const y = Number(element.dataset.anchorY);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const box = element.getBBox();
      labels.push({
        name: element.textContent ?? "",
        lat: Number(element.dataset.cityLat),
        lon: Number(element.dataset.cityLon),
        anchor: { x, y },
        // The typography offset is applied after projection, so the drawn text
        // is allowed to sit away from the anchor - by a constant.
        text: { x: Number(element.getAttribute("x")), y: Number(element.getAttribute("y")) },
        box: { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height },
      });
    }
    return {
      labels,
      centre: state.projectedGlobeCenterPx,
      silhouettePx: state.projectedGlobeRadiusPx,
      interactionRadiusPx: 1 / state.effectiveDragRadiansPerPixel,
      rotationY: state.rotationY,
      zoom: state.zoom,
      scale: state.scale,
      surfaceRadius: Number(host.dataset.geographicSurfaceRadius),
      focusSignalRadius: Number(host.dataset.focusSignalRadius),
      labelAnchorRadius: Number(host.dataset.cityLabelAnchorRadius),
      coastlineSemanticRadius: Number(host.dataset.coastlineSemanticRadius),
      projectionSpace: host.dataset.projectionSpace ?? "",
      coastlineLod: host.dataset.coastlineLod ?? "",
      coastlineSource: host.dataset.coastlineSource ?? "",
      coastlineVertices: Number(host.dataset.coastlineVertices ?? 0),
      coastlineRefinement: host.dataset.coastlineRefinement ?? "",
      coastlineActiveChunks: (host.dataset.coastlineActiveChunks ?? "").split(",").filter(Boolean),
      coastlineLocalChunkCache: Number(host.dataset.coastlineLocalChunkCache ?? 0),
      coastlineLocalVertices: Number(host.dataset.coastlineLocalVertices ?? 0),
      coastlineInspection: host.dataset.coastlineInspectionSource
        ? {
          source: host.dataset.coastlineInspectionSource,
          lat: Number(host.dataset.coastlineInspectionLat),
          lon: Number(host.dataset.coastlineInspectionLon),
        }
        : null,
      coastlineRegionCenter: Number.isFinite(Number(host.dataset.coastlineRegionCenterLat))
        ? {
          lat: Number(host.dataset.coastlineRegionCenterLat),
          lon: Number(host.dataset.coastlineRegionCenterLon),
        }
        : null,
      // #237: a real vertex of the coastline this frame is drawing, projected
      // through the same frame as the place labels. `lat`/`lon` are the
      // vertex's own coordinates, which is how a drag step can tell a LOD
      // rebuild (a different vertex) apart from motion (the same one moving).
      coastline: Number.isFinite(Number(host.dataset.coastlineAnchorX))
        ? {
          anchor: {
            x: Number(host.dataset.coastlineAnchorX),
            y: Number(host.dataset.coastlineAnchorY),
          },
          lat: Number(host.dataset.coastlineAnchorLat),
          lon: Number(host.dataset.coastlineAnchorLon),
          radius: Number(host.dataset.coastlineAnchorRadius),
        }
        : null,
      viewport: { width: host.clientWidth, height: host.clientHeight },
      focus: {
        x: Number(host.dataset.personalPointX),
        y: Number(host.dataset.personalPointY),
        lat: Number(host.dataset.focusPointLat),
        lon: Number(host.dataset.focusPointLon),
      },
    };
  });
}

function containment(sample, anchor) {
  return Math.hypot(anchor.x - sample.centre.x, anchor.y - sample.centre.y)
    / sample.silhouettePx;
}

/**
 * Camera geometry in globe-local units, derived from the two published pixel
 * radii rather than hard-coded. Both share the same focal length, so
 * silhouette/interaction = (d - R) / sqrt(d^2 - R^2) = sqrt((d - R)/(d + R)),
 * which inverts to d = R (1 + r^2) / (1 - r^2).
 */
function cameraGeometry(sample) {
  const worldRadius = sample.surfaceRadius * sample.scale;
  const ratioSquared = (sample.silhouettePx / sample.interactionRadiusPx) ** 2;
  const distance = worldRadius * (1 + ratioSquared) / (1 - ratioSquared);
  const focalPx = sample.silhouettePx * Math.sqrt(distance * distance - worldRadius * worldRadius)
    / worldRadius;
  return { worldRadius, distance, focalPx };
}

/**
 * How far outside the on-axis silhouette radius a genuine surface point may
 * project, given how far off-axis the globe is in this frame.
 *
 * With the globe centre at off-axis angle b and the sphere subtending a
 * half-angle p, the projected silhouette reaches f*tan(b + p) from the image
 * centre while the centre itself projects at f*tan(b). The outer extent
 * measured from the centre is therefore f*(tan(b + p) - tan(b)) against the
 * on-axis f*tan(p), and the ratio of the two is the allowance. It is 1 when
 * the globe is centred, which is what makes the max-zoom measurement - where
 * the globe fills the window - the strict one.
 */
function offAxisAllowance(sample) {
  const { worldRadius, distance, focalPx } = cameraGeometry(sample);
  const centreOffsetPx = Math.hypot(
    sample.centre.x - sample.viewport.width / 2,
    sample.centre.y - sample.viewport.height / 2,
  );
  const offAxis = Math.atan(centreOffsetPx / focalPx);
  const halfAngle = Math.asin(Math.min(1, worldRadius / distance));
  return (Math.tan(offAxis + halfAngle) - Math.tan(offAxis)) / Math.tan(halfAngle);
}

/**
 * The largest containment ratio this frame can physically produce. At max zoom
 * the globe is far wider than the window, so its limb is off-screen and no
 * label can be rendered near it; asserting a near-limb sample there would be
 * asserting something the projection makes impossible.
 */
function reachableContainment(sample) {
  // The nearest edge, not the far corner: a label only appears where there is
  // geography to name, so requiring one in the corners of a globe that
  // overflows the window would be a statement about place density.
  const halfEdge = Math.min(sample.viewport.width, sample.viewport.height) / 2;
  return Math.min(offAxisAllowance(sample), halfEdge / sample.silhouettePx);
}

/** Great-circle separation in degrees. */
function separationDegrees(left, right) {
  const toRadians = Math.PI / 180;
  const cosine = Math.sin(left.lat * toRadians) * Math.sin(right.lat * toRadians)
    + Math.cos(left.lat * toRadians) * Math.cos(right.lat * toRadians)
      * Math.cos((right.lon - left.lon) * toRadians);
  return Math.acos(Math.min(1, Math.max(-1, cosine))) / toRadians;
}

/** The rendered place label closest to a geographic point, or null. */
function nearestLabel(sample, point) {
  let best = null;
  for (const label of sample.labels) {
    if (!Number.isFinite(label.lat) || !Number.isFinite(label.lon)) continue;
    const separation = separationDegrees(point, { lat: label.lat, lon: label.lon });
    if (!best || separation < best.separation) best = { label, separation };
  }
  return best;
}

/** The label nearest to the fixture coordinates, if the frame rendered it. */
function findFixture(sample, fixture) {
  let best = null;
  for (const label of sample.labels) {
    const distance = Math.hypot(label.lat - fixture.lat, label.lon - fixture.lon);
    if (distance <= 0.25 && (!best || distance < best.distance)) best = { label, distance };
  }
  return best?.label ?? null;
}

function findExactCityLabel(sample, point, tolerance = 0.0002) {
  return sample.labels.find((label) => (
    Math.abs(label.lat - point.lat) <= tolerance
    && Math.abs(label.lon - point.lon) <= tolerance
  )) ?? null;
}

function containsHanText(value) {
  return /[\u3400-\u4dbf\u4e00-\u9fff]/.test(String(value ?? ""));
}


/**
 * Wheel and pointer gestures are dispatched onto the canvas directly rather
 * than driven through page coordinates. Coordinate input hit-tests the topmost
 * element, and the scene sits under the overlay that carries the place labels,
 * so a coordinate drag lands on the overlay and rotates nothing at all - it
 * fails silently, which is worse than failing. `scripts/qa-globe-interaction.mjs`
 * already drives the identical listener path this way.
 */
function canvasOf(page) {
  return page.locator('canvas[data-three-scene="particle-earth"]');
}

/**
 * `anchor` is the screen point the zoom keeps still. It defaults to the middle
 * of the window, but zooming toward a place that is NOT in the middle has to
 * name that place: the scene anchors a wheel zoom on the cursor, so zooming on
 * the window centre magnifies whatever offset the framing already had and
 * pushes an off-centre place off the screen entirely.
 */
function setZoom(page, targetZoom, anchor = null) {
  return setParticleZoom(page, targetZoom, anchor);
}

/** Pointer capture on a synthetic pointer breaks the gesture, so it is stubbed. */
async function beginDrag(page, origin) {
  await canvasOf(page).evaluate((node, start) => {
    node.setPointerCapture = () => undefined;
    node.hasPointerCapture = () => false;
    node.releasePointerCapture = () => undefined;
    node.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      buttons: 1,
      clientX: start.x,
      clientY: start.y,
      isPrimary: true,
      pointerId: 71,
      pointerType: "mouse",
    }));
  }, origin);
}

/**
 * Wait until the render loop has produced a frame after the last gesture.
 * `measure` reads the DOM, and the scene writes its anchors inside
 * requestAnimationFrame, so sampling straight after a pointermove can return
 * the previous frame - two identical samples that compare perfectly while
 * measuring nothing. Two frames deep because the pointer handler and the
 * anchor write land in different ones.
 */
function waitForRenderedFrame(page) {
  return page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
  }));
}

async function dragTo(page, point) {
  await canvasOf(page).evaluate((node, position) => {
    node.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true,
      button: 0,
      buttons: 1,
      clientX: position.x,
      clientY: position.y,
      isPrimary: true,
      pointerId: 71,
      pointerType: "mouse",
    }));
  }, point);
}

async function endDrag(page, point) {
  await canvasOf(page).evaluate((node, position) => {
    node.dispatchEvent(new PointerEvent("pointerup", {
      bubbles: true,
      button: 0,
      buttons: 0,
      clientX: position.x,
      clientY: position.y,
      isPrimary: true,
      pointerId: 71,
      pointerType: "mouse",
    }));
  }, point);
}

/** Angular radius of the visible cap; sizes the drag out toward the limb. */
function horizonRadians(sample) {
  const { worldRadius, distance } = cameraGeometry(sample);
  return Math.acos(Math.min(1, worldRadius / distance));
}

/**
 * #432: the readiness components the scene publishes, read as one snapshot so a
 * failed wait can say which one is unmet instead of reporting one
 * undifferentiated timeout.
 */
function readCoastlineReadiness(page) {
  return page.evaluate(() => {
    const host = document.querySelector(".particle-earth-scene");
    return {
      present: Boolean(host),
      coastlineSource: host?.dataset.coastlineSource ?? null,
      coastlineRefinement: host?.dataset.coastlineRefinement ?? null,
      regionKey: host?.dataset.coastlineRegionKey ?? null,
      pendingRegionKey: host?.dataset.coastlinePendingRegionKey ?? null,
      refinementRevision: Number(host?.dataset.coastlineRefinementRevision ?? Number.NaN),
      frameRevision: Number(host?.dataset.sceneFrameRevision ?? Number.NaN),
      labelLayout: host?.dataset.placeLabelLayout ?? null,
      labelLayoutFrame: Number(host?.dataset.placeLabelLayoutFrame ?? Number.NaN),
    };
  });
}

/** Which readiness component a snapshot is still missing, or null when ready. */
function unmetReadinessComponent(state) {
  if (!state.present) return "scene host (.particle-earth-scene) is not mounted";
  if (state.coastlineSource !== state.expectedSource) {
    return `coastlineSource assignment is ${JSON.stringify(state.coastlineSource)}, not ${JSON.stringify(state.expectedSource)}`;
  }
  if (!["ready", "cached"].includes(state.coastlineRefinement ?? "")) {
    return `coastlineRefinement state is ${JSON.stringify(state.coastlineRefinement)}, not a terminal ready/cached state`;
  }
  if (state.pendingRegionKey) {
    return `a newer local refinement for region ${JSON.stringify(state.pendingRegionKey)} is still in flight, so the terminal state belongs to the previous load ${JSON.stringify(state.regionKey)}`;
  }
  return null;
}

/**
 * Wait until the LOCAL coastline the view is asking for is actually the one the
 * renderer has applied, and until a Place Label layout pass has run against it.
 *
 * #432: the previous form was a single page.waitForFunction with a five second
 * bound, so "the composite source appeared inside the window" WAS the success
 * condition - a wall clock standing in for a semantic one, and one opaque
 * timeout when it did not. The completion condition here is renderer-owned:
 * the published source and refinement state, no newer load in flight
 * (coastlinePendingRegionKey empty), the applied-load revision stable across
 * the observation, and placeLabelLayoutRevision advanced past the value seen
 * when that load became terminal. The bound below is only a deadlock guard.
 */
const COASTLINE_READINESS_DEADLOCK_MS = 5_000;

async function waitForLocalCoastline(page, expectedSource = "50m-regional+10m-local-natural-earth") {
  const deadline = Date.now() + COASTLINE_READINESS_DEADLOCK_MS;
  let last = { ...(await readCoastlineReadiness(page)), expectedSource };
  let unmet = unmetReadinessComponent(last) ?? "place label layout has not run a pass against the applied coastline load";
  while (Date.now() < deadline) {
    const coastline = { ...(await readCoastlineReadiness(page)), expectedSource };
    last = coastline;
    const coastlineUnmet = unmetReadinessComponent(coastline);
    if (coastlineUnmet) {
      unmet = coastlineUnmet;
      await page.waitForTimeout(50);
      continue;
    }
    // The coastline the view asked for is applied. A rendered Place Label
    // layout pass has to run AFTER that before anything downstream measures
    // labels against it, otherwise the first sample describes the previous one.
    await waitForRenderedFrame(page);
    const settled = { ...(await readCoastlineReadiness(page)), expectedSource };
    last = settled;
    const settledUnmet = unmetReadinessComponent(settled);
    if (settledUnmet || settled.refinementRevision !== coastline.refinementRevision) {
      // A newer load landed while waiting for the frame; the observation is
      // stale by construction, so start again rather than accept it.
      unmet = settledUnmet ?? `a newer coastline load landed (revision ${coastline.refinementRevision} -> ${settled.refinementRevision}) while waiting for a label layout pass`;
      continue;
    }
    if (!(settled.frameRevision > coastline.frameRevision)) {
      unmet = `no frame has been rendered past scene frame ${coastline.frameRevision} since the coastline load became terminal`;
      continue;
    }
    // The layout layer stamps every decision it makes - a completed pass, a
    // skip because the projection did not move, or a layer that is not drawn -
    // with the frame it made it in. Requiring a decision newer than the
    // coastline load means the placement on screen has been evaluated against
    // this load, without asserting that a pass must re-run on a settled scene.
    if (!(settled.labelLayoutFrame > coastline.frameRevision)) {
      unmet = `place label layout has not been evaluated since scene frame ${coastline.frameRevision} (last ${JSON.stringify(settled.labelLayout)} at frame ${settled.labelLayoutFrame})`;
      continue;
    }
    return measure(page);
  }
  throw new Error(
    `[qa-city-label-anchoring] local coastline readiness unmet after ${COASTLINE_READINESS_DEADLOCK_MS}ms: ${unmet}`
    + ` (last observed coastlineSource=${JSON.stringify(last.coastlineSource)}`
    + ` coastlineRefinement=${JSON.stringify(last.coastlineRefinement)}`
    + ` regionKey=${JSON.stringify(last.regionKey)}`
    + ` pendingRegionKey=${JSON.stringify(last.pendingRegionKey)}`
    + ` refinementRevision=${last.refinementRevision}`
    + ` sceneFrameRevision=${last.frameRevision}`
    + ` placeLabelLayout=${JSON.stringify(last.labelLayout)}`
    + ` placeLabelLayoutFrame=${last.labelLayoutFrame})`,
  );
}

/** Wait until the focus flight has stopped moving the focus signal. */

async function waitForFocusToSettle(page) {
  let previous = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const state = await measure(page);
    const current = `${state.focus.x?.toFixed(2)},${state.focus.y?.toFixed(2)},${state.zoom.toFixed(4)}`;
    if (current === previous) return state;
    previous = current;
    await page.waitForTimeout(250);
  }
  return measure(page);
}

const context = await browser.newContext({ viewport: VIEWPORT });
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => pageErrors.push(error.message));
await stubApi(page, { session: null });

const failures = [];
let checks = 0;
let framesMeasured = 0;
let labelsMeasured = 0;
let worstContainment = { ratio: 0, where: "none", name: "" };
// #237 dense-coastline pass.
let motionPairs = 0;
let motionSkipped = 0;
let motionStalled = 0;
let widestStepPx = 0;
let worstMotionRatio = { ratio: 0, detail: "none" };
let worstMotion = { excessPx: -Infinity, where: "none", detail: "" };
let worstCoastlineContainment = { ratio: 0, where: "none" };

function check(condition, message) {
  checks += 1;
  if (!condition) failures.push(message);
}

/** The invariant, applied to every label in one frame. */
function checkFrame(sample, where) {
  framesMeasured += 1;
  labelsMeasured += sample.labels.length;
  const limit = offAxisAllowance(sample) + CONTAINMENT_MARGIN;
  let worst = { ratio: 0, label: null };
  for (const label of sample.labels) {
    const ratio = containment(sample, label.anchor);
    if (ratio > worst.ratio) worst = { ratio, label };
  }
  // Normalised so frames with different framings are comparable in the log.
  const normalised = worst.ratio / offAxisAllowance(sample);
  if (normalised > worstContainment.ratio) {
    worstContainment = { ratio: normalised, where, name: worst.label?.name ?? "" };
  }
  check(
    worst.ratio <= limit,
    `${where}: place label "${worst.label?.name}" projects ${worst.ratio.toFixed(4)} of the way out of the geographic silhouette (this framing allows ${limit.toFixed(4)}) - it is anchored above the map surface`,
  );
  return worst;
}

/**
 * #237: the coastline vertex this frame is drawing, measured the same two ways
 * a place label is measured.
 *
 * Containment needs no new tolerance: a point ON the geographic surface can
 * never project outside that surface's own silhouette, and the file's own
 * history records what the superseded 1.46 shell scored against the same
 * inequality (1.056 at 1x, 1.081 at 2x, 1.340 at max). A coastline back on
 * 1.405 fails it by construction; one on the surface cannot.
 */
function checkCoastlineFrame(sample, where) {
  if (!sample.coastline) {
    check(false, `${where}: the scene published no coastline anchor to measure the map against`);
    return null;
  }
  check(
    sample.coastlineSemanticRadius === sample.surfaceRadius,
    `${where}: the coastline semantic radius ${sample.coastlineSemanticRadius} is not the geographic surface radius ${sample.surfaceRadius}`,
  );
  check(
    sample.projectionSpace === "single",
    `${where}: the scene reports projection space "${sample.projectionSpace}" rather than a single space`,
  );
  check(
    Math.abs(sample.focusSignalRadius - sample.surfaceRadius) < 0.0005,
    `${where}: focus signal radius ${sample.focusSignalRadius} drifted from geographic surface ${sample.surfaceRadius}`,
  );
  check(
    Math.abs(sample.coastline.radius - sample.surfaceRadius) < 0.0006,
    `${where}: the drawn coastline vertex sits at radius ${sample.coastline.radius}, not on the geographic surface ${sample.surfaceRadius}`,
  );
  const ratio = containment(sample, sample.coastline.anchor);
  const limit = offAxisAllowance(sample) + CONTAINMENT_MARGIN;
  const normalised = ratio / offAxisAllowance(sample);
  if (normalised > worstCoastlineContainment.ratio) {
    worstCoastlineContainment = { ratio: normalised, where };
  }
  check(
    ratio <= limit,
    `${where}: the coastline vertex projects ${ratio.toFixed(4)} of the way out of the geographic silhouette (this framing allows ${limit.toFixed(4)}) - the map is drawn above the surface its labels are anchored to`,
  );
  return ratio;
}

/**
 * The invariant the issue asks for in motion: one geographic vicinity, one
 * projected motion vector. Measured between CONSECUTIVE steps of a continuous
 * drag, because that is the shape of the reported symptom.
 *
 * A step is skipped when the coastline anchor identity changed - a LOD or
 * refinement rebuild picks a different nearest vertex, and comparing two
 * different points frame-to-frame would be a rebuild reported as drift.
 */
function checkMotionPair(previous, current, where) {
  if (!previous?.coastline || !current?.coastline) return;
  if (
    previous.coastline.lat !== current.coastline.lat
    || previous.coastline.lon !== current.coastline.lon
  ) {
    motionSkipped += 1;
    return;
  }
  const before = nearestLabel(previous, previous.coastline);
  const after = nearestLabel(current, current.coastline);
  if (
    !before || !after
    || before.label.lat !== after.label.lat
    || before.label.lon !== after.label.lon
    || after.separation > MAX_PAIR_SEPARATION_DEG
  ) {
    motionSkipped += 1;
    return;
  }
  const coastMotion = {
    x: current.coastline.anchor.x - previous.coastline.anchor.x,
    y: current.coastline.anchor.y - previous.coastline.anchor.y,
  };
  const labelMotion = {
    x: after.label.anchor.x - before.label.anchor.x,
    y: after.label.anchor.y - before.label.anchor.y,
  };
  const labelMotionPx = Math.hypot(labelMotion.x, labelMotion.y);
  const differencePx = Math.hypot(
    coastMotion.x - labelMotion.x,
    coastMotion.y - labelMotion.y,
  );
  if (labelMotionPx < MIN_STEP_MOTION_PX) {
    motionStalled += 1;
    return;
  }
  const separationRadians = after.separation * Math.PI / 180;
  const allowance = MOTION_FLOOR_PX
    + labelMotionPx * separationRadians * SEPARATION_GAIN;
  motionPairs += 1;
  if (labelMotionPx > widestStepPx) widestStepPx = labelMotionPx;
  // The scale-free form of the same measurement. A coastline back on the 1.405
  // shell runs about 5% faster than a label beside it at maximum zoom, so this
  // ratio is what says how much room the pass actually had.
  const ratio = differencePx / labelMotionPx;
  if (ratio > worstMotionRatio.ratio) {
    worstMotionRatio = {
      ratio,
      detail: `${where}, labelMotion=${labelMotionPx.toFixed(2)}px separation=${after.separation.toFixed(3)}deg`,
    };
  }
  const excess = differencePx - allowance;
  if (excess > worstMotion.excessPx) {
    worstMotion = {
      excessPx: excess,
      where,
      detail: `diff=${differencePx.toFixed(3)}px allowance=${allowance.toFixed(3)}px labelMotion=${labelMotionPx.toFixed(2)}px separation=${after.separation.toFixed(3)}deg label="${after.label.name}"`,
    };
  }
  check(
    differencePx <= allowance,
    `${where}: across one drag step the coastline moved ${differencePx.toFixed(3)}px differently than place label "${after.label.name}" ${after.separation.toFixed(3)} degrees away (allowed ${allowance.toFixed(3)}px for a ${labelMotionPx.toFixed(2)}px step) - the map and its labels are not on one Earth`,
  );
}

/** #79 must be untouched: rendered labels still never overlap one another. */
function checkNoOverlap(sample, where) {
  let overlaps = 0;
  for (let a = 0; a < sample.labels.length; a += 1) {
    for (let b = a + 1; b < sample.labels.length; b += 1) {
      const one = sample.labels[a].box;
      const two = sample.labels[b].box;
      if (
        one.left < two.right && two.left < one.right
        && one.top < two.bottom && two.top < one.bottom
      ) overlaps += 1;
    }
  }
  check(overlaps === 0, `${where}: ${overlaps} rendered place labels overlap, #79 collision handling regressed`);
}

// ---------------------------------------------------------------------------
// #374 label arbitration lane.
// ---------------------------------------------------------------------------

/** The fixture route's first Route Point, i.e. the city the label repeats. */
const LABEL_ARBITRATION_FOCUS = { lat: 34.0522, lon: -118.2437 };
/** The fixture's Route Point on the far side of the globe. */
const HORIZON_POINT_INDEX = 5;
/** Mirrors PLACE_LABEL_VICINITY_PX in src/scene/labelArbitration.ts. */
const LABEL_VICINITY_PX = 44;

const LABEL_ARBITRATION_POSTURES = [
  {
    key: "desktop",
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    compact: false,
    // Reduced motion is the fixture default; the arbitration must not depend on
    // whether the scene is animating.
    motion: "reduced",
    stages: ["browse", "current", "rewound"],
  },
  {
    key: "desktop-animated-3x",
    viewport: VIEWPORT,
    deviceScaleFactor: 3,
    compact: false,
    motion: "animate",
    stages: ["browse"],
  },
  {
    key: "compact",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    compact: true,
    motion: "reduced",
    stages: ["browse"],
  },
];

/**
 * Place Labels stream in, so a frame read too early has a smaller candidate set
 * than the next one. Settle on an unchanged rendered count before measuring.
 */
async function waitForPlaceLabelsToSettle(page) {
  let previous = -1;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const count = await page.evaluate(() => Number(
      document.querySelector(".particle-earth-scene")?.dataset.journeyCityLabelCount ?? 0,
    ));
    if (count > 0 && count === previous) return count;
    previous = count;
    await page.waitForTimeout(250);
  }
  return previous;
}

async function openLabelArbitration(page, posture, stage, { probe = false } = {}) {
  const focus = LABEL_ARBITRATION_FOCUS;
  const url = new URL(
    `/?qaState=journey-routes&qaLabelArbitration=1&qaQuality=high`
      + `&qaFocusLat=${focus.lat}&qaFocusLon=${focus.lon}`
      + (posture.motion === "animate" ? "&qaMotion=animate" : "")
      + (probe ? "&qaRenderBudget=1" : ""),
    baseUrl,
  ).toString();
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.locator('[data-scene-ready="true"]').waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => Boolean(window.__particleEarthDebug?.()));
  // The synthetic city feed can lay out with zero visible candidates.
  if (probe) {
    await page.locator(".particle-earth-scene[data-journey-city-label-count]").waitFor({ timeout: 30_000 });
  } else {
    // City data is fetched, so the first frames legitimately have no labels.
    await page.waitForFunction(() => Number(
      document.querySelector(".particle-earth-scene")?.dataset.journeyCityLabelCount ?? 0,
    ) > 0, null, { timeout: 30_000 });
  }
  if (stage !== "browse") {
    await page.locator(`[data-qa-label-stage="${stage}"]`).click();
  }
  await waitForFocusToSettle(page);
  await waitForPlaceLabelsToSettle(page);
}

/**
 * The rendered Route Point labels, the rendered Place Labels and the Route
 * Point records behind them, each with the projected anchor it claims.
 */
function measureLabelArbitration(page) {
  return page.evaluate(() => {
    const host = document.querySelector(".particle-earth-scene");
    if (!host) return { error: "scene host is unavailable" };
    const normalize = (value) => value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^\p{Letter}\p{Number}]+/gu, "");
    const group = document.querySelector(
      '.particle-earth-route[data-journey-route="qa-route-label-arbitration"]',
    );
    if (!group) return { error: "the label arbitration fixture route is not rendered" };
    const markers = [...group.querySelectorAll(".particle-earth-route__point")].map((element) => ({
      routePointId: element.dataset.routePointId ?? "",
      pointIndex: Number(element.dataset.routePointIndex),
      attentionRole: element.dataset.attentionRole ?? "",
      temporalVisible: element.dataset.temporalVisible === "true",
      hidden: element.style.display === "none",
      anchor: { x: Number(element.dataset.anchorX), y: Number(element.dataset.anchorY) },
    }));
    const boxOf = (element) => element?.getBoundingClientRect().toJSON() ?? null;
    const routeLabels = [...group.querySelectorAll(".particle-earth-route__label")]
      .filter((element) => element.style.display !== "none")
      .map((element) => {
        const pointIndex = Number(element.dataset.routePointIndex);
        const marker = markers.find((candidate) => candidate.pointIndex === pointIndex) ?? null;
        const text = element.querySelector("text");
        const label = element.getAttribute("data-route-label") ?? "";
        return {
          pointIndex,
          label,
          identity: normalize(label),
          marker,
          pillBox: boxOf(element.querySelector(".particle-earth-route__label-pill")),
          textBox: boxOf(text),
          text: { x: Number(text?.getAttribute("x")), y: Number(text?.getAttribute("y")) },
        };
      });
    const cityLabels = [...document.querySelectorAll(".particle-earth-city")]
      .filter((element) => element.style.display !== "none")
      .map((element) => ({
        name: element.textContent ?? "",
        identity: normalize(element.textContent ?? ""),
        box: boxOf(element),
        lat: Number(element.dataset.cityLat),
        lon: Number(element.dataset.cityLon),
        anchor: { x: Number(element.dataset.anchorX), y: Number(element.dataset.anchorY) },
        text: { x: Number(element.getAttribute("x")), y: Number(element.getAttribute("y")) },
      }));
    return {
      markers,
      routeLabels,
      cityLabels,
      cityLabelCount: Number(host.dataset.journeyCityLabelCount ?? 0),
      redundantCount: Number(host.dataset.journeyCityLabelRedundantCount ?? 0),
      visibleRouteLabelCount: Number(host.dataset.journeyRouteVisibleLabelCount ?? 0),
      devicePixelRatio: window.devicePixelRatio,
      viewport: { width: host.clientWidth, height: host.clientHeight },
    };
  });
}

function boxesOverlap(one, two) {
  return one && two
    && one.left < two.right && one.right > two.left
    && one.top < two.bottom && one.bottom > two.top;
}

/** The invariants that hold in every posture and every stage. */
function checkLabelArbitrationFrame(sample, where) {
  // Record identity survives arbitration: five distinct Route Point ids, and the
  // same-coordinate pair still shares one anchor rather than being jittered.
  const ids = new Set(sample.markers.map((marker) => marker.routePointId));
  check(
    ids.size === sample.markers.length && sample.markers.length === 6,
    `${where}: ${sample.markers.length} Route Point records carry ${ids.size} distinct ids`,
  );
  // Horizon: the Route Point on the far side of the globe is not drawn, so it
  // contributes no label even though it is the route's destination.
  const horizonPoint = sample.markers.find((marker) => (
    marker.routePointId === "qa-label-6"
  ));
  check(
    Boolean(horizonPoint) && horizonPoint.hidden,
    `${where}: the Route Point behind the globe's limb is still drawn`,
  );
  check(
    !sample.routeLabels.some((label) => label.pointIndex === HORIZON_POINT_INDEX),
    `${where}: a label was drawn for the Route Point behind the globe's limb`,
  );
  const first = sample.markers.find((marker) => marker.pointIndex === 0);
  const twin = sample.markers.find((marker) => marker.pointIndex === 1);
  if (first && twin && !first.hidden && !twin.hidden) {
    check(
      first.anchor.x === twin.anchor.x && first.anchor.y === twin.anchor.y,
      `${where}: the same-coordinate records were separated to ${JSON.stringify([first.anchor, twin.anchor])}`,
    );
  }
  // A drawn label always belongs to a Route Point that is itself on screen, and
  // the typography offset never becomes the anchor.
  for (const label of sample.routeLabels) {
    const { pillBox, textBox } = label;
    check(
      pillBox && textBox && textBox.width > 0
        && pillBox.left < textBox.left && pillBox.right > textBox.right
        && pillBox.top < textBox.top && pillBox.bottom > textBox.bottom,
      `${where}: the pill does not enclose Route Point label "${label.label}"`,
    );
    check(
      Boolean(label.marker) && !label.marker.hidden,
      `${where}: label "${label.label}" is drawn without a visible Route Point`,
    );
    check(
      Boolean(label.marker) && label.marker.temporalVisible,
      `${where}: label "${label.label}" is drawn for a Route Point the Rewind has not revealed`,
    );
    if (label.marker) {
      // The readability offset is a screen-space constant applied AFTER
      // projection: bounded, and never a second anchor of its own.
      check(
        Math.hypot(label.text.x - label.marker.anchor.x, label.text.y - label.marker.anchor.y) <= 80,
        `${where}: label "${label.label}" sits ${Math.hypot(label.text.x - label.marker.anchor.x, label.text.y - label.marker.anchor.y).toFixed(1)}px from its Route Point anchor`,
      );
      check(
        label.marker.anchor.x >= 0 && label.marker.anchor.x <= sample.viewport.width
          && label.marker.anchor.y >= 0 && label.marker.anchor.y <= sample.viewport.height,
        `${where}: label "${label.label}" escaped the viewport at ${JSON.stringify(label.marker.anchor)}`,
      );
    }
  }
  // The suppression is vicinity AND identity: no rendered Place Label may repeat
  // a rendered Route Point label in the same vicinity...
  for (const city of sample.cityLabels) {
    const overlapping = sample.routeLabels.find((label) => boxesOverlap(label.pillBox, city.box));
    check(!overlapping, `${where}: city "${city.name}" overlaps the pill for "${overlapping?.label}"`);
    const repeat = sample.routeLabels.find((label) => (
      label.marker
      && label.identity.length > 0
      && label.identity === city.identity
      && Math.hypot(city.anchor.x - label.marker.anchor.x, city.anchor.y - label.marker.anchor.y)
        <= LABEL_VICINITY_PX
    ));
    check(
      !repeat,
      `${where}: Place Label "${city.name}" repeats the Route Point label "${repeat?.label}" ${repeat ? Math.hypot(city.anchor.x - repeat.marker.anchor.x, city.anchor.y - repeat.marker.anchor.y).toFixed(1) : ""}px away`,
    );
  }
  // The city dataset keeps rendering, and name matches outside the vicinity
  // never count as repetitions.
  check(
    sample.cityLabels.length > 0,
    `${where}: no Place Label is rendered at all, suppression is too wide`,
  );
  check(
    sample.redundantCount <= 4,
    `${where}: ${sample.redundantCount} Place Labels were suppressed as repetitions, which is name-level deduplication rather than a vicinity collision`,
  );
}

async function checkCityYieldsToRoutePill(page, posture) {
  const probeName = "Pill collision probe";
  await page.route(/\/earth\/(?:cities|generated\/city-capitals\.[0-9a-f]+)\.json$/, (route) => route.fulfill({
    json: { cities: [
      { n: probeName, la: 36.0522, lo: -114.7437, p: 1_000_000, r: 1 },
      { n: "Uncrowded city", la: 18, lo: -118.2437, p: 1_000_000, r: 1 },
    ] },
  }));
  await openLabelArbitration(page, posture, "browse", { probe: true });
  const crowded = await measureLabelArbitration(page);
  check(!crowded.error, crowded.error);
  if (crowded.error) return;
  check(!crowded.cityLabels.some((city) => city.name === probeName), "a differently named city drew through a Route Point pill");
  check(crowded.cityLabels.some((city) => city.name === "Uncrowded city"), "the route hid an uncrowded city");

  await page.locator("[data-qa-route-clear]").click();
  await page.waitForFunction(() => document.querySelector(".particle-earth-scene")?.dataset.journeyRouteVisibleLabelCount === "0");
  await waitForFocusToSettle(page);
  const uncrowded = await measureLabelArbitration(page);
  const restored = uncrowded.cityLabels?.find((city) => city.name === probeName);
  check(
    restored && crowded.routeLabels.some((label) => boxesOverlap(label.pillBox, restored.box)),
    `the city must return at a position overlapping a previously visible pill when the route is cleared (city=${JSON.stringify(restored?.box)}, pills=${JSON.stringify(crowded.routeLabels.map((label) => label.pillBox))})`,
  );
}

try {
  for (const fixture of FIXTURES) {
    const url = new URL(
      `/?qaState=journey-routes&qaQuality=high&qaFocusLat=${fixture.lat}&qaFocusLon=${fixture.lon}`,
      baseUrl,
    ).toString();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.locator('[data-scene-ready="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__particleEarthDebug?.()));
    // City data is fetched, so the first frames legitimately have no labels.
    await page.waitForFunction(() => Number(
      document.querySelector(".particle-earth-scene")?.dataset.journeyCityLabelCount ?? 0,
    ) > 0, null, { timeout: 30_000 });
    await page.waitForTimeout(400);

    const opening = await measure(page);
    if (opening.error) throw new Error(`[qa-city-label-anchoring] ${fixture.key}: ${opening.error}`);
    check(
      opening.labelAnchorRadius === opening.surfaceRadius,
      `${fixture.key}: the place-label anchor radius ${opening.labelAnchorRadius} is not the geographic surface radius ${opening.surfaceRadius}`,
    );
    // The offset that keeps the text readable must be a screen-space constant
    // applied after projection - never a different geographic anchor.
    for (const label of opening.labels) {
      check(
        Math.abs(label.text.x - label.anchor.x - TEXT_OFFSET.x) < 0.06
        && Math.abs(label.text.y - label.anchor.y - TEXT_OFFSET.y) < 0.06,
        `${fixture.key}: label "${label.name}" text offset (${(label.text.x - label.anchor.x).toFixed(2)}, ${(label.text.y - label.anchor.y).toFixed(2)}) is not the constant screen-space offset (${TEXT_OFFSET.x}, ${TEXT_OFFSET.y})`,
      );
    }

    for (const zoom of [1, 2, 3]) {
      const state = await setZoom(page, zoom);
      await page.waitForTimeout(220);
      const label = `${fixture.key} @${state.zoom.toFixed(2)}x`;

      let settled = await measure(page);
      if (fixture.key === "dense-coastline" && zoom === 3) {
        settled = await waitForLocalCoastline(page);
        check(
          settled.coastlineSource === "50m-regional+10m-local-natural-earth",
          `${label}: near coastline source is ${settled.coastlineSource}, not the 50m-regional + 10m-local composite source`,
        );
        check(
          settled.coastlineInspection?.source === "focus",
          `${label}: local refinement inspection source is ${settled.coastlineInspection?.source ?? "none"}, not canonical focus`,
        );
        check(
          Math.abs((settled.coastlineInspection?.lat ?? Number.NaN) - fixture.lat) < 0.5
          && Math.abs((settled.coastlineInspection?.lon ?? Number.NaN) - fixture.lon) < 0.5,
          `${label}: local refinement inspected ${JSON.stringify(settled.coastlineInspection)} instead of Shenzhen/PRD focus`,
        );
        check(
          settled.coastlineRegionCenter?.lat === 23
          && settled.coastlineRegionCenter?.lon === 115,
          `${label}: local chunk region center is ${JSON.stringify(settled.coastlineRegionCenter)}, expected (23, 115)`,
        );
        check(
          settled.coastlineActiveChunks.includes("+22_+114")
          && settled.coastlineActiveChunks.length > 0
          && settled.coastlineActiveChunks.length <= 9,
          `${label}: unexpected bounded local chunk set ${JSON.stringify(settled.coastlineActiveChunks)}`,
        );
        check(
          settled.coastlineLocalChunkCache <= 12,
          `${label}: local coastline cache grew to ${settled.coastlineLocalChunkCache} chunks`,
        );
        check(
          settled.coastlineVertices > 0,
          `${label}: 10m local coastline committed no vertices`,
        );
        console.log([
          `[qa-city-label-anchoring] ${fixture.key} local-detail`,
          `source=${settled.coastlineSource}`,
          `inspection=${JSON.stringify(settled.coastlineInspection)}`,
          `region=${JSON.stringify(settled.coastlineRegionCenter)}`,
          `chunks=${settled.coastlineActiveChunks.join(",")}`,
          `vertices=${settled.coastlineVertices}`,
          `cache=${settled.coastlineLocalChunkCache}`,
          `state=${settled.coastlineRefinement}`,
        ].join(" "));
      }
      checkFrame(settled, `${label} settled`);
      checkNoOverlap(settled, `${label} settled`);
      if (fixture.key === "dense-coastline" && zoom === 2) {
        // Regional collision/declutter is allowed to pick a neighboring PRD
        // anchor instead of Shenzhen itself. Grade what the viewer actually
        // reads near the Shenzhen focus rather than requiring one exact city
        // identity to survive the regional label budget.
        const regional = nearestLabel(settled, fixture);
        check(
          Boolean(regional && regional.separation <= 0.8 && containsHanText(regional.label.name)),
          `${label}: nearest rendered PRD label is ${JSON.stringify(regional?.label.name ?? null)} at ${regional?.separation?.toFixed(3) ?? "n/a"}deg, expected Chinese text within 0.8deg of Shenzhen`,
        );
        console.log(`[qa-city-label-anchoring] shenzhen-localization zoom=2 rendered=${JSON.stringify(regional?.label.name ?? null)} separation=${regional?.separation?.toFixed(3) ?? "n/a"}deg`);
      } else if (fixture.key === "dense-coastline" && zoom === 3) {
        // Local zoom has enough budget to require Shenzhen's own label, which
        // proves the same generated city stays Chinese as the tier gets finer.
        const shenzhenLabel = findExactCityLabel(settled, fixture);
        check(
          shenzhenLabel?.name === "深圳",
          `${label}: rendered Shenzhen label is ${JSON.stringify(shenzhenLabel?.name ?? null)}, expected Chinese text 深圳`,
        );
        console.log(`[qa-city-label-anchoring] shenzhen-localization zoom=3 rendered=${JSON.stringify(shenzhenLabel?.name ?? null)}`);
      }
      // #237 asks for Shenzhen / Pearl River Delta specifically, and the lane
      // already runs four fixtures x three zooms x fifteen frames inside a
      // twelve-minute job. Scoping the map measurement to the dense-coastline
      // fixture keeps it in the same page turns the labels already cost.
      const measuresCoastline = fixture.key === "dense-coastline";
      let previousCoastlineSample = null;
      if (measuresCoastline) {
        checkCoastlineFrame(settled, `${label} settled`);
        previousCoastlineSample = settled;
      }

      let nearestSeen = Number.POSITIVE_INFINITY;
      let farthestSeen = 0;
      const observed = [];
      const record = (sample) => {
        for (const item of sample.labels) {
          const ratio = containment(sample, item.anchor);
          if (ratio < nearestSeen) nearestSeen = ratio;
          if (ratio > farthestSeen) farthestSeen = ratio;
        }
        const found = findFixture(sample, fixture);
        if (found) observed.push(containment(sample, found.anchor));
      };
      record(settled);

      // The reported symptom is differential motion during a CONTINUOUS drag,
      // so the pointer goes down once and every intermediate frame is measured
      // while it is still down.
      const origin = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
      const steps = 14;
      const stepPx = (horizonRadians(settled) * 0.9 * settled.interactionRadiusPx) / steps;
      await beginDrag(page, origin);
      for (let step = 1; step <= steps; step += 1) {
        await dragTo(page, { x: origin.x + stepPx * step, y: origin.y });
        // The scene projects label anchors inside requestAnimationFrame, so
        // reading straight after a pointermove returns the PREVIOUS frame.
        // Every fixture waits for the frame its own pointermove produced;
        // gating this on the coastline fixture made the other three sample a
        // stale mixture of rotations, so the frames that carry a label out to
        // the limb were silently never measured and the outward-coverage
        // reading varied run to run on an identical bundle.
        await waitForRenderedFrame(page);
        const sample = await measure(page);
        checkFrame(sample, `${label} drag step ${step}`);
        record(sample);
        if (measuresCoastline) {
          checkCoastlineFrame(sample, `${label} drag step ${step}`);
          checkMotionPair(previousCoastlineSample, sample, `${label} drag step ${step}`);
          previousCoastlineSample = sample;
        }
      }
      const dragged = await measure(page);
      // Drag back so the next zoom starts from the same framing.
      for (let step = steps - 1; step >= 0; step -= 1) {
        await dragTo(page, { x: origin.x + stepPx * step, y: origin.y });
      }
      await endDrag(page, origin);
      await page.waitForTimeout(200);

      const rotated = Math.abs(dragged.rotationY - settled.rotationY);
      // A drag that silently rotated nothing would make every assertion above
      // pass on fourteen copies of one frame, so the gesture is verified.
      check(
        rotated > 0.05,
        `${label}: dragging ${(stepPx * steps).toFixed(0)}px rotated the globe by ${rotated.toFixed(4)} rad - the gesture never reached the canvas`,
      );

      // #196 QA asks for each fixture to be measured centred, well off-centre
      // and near the visible limb. That is stated as a spread rather than three
      // fixed rings: which individual place survives #79 collision in a given
      // frame is the collision budget's business, and at max zoom the globe is
      // wider than the window so its limb genuinely cannot be reached.
      const reachable = reachableContainment(settled);
      check(
        nearestSeen <= CENTRED_WITHIN,
        `${label}: no place label was measured near the view centre across ${steps + 1} frames; nearest was ${nearestSeen.toFixed(3)}`,
      );
      check(
        farthestSeen >= reachable * OUTWARD_COVERAGE,
        `${label}: place labels only ever reached ${farthestSeen.toFixed(3)} of the silhouette across ${steps + 1} frames, short of ${(reachable * OUTWARD_COVERAGE).toFixed(3)} - ${reachable.toFixed(3)} was reachable in this framing`,
      );

      if (measuresCoastline) {
        console.log([
          `[qa-city-label-anchoring] ${fixture.key} map-vs-label @${settled.zoom.toFixed(2)}x`,
          `coastlineLod=${settled.coastlineLod}`,
          `coastlineSemanticRadius=${settled.coastlineSemanticRadius}`,
          `surfaceRadius=${settled.surfaceRadius}`,
          `projectionSpace=${settled.projectionSpace}`,
          `coastlineVertexRadius=${settled.coastline ? settled.coastline.radius : "n/a"}`,
          `coastlineVertex=${settled.coastline ? `(${settled.coastline.lat}, ${settled.coastline.lon})` : "n/a"}`,
          `coastlineContainment=${settled.coastline ? containment(settled, settled.coastline.anchor).toFixed(4) : "n/a"}`,
          `pairsSoFar=${motionPairs}`,
          `unpairedSoFar=${motionSkipped}`,
          `stalledSoFar=${motionStalled}`,
          `widestStepPx=${widestStepPx.toFixed(2)}`,
          `worstMotionExcessPx=${worstMotion.excessPx === -Infinity ? "n/a" : worstMotion.excessPx.toFixed(3)}`,
        ].join(" "));
      }

      console.log([
        `[qa-city-label-anchoring] ${fixture.key}`,
        `zoom=${settled.zoom.toFixed(3)}`,
        `labels=${settled.labels.length}`,
        `silhouettePx=${settled.silhouettePx.toFixed(1)}`,
        `offAxisAllowance=${offAxisAllowance(settled).toFixed(4)}`,
        `reachable=${reachable.toFixed(3)}`,
        `rotated=${rotated.toFixed(3)}rad`,
        `fixture=${observed.length > 0 ? `${Math.min(...observed).toFixed(3)}..${Math.max(...observed).toFixed(3)}` : "not rendered"}`,
        `spread=${nearestSeen.toFixed(3)}..${farthestSeen.toFixed(3)}`,
      ].join(" "));
    }

    // #196 acceptance: clicking a place name focuses the place it claimed.
    // The label anchor and the focus signal are projected by two different
    // subsystems, so their agreement after the focus settles is the check that
    // the click does not reveal a hidden geographic mismatch.
    await setZoom(page, 3);
    await page.waitForTimeout(220);
    const beforeClick = await measure(page);
    // The scene ignores a label activation while any pointer is still tracked,
    // so the drag pointer is explicitly released before clicking. Without this
    // a click is swallowed silently and the measurement below runs against the
    // place that was never focused.
    await canvasOf(page).evaluate((node) => {
      for (const type of ["pointerup", "pointercancel"]) {
        node.dispatchEvent(new PointerEvent(type, {
          bubbles: true,
          button: 0,
          buttons: 0,
          isPrimary: true,
          pointerId: 71,
          pointerType: "mouse",
        }));
      }
    });
    await page.waitForTimeout(120);
    // Choosing the label and activating it happen in ONE page turn. The label
    // pool is rewritten every frame, so selecting an element in Node and
    // clicking it in a second round trip can activate a recycled element - or
    // nothing at all, silently.
    const activateNearestLabel = (viewCentre) => page.evaluate((centre) => {
      let best = null;
      for (const element of document.querySelectorAll(".particle-earth-city")) {
        if (element.style.display === "none") continue;
        const x = Number(element.dataset.anchorX);
        const y = Number(element.dataset.anchorY);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const distance = Math.hypot(x - centre.x, y - centre.y);
        if (!best || distance < best.distance) {
          best = { distance, element, name: element.textContent ?? "" };
        }
      }
      if (!best) return null;
      best.element.dispatchEvent(new PointerEvent("pointerup", {
        bubbles: true,
        button: 0,
        clientX: Number(best.element.dataset.anchorX),
        clientY: Number(best.element.dataset.anchorY),
        isPrimary: true,
        pointerId: 73,
        pointerType: "mouse",
      }));
      return {
        name: best.name,
        lat: Number(best.element.dataset.cityLat),
        lon: Number(best.element.dataset.cityLon),
      };
    }, viewCentre);

    // Activation is confirmed rather than assumed. A swallowed click leaves the
    // globe on its original framing, and every measurement after it would then
    // be describing a place nobody clicked.
    let target = null;
    for (let attempt = 0; attempt < 3 && !target; attempt += 1) {
      const candidate = await activateNearestLabel(beforeClick.centre);
      if (!candidate) break;
      for (let poll = 0; poll < 12; poll += 1) {
        const state = await measure(page);
        if (
          Math.abs(state.focus.lat - candidate.lat) < 0.0002
          && Math.abs(state.focus.lon - candidate.lon) < 0.0002
        ) {
          target = candidate;
          break;
        }
        await page.waitForTimeout(120);
      }
    }
    check(Boolean(target), `${fixture.key}: no place label at max zoom accepted an activation`);
    if (target) {
      // Focusing a picked point flies the globe and drops it to a low zoom for
      // the flight. Zooming before the flight ends would cancel it - a wheel
      // claims manual interaction - and measure a half-finished framing.
      const settledFocus = await waitForFocusToSettle(page);
      // The label claimed a latitude/longitude; the app now says which one it
      // focused. This half of the acceptance does not depend on that label
      // surviving the coarse tier the flight passes through.
      check(
        Math.abs(settledFocus.focus.lat - target.lat) < 0.0002
        && Math.abs(settledFocus.focus.lon - target.lon) < 0.0002,
        `${fixture.key}: clicking "${target.name}" at (${target.lat}, ${target.lon}) settled on (${settledFocus.focus.lat}, ${settledFocus.focus.lon})`,
      );
      // The other half - no visible jump - needs the label on screen. Which
      // zoom renders it depends on the place's tier and on #79 collision, so
      // every supported zoom is tried before giving up.
      let afterClick = settledFocus;
      let focused = findFixture(settledFocus, { lat: target.lat, lon: target.lon });
      checkFrame(settledFocus, `${fixture.key} after click, settled`);
      // The flight ends at a low zoom, where the coarse tier shows only the
      // largest places. Zoom back in ANCHORED ON THE FOCUS SIGNAL so the place
      // that was just focused stays where it is while its tier becomes visible.
      for (const zoom of [2, 3]) {
        if (focused) break;
        const anchor = { x: afterClick.focus.x, y: afterClick.focus.y };
        await setZoom(page, zoom, Number.isFinite(anchor.x) ? anchor : null);
        await page.waitForTimeout(600);
        afterClick = await measure(page);
        checkFrame(afterClick, `${fixture.key} after click @${zoom}x`);
        focused = findFixture(afterClick, { lat: target.lat, lon: target.lon });
      }
      const drift = focused
        ? Math.hypot(
          afterClick.focus.x - focused.anchor.x,
          afterClick.focus.y - focused.anchor.y,
        )
        : null;
      if (drift !== null) {
        check(
          drift <= FOCUS_MATCH_TOLERANCE_PX,
          `${fixture.key}: clicking "${target.name}" focused a point ${drift.toFixed(2)}px from where the label claimed it was (limit ${FOCUS_MATCH_TOLERANCE_PX}px)`,
        );
      }
      console.log([
        `[qa-city-label-anchoring] ${fixture.key} click "${target.name}"`,
        `clicked=(${target.lat}, ${target.lon})`,
        `focused=(${settledFocus.focus.lat}, ${settledFocus.focus.lon})`,
        `measuredAtZoom=${afterClick ? afterClick.zoom.toFixed(2) : "n/a"}`,
        `focusToLabelPx=${drift === null ? "label not re-rendered at any zoom" : drift.toFixed(3)}`,
      ].join(" "));
    }
  }

  // #16 reopened: inspect the actual rendered text at both regional and local
  // zoom around Hong Kong too, reusing this lane instead of adding another CI
  // owner. The DOM text is what the viewer reads; candidate ids alone are not
  // localization evidence.
  const hongKong = { lat: 22.27832, lon: 114.17469 };
  await page.goto(new URL(
    `/?qaState=journey-routes&qaQuality=high&qaFocusLat=${hongKong.lat}&qaFocusLon=${hongKong.lon}`,
    baseUrl,
  ).toString(), { waitUntil: "domcontentloaded" });
  await page.locator('[data-scene-ready="true"]').waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => Number(
    document.querySelector(".particle-earth-scene")?.dataset.journeyCityLabelCount ?? 0,
  ) > 0, null, { timeout: 30_000 });
  await waitForFocusToSettle(page);
  for (const zoom of [2, 3]) {
    // Keep the named-place fixture in frame after manual zoom ownership starts.
    // A missing or different focus must fail, never fall back to screen centre.
    await setZoom(page, zoom, { kind: "focus", ...hongKong });
    await page.waitForTimeout(300);
    const localized = await measure(page);
    const rendered = findExactCityLabel(localized, hongKong);
    check(
      rendered?.name === "香港",
      `hong-kong-localization @${zoom}x: rendered label is ${JSON.stringify(rendered?.name ?? null)}, expected Chinese text 香港`,
    );
    console.log(`[qa-city-label-anchoring] hong-kong-localization zoom=${zoom} rendered=${JSON.stringify(rendered?.name ?? null)}`);
  }

  // #154 residual: same-centre evidence for every representative local-10m
  // coverage region. These captures are review artifacts; assertions use the
  // scene's own bounded-refinement debug contract rather than pixel heuristics.
  await mkdir("artifacts/coastline-refinement", { recursive: true });
  for (const fixture of COASTLINE_DETAIL_FIXTURES) {
    await page.goto(new URL(
      `/?qaState=journey-routes&qaQuality=high&qaFocusLat=${fixture.lat}&qaFocusLon=${fixture.lon}`,
      baseUrl,
    ).toString(), { waitUntil: "domcontentloaded" });
    await page.locator('[data-scene-ready="true"]').waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__particleEarthDebug?.()));
    await page.waitForTimeout(350);
    const opening = await measure(page);
    const anchor = { x: opening.focus.x, y: opening.focus.y };
    for (const level of [
      { key: "regional", zoom: 1.8, local: false },
      { key: "near", zoom: 2.4, local: true },
      { key: "max", zoom: 3, local: true },
    ]) {
      await setZoom(page, level.zoom, anchor);
      await page.waitForTimeout(250);
      const sample = level.local ? await waitForLocalCoastline(page) : await measure(page);
      if (level.local) {
        check(
          sample.coastlineSource === "50m-regional+10m-local-natural-earth",
          `${fixture.key}/${level.key}: unexpected coastline source ${sample.coastlineSource}`,
        );
        check(
          sample.coastlineActiveChunks.includes(fixture.primaryChunk)
            && sample.coastlineActiveChunks.length <= 9,
          `${fixture.key}/${level.key}: unexpected active chunks ${JSON.stringify(sample.coastlineActiveChunks)}`,
        );
        check(
          sample.coastlineLocalChunkCache <= 12,
          `${fixture.key}/${level.key}: local cache grew to ${sample.coastlineLocalChunkCache}`,
        );
        check(
          sample.coastlineLocalVertices > 0 && sample.coastlineLocalVertices <= 12_000,
          `${fixture.key}/${level.key}: local vertex budget is ${sample.coastlineLocalVertices}`,
        );
        check(
          Math.abs((sample.coastlineInspection?.lat ?? Number.NaN) - fixture.lat) < 0.5
            && Math.abs((sample.coastlineInspection?.lon ?? Number.NaN) - fixture.lon) < 0.5,
          `${fixture.key}/${level.key}: inspected ${JSON.stringify(sample.coastlineInspection)} instead of the canonical fixture`,
        );
      }
      await page.screenshot({
        path: `artifacts/coastline-refinement/${fixture.key}-${level.key}.png`,
        fullPage: false,
      });
      console.log([
        `[qa-city-label-anchoring] coastline-detail ${fixture.key}/${level.key}`,
        `zoom=${sample.zoom.toFixed(3)}`,
        `source=${sample.coastlineSource}`,
        `chunks=${sample.coastlineActiveChunks.join(",")}`,
        `localVertices=${sample.coastlineLocalVertices}`,
        `totalVertices=${sample.coastlineVertices}`,
        `cache=${sample.coastlineLocalChunkCache}`,
        `state=${sample.coastlineRefinement}`,
      ].join(" "));
    }
  }

  // -------------------------------------------------------------------------
  // #374: Route Point labels and Place Labels arbitrate through ONE policy.
  //
  // The fixture route is synthetic topology, not an itinerary: two records at
  // the SAME coordinates, two records that share a label at DIFFERENT
  // coordinates, and a label that repeats a real Place Label. Nothing here may
  // remove a city from the dataset, merge two records or move an anchor.
  // -------------------------------------------------------------------------
  for (const posture of LABEL_ARBITRATION_POSTURES) {
    const labelContext = await browser.newContext({
      viewport: posture.viewport,
      deviceScaleFactor: posture.deviceScaleFactor,
      isMobile: posture.compact,
      hasTouch: posture.compact,
    });
    const labelPage = await labelContext.newPage();
    labelPage.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    labelPage.on("pageerror", (error) => pageErrors.push(error.message));
    await labelPage.route("**/api/auth/get-session", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: "null",
    }));
    try {
      for (const stage of posture.stages) {
        await openLabelArbitration(labelPage, posture, stage);
        const sample = await measureLabelArbitration(labelPage);
        const where = `${posture.key}/${stage}`;
        if (sample.error) {
          check(false, `${where}: ${sample.error}`);
          continue;
        }
        checkLabelArbitrationFrame(sample, where);

        // Determinism: identical input, identical arbitration. Only meaningful
        // on a still globe, so it is scoped to the reduced-motion postures -
        // an animating scene legitimately reads two different frames.
        if (posture.motion === "reduced") {
          const repeat = await measureLabelArbitration(labelPage);
          check(
            !repeat.error
              && JSON.stringify(repeat.routeLabels.map((label) => label.pointIndex))
                === JSON.stringify(sample.routeLabels.map((label) => label.pointIndex)),
            `${where}: the same still frame arbitrated a different label set (${JSON.stringify(sample.routeLabels.map((label) => label.pointIndex))} then ${JSON.stringify(repeat.routeLabels?.map((label) => label.pointIndex))})`,
          );
        }

        const visible = new Set(sample.routeLabels.map((label) => label.pointIndex));
        if (posture.compact) {
          // Stricter mobile density: only the attended record and the route's
          // own endpoints, never an intermediate.
          check(
            sample.routeLabels.length <= 3,
            `${where}: ${sample.routeLabels.length} route labels exceed the compact budget`,
          );
          check(
            !visible.has(2) && !visible.has(3),
            `${where}: intermediate labels ${JSON.stringify([...visible])} survived the compact posture`,
          );
        } else if (stage === "browse") {
          // The chosen record wins the shared anchor; its twin keeps its own
          // record identity without stacking a second name on one place.
          check(
            visible.has(1) && !visible.has(0),
            `${where}: the same-coordinate pair rendered ${JSON.stringify([...visible])} instead of only the chosen record`,
          );
          // Same label, different coordinates: both stay.
          check(
            visible.has(4),
            `${where}: the distant Route Point sharing the label "Los Angeles" lost its own label`,
          );
        } else if (stage === "current") {
          check(
            visible.has(2),
            `${where}: the narrative current Route Point has no label (${JSON.stringify([...visible])})`,
          );
        } else if (stage === "rewound") {
          check(
            !visible.has(3) && !visible.has(4),
            `${where}: a label was revealed ahead of the Rewind (${JSON.stringify([...visible])})`,
          );
        }
        console.log([
          `[qa-city-label-anchoring] label-arbitration ${where}`,
          `routeLabels=${JSON.stringify(sample.routeLabels.map((label) => label.pointIndex))}`,
          `cityLabels=${sample.cityLabelCount}`,
          `redundant=${sample.redundantCount}`,
          `dpr=${sample.devicePixelRatio}`,
        ].join(" "));
      }

      // Acceptance 2, positively. The containment tier that makes Los Angeles a
      // Place Label candidate at all opens at regional zoom, so the repetition
      // this policy exists to resolve is reproduced there rather than hoped for
      // at the fixture's opening zoom.
      if (!posture.compact) {
        await openLabelArbitration(labelPage, posture, "browse");
        await setZoom(labelPage, 2.2);
        await waitForFocusToSettle(labelPage);
        await waitForPlaceLabelsToSettle(labelPage);
        const zoomed = await measureLabelArbitration(labelPage);
        const where = `${posture.key}/zoomed`;
        if (zoomed.error) {
          check(false, `${where}: ${zoomed.error}`);
        } else {
          checkLabelArbitrationFrame(zoomed, where);
          check(
            zoomed.routeLabels.some((label) => label.pointIndex === 1),
            `${where}: the chosen Los Angeles Route Point has no label (${JSON.stringify(zoomed.routeLabels.map((label) => label.pointIndex))})`,
          );
          check(
            zoomed.redundantCount >= 1,
            `${where}: no Place Label was suppressed as a repetition, so this frame proves nothing about acceptance 2 (${zoomed.cityLabelCount} Place Labels rendered)`,
          );
          console.log([
            `[qa-city-label-anchoring] label-arbitration ${where}`,
            `routeLabels=${JSON.stringify(zoomed.routeLabels.map((label) => label.pointIndex))}`,
            `cityLabels=${zoomed.cityLabelCount}`,
            `redundant=${zoomed.redundantCount}`,
          ].join(" "));
        }
      }
      await labelPage.screenshot({
        path: `artifacts/label-arbitration/${posture.key}.png`,
        fullPage: false,
      });
      if (posture.key === "desktop") await checkCityYieldsToRoutePill(labelPage, posture);
    } finally {
      await labelContext.close();
    }
  }

  if (pageErrors.length > 0 || consoleErrors.length > 0) {
    failures.push(`page errors: ${JSON.stringify({ pageErrors, consoleErrors })}`);
  }
  // A pass that compared nothing would report zero failures, so the number of
  // comparable steps is itself an assertion.
  check(
    motionPairs >= MIN_MOTION_PAIRS,
    `only ${motionPairs} drag steps compared coastline motion against a place label within ${MAX_PAIR_SEPARATION_DEG} degrees that actually moved (${motionSkipped} unpaired, ${motionStalled} stalled on an unchanged frame); at least ${MIN_MOTION_PAIRS} are required for the measurement to mean anything`,
  );
  // The widest step measured bounds how much differential motion this pass
  // could have detected at all.
  check(
    widestStepPx >= 5,
    `the widest paired drag step moved a place label only ${widestStepPx.toFixed(2)}px, too little for a differential of a few percent to be visible above the ${MOTION_FLOOR_PX}px floor`,
  );
  console.log([
    `[qa-city-label-anchoring] map-vs-label:`,
    `${motionPairs} paired drag steps,`,
    `${motionSkipped} unpaired,`,
    `${motionStalled} stalled,`,
    `widest step ${widestStepPx.toFixed(2)}px,`,
    `worst motion ratio ${(worstMotionRatio.ratio * 100).toFixed(3)}% (${worstMotionRatio.detail}),`,
    `worst motion excess ${worstMotion.excessPx === -Infinity ? "n/a" : `${worstMotion.excessPx.toFixed(3)}px`}`,
    `(${worstMotion.where}${worstMotion.detail ? `, ${worstMotion.detail}` : ""}),`,
    `worst coastline containment ${worstCoastlineContainment.ratio.toFixed(4)}`,
    `(${worstCoastlineContainment.where})`,
  ].join(" "));
  console.log([
    `[qa-city-label-anchoring] ${checks} checks,`,
    `${failures.length} failed,`,
    `${framesMeasured} frames,`,
    `${labelsMeasured} label measurements,`,
    `worst containment ${worstContainment.ratio.toFixed(4)}`,
    `(${worstContainment.where}${worstContainment.name ? `, "${worstContainment.name}"` : ""})`,
  ].join(" "));
  if (failures.length > 0) {
    throw new Error(`[qa-city-label-anchoring] ${failures.join("; ")}`);
  }
  console.log("[qa-city-label-anchoring] place labels and the coastline share one Earth at every zoom and through continuous drag");
} finally {
  await context.close();
  await browser.close();
}
