// #252 Semantic Earth Dive QA.
//
// The product claim is that moving from the particle Earth into detailed
// geography is zoom navigation, not a mode switch. Three things have to be true
// in a real browser for that claim to hold, and none of them is visible in a
// screenshot or in a unit test:
//
//   1. the wheel alone walks `data-earth-dive` through every stage in order and
//      back again - no click on the fallback control, no stage skipped;
//   2. the place the user is looking at does not move when ownership transfers;
//   3. a detail surface that cannot load leaves the particle Earth fully usable,
//      with no loading dialog and no premature reveal.
//
// The second one is a measurement, and it has to compare the TWO RENDERERS -
// not one renderer against itself. Both publish the two screen-space
// quantities #252 section 2 asks for, in the same unit and the same frame of
// reference: where the focused anchor lands in viewport CSS pixels, and how
// many of those pixels a degree of LATITUDE spans there. The particle Earth
// reads them from the shared projection frame its place labels use; the detail
// map reads them from MapLibre's own `project`. Latitude is deliberate: a
// degree of longitude shrinks with latitude, so a north-south probe measures
// how large the world is drawn rather than where the anchor sits on it.
//
// Comparing the map to the map would report a perfect handoff even if the
// particle Earth were visibly a different scale at the ownership edge, which is
// exactly the mistake this lane exists to make impossible.
import { launchQaBrowser } from "./qa-browser.mjs";
import { matchesCameraHandback } from "./qa-camera-handback.mjs";
import { acknowledgedDiveWheel, hasPublishedDiveReveal, nextDiveFixtureInput } from "./qa-earth-dive-input.mjs";

const baseUrl = process.env.QA_BASE_URL ?? "http://127.0.0.1:4173";
// The anchor this lane measures is a Route Point of a Journey the fixture
// mounts - the thing #252 says must not move - not an arbitrary coordinate.
// The fixture publishes which one it focused, and the lane checks that the
// place both renderers are holding is that Route Point's own position.
const qaUrl = (focus, motion = "animate", policy = "default", scope = "owner") => new URL(
  `/?qaState=earth-dive&qaMotion=${motion}${focus === "route" ? "&qaFocus=route" : ""}${policy === "particle-only" ? "&qaPolicy=particle-only" : ""}${scope === "share" ? "&qaScope=share" : ""}`,
  baseUrl,
).toString();

// The stated tolerances for the handoff, matching #252's measurement goals.
const ANCHOR_TOLERANCE_PX = 2;
const LOCAL_SCALE_TOLERANCE = 0.03;
// Wheel deltas. The approach is coarse because the particle band is wide, but
// the blend band is only a third of `local` and one coarse notch can cross the
// whole of it - so the last part of the descent, and the commit itself, use a
// step small enough to park inside the band and to keep the deliberate zoom
// inside the measurement interval small.
const APPROACH_WHEEL_DELTA = -120;
const FINE_WHEEL_DELTA = -10;
const RETREAT_WHEEL_DELTA = 240;
const VIEWPORT = { width: 1440, height: 1024 };

const QA_PAINT_STYLE = {
  version: 8,
  name: "QA painted detailed-earth style",
  sources: {},
  // A background layer paints every framebuffer quadrant synchronously and has
  // no source/tile readiness of its own. The runtime evidence reads actual RGBA
  // pixels from MapLibre's drawing buffer, so this fixture grades full-surface
  // paint rather than whether an arbitrary GeoJSON feature happened to load.
  layers: [{
    id: "qa-paint-surface",
    type: "background",
    paint: { "background-color": "#173d43", "background-opacity": 1 },
  }],
};
const MAP_STYLE_PATTERN = /\/api\/mapstyle\?path=styles(?:%2F|\/)fiord(?:$|&)/i;

const browser = await launchQaBrowser({
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

function particleCanvas(page) {
  return page.locator('canvas[data-three-scene="particle-earth"]');
}

/**
 * Where to put a real wheel so it reaches whichever surface currently owns the
 * gestures. Every wheel in this lane is a REAL wheel, so the receiving surface
 * is decided by hit testing rather than by the lane - the ownership contract is
 * graded rather than assumed.
 *
 * The point cannot simply be the canvas centre: the globe draws its place
 * labels as DOM text above the canvas, and a wheel over one of those never
 * reaches the canvas listener at all. So the point is re-resolved before every
 * step by walking outwards from the centre until hit testing lands on a
 * surface that steers - the particle canvas, or the detail map once it owns the
 * view. A label that drifts under the cursor mid-gesture therefore costs one
 * step rather than the run.
 */
async function gesturePoint(page, fallback = null) {
  const resolved = await page.evaluate(() => {
    const canvas = document.querySelector('canvas[data-three-scene="particle-earth"]');
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const steers = (element) => Boolean(
      element === canvas
      || (element instanceof Element && element.closest(".detailed-earth-map")),
    );
    for (let radius = 0; radius <= 200; radius += 20) {
      for (let arm = 0; arm < 8; arm += 1) {
        const angle = (arm * Math.PI) / 4;
        const x = centre.x + Math.cos(angle) * radius;
        const y = centre.y + Math.sin(angle) * radius;
        if (x < 8 || y < 8 || x > window.innerWidth - 8 || y > window.innerHeight - 8) continue;
        const hit = document.elementFromPoint(x, y);
        if (!steers(hit)) continue;
        return {
          x,
          y,
          hit: { tag: hit.tagName, className: hit.getAttribute("class") },
        };
      }
    }
    return null;
  });
  if (resolved) return resolved;
  if (fallback) return fallback;
  throw new Error("no point on the globe reaches a surface that steers");
}

function wheelAt(page, point, deltaY) {
  return acknowledgedDiveWheel(page, point, deltaY);
}

/** The Route Point the fixture focused, straight from its own published marker. */
async function readRoutePoint(page) {
  return page.evaluate(() => {
    const marker = document.querySelector("[data-qa-earth-dive-route-point]");
    if (!marker) return null;
    const scene = document.querySelector(".particle-earth-scene");
    return {
      journeyId: marker.dataset.journeyId ?? null,
      id: marker.dataset.routePointId ?? null,
      lat: Number(marker.dataset.routePointLat),
      lon: Number(marker.dataset.routePointLon),
      focusShape: document.querySelector(".living-atlas")?.dataset?.qaEarthDiveFocus ?? null,
      focusPointLat: scene?.dataset?.focusPointLat ?? null,
      focusPointLon: scene?.dataset?.focusPointLon ?? null,
    };
  });
}

/** Resolve a pointer-reachable sample inside the Route Point's 44px hit area. */
async function activateDetailedRoutePoint(page, routePoint, { refocused = false } = {}) {
  const target = await page.evaluate(async ({ lon, lat }) => {
    // The capture-phase activation re-projects with the camera at click time
    // and a 22px radius, so a still-easing camera makes the sampled point stale
    // before the pointer lands. Sample only once the projection holds across two
    // consecutive animation frames (bounded; instability is reported, not hidden).
    const project = () => window.__detailedEarthMapProject?.(lon, lat) ?? null;
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    let previous = project();
    let stableFrames = 0;
    let frames = 0;
    for (; frames < 120 && stableFrames < 2; frames += 1) {
      await nextFrame();
      const current = project();
      const steady = Boolean(
        previous && current
        && Math.abs(current.x - previous.x) < 0.5
        && Math.abs(current.y - previous.y) < 0.5
      );
      stableFrames = steady ? stableFrames + 1 : 0;
      previous = current;
    }
    const stability = { stable: stableFrames >= 2, frames };
    const projected = project();
    if (!projected || !Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return null;

    // Floating Atlas chrome can legitimately cover the centre of a rendered
    // marker. A real user still has the remainder of the 44px hit target, so
    // probe only inside that same radius and require the sampled point to hit
    // the Detailed Earth surface before dispatching the real pointer click.
    // This keeps the QA bound to actual browser hit testing instead of calling
    // the activation callback or MapLibre event machinery directly.
    const samples = [{ x: projected.x, y: projected.y }];
    for (const radius of [8, 14, 20]) {
      for (let arm = 0; arm < 8; arm += 1) {
        const angle = (arm * Math.PI) / 4;
        samples.push({
          x: projected.x + Math.cos(angle) * radius,
          y: projected.y + Math.sin(angle) * radius,
        });
      }
    }
    for (const sample of samples) {
      if (
        sample.x < 0 || sample.y < 0
        || sample.x >= window.innerWidth || sample.y >= window.innerHeight
      ) continue;
      const hit = document.elementFromPoint(sample.x, sample.y);
      if (hit instanceof Element && hit.closest(".detailed-earth-map")) {
        return {
          ...sample,
          projected,
          stability,
          hit: { tag: hit.tagName, className: hit.getAttribute("class") },
        };
      }
    }
    const centreHit = document.elementFromPoint(projected.x, projected.y);
    return {
      ...projected,
      projected,
      stability,
      blocked: true,
      hit: centreHit instanceof Element
        ? { tag: centreHit.tagName, className: centreHit.getAttribute("class") }
        : null,
    };
  }, routePoint);
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
    throw new Error(`Detailed Earth did not publish a projection for Route Point ${routePoint.id}`);
  }
  if (target.blocked) {
    throw new Error(`Detailed Earth Route Point ${routePoint.id} has no pointer-reachable sample inside its 44px hit area: ${JSON.stringify(target)}`);
  }
  await page.mouse.click(target.x, target.y);
  const expected = `${routePoint.journeyId}:${routePoint.id}`;
  try {
    await page.waitForFunction((value) => (
      document.querySelector("[data-qa-earth-dive-activated-route-point]")
        ?.getAttribute("data-qa-earth-dive-activated-route-point") === value
    ), expected, { timeout: 5_000 });
  } catch (error) {
    const atFailure = await page.evaluate(({ lon, lat }) => {
      const atlas = document.querySelector(".living-atlas");
      return {
        projected: window.__detailedEarthMapProject?.(lon, lat) ?? null,
        activated: document.querySelector("[data-qa-earth-dive-activated-route-point]")
          ?.getAttribute("data-qa-earth-dive-activated-route-point") ?? null,
        focusRevision: atlas?.getAttribute("data-qa-earth-dive-focus-revision") ?? null,
        focusSettled: atlas?.getAttribute("data-qa-earth-dive-focus-settled") ?? null,
        focusSettledRevision: atlas?.getAttribute("data-qa-earth-dive-focus-settled-revision") ?? null,
      };
    }, routePoint).catch(() => null);
    throw new Error(
      `Detailed Earth Route Point ${routePoint.id} click did not activate: `
      + JSON.stringify({ expected, refocused, target, atFailure }),
      { cause: error },
    );
  }
  return {
    target,
    activated: await page.locator("[data-qa-earth-dive-activated-route-point]")
      .getAttribute("data-qa-earth-dive-activated-route-point"),
  };
}

async function hitTarget(page, point) {
  return page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    return element instanceof Element
      ? { tag: element.tagName, className: element.getAttribute("class") }
      : null;
  }, point);
}

async function readDive(page) {
  return page.evaluate(() => {
    const section = document.querySelector(".living-atlas-globe");
    const host = document.querySelector('[data-persistent-earth-host]');
    const scene = document.querySelector(".particle-earth-scene");
    const map = document.querySelector(".detailed-earth-map");
    return {
      stage: section?.getAttribute("data-earth-dive") ?? null,
      owner: section?.getAttribute("data-earth-dive-owner") ?? null,
      earthMode: section?.getAttribute("data-earth-mode") ?? null,
      earthPolicy: section?.getAttribute("data-earth-policy") ?? null,
      semanticZoom: scene?.getAttribute("data-semantic-zoom") ?? null,
      quality: scene?.dataset?.quality ?? null,
      mapConstructionCount: window.__detailedEarthMapConstructionCount ?? 0,
      mapRemovalCount: window.__detailedEarthMapRemovalCount ?? 0,
      mapDomCount: document.querySelectorAll(".detailed-earth-map").length,
      mapCanvasCount: document.querySelectorAll(".maplibregl-canvas").length,
      cameraHandbackLat: scene?.dataset?.cameraHandbackLat ? Number(scene.dataset.cameraHandbackLat) : null,
      cameraHandbackLon: scene?.dataset?.cameraHandbackLon ? Number(scene.dataset.cameraHandbackLon) : null,
      cameraHandbackErrorPx: scene?.dataset?.cameraHandbackErrorPx ? Number(scene.dataset.cameraHandbackErrorPx) : null,
      diveIntentLabel: document.querySelector('[data-earth-dive-intent="true"]')?.getAttribute("aria-label") ?? null,
      blendMs: section instanceof HTMLElement ? section.style.getPropertyValue("--earth-dive-blend-ms") : null,
      localProgress: scene?.dataset?.localProgress ?? null,
      mapZoom: map?.dataset?.handoffZoom ? Number(map.dataset.handoffZoom) : null,
      mapCameraObservation: map?.dataset?.mapCameraObservation ?? null,
      interactive: host?.getAttribute("data-interactive") ?? null,
      readiness: map?.getAttribute("data-map-readiness") ?? null,
      mapError: map?.getAttribute("data-map-error") ?? null,
      journeyOverlayReady: map?.getAttribute("data-journey-overlay-ready") ?? null,
      journeyOverlayRevision: map?.getAttribute("data-journey-overlay-revision") ?? null,
      journeyOverlayJourneyId: map?.getAttribute("data-journey-overlay-journey-id") ?? null,
      journeyOverlayPointCount: Number(map?.getAttribute("data-journey-overlay-point-count") ?? 0),
      journeyOverlayStopCount: Number(map?.getAttribute("data-journey-overlay-stop-count") ?? 0),
      journeyOverlayPassthroughCount: Number(map?.getAttribute("data-journey-overlay-passthrough-count") ?? 0),
      journeyOverlayFeatureCount: Number(map?.getAttribute("data-journey-overlay-feature-count") ?? 0),
      journeyOverlaySourceJourneyCount: Number(map?.getAttribute("data-journey-overlay-source-journey-count") ?? 0),
      mapLoadCount: Number(map?.getAttribute("data-map-load-count") ?? 0),
      mapLoadSource: map?.getAttribute("data-map-load-source") ?? null,
      mapRenderCount: Number(map?.getAttribute("data-map-render-count") ?? 0),
      mapIdleCount: Number(map?.getAttribute("data-map-idle-count") ?? 0),
      mapResizeCount: Number(map?.getAttribute("data-map-resize-count") ?? 0),
      revealRevision: Number(map?.getAttribute("data-map-reveal-revision") ?? 0),
      postSyncRenderRevision: Number(map?.getAttribute("data-map-post-sync-render-revision") ?? 0),
      revealStage: map?.getAttribute("data-map-reveal-stage") ?? null,
      revealReason: map?.getAttribute("data-map-reveal-reason") ?? null,
      revealSync: map?.getAttribute("data-map-reveal-sync") ?? null,
      hostRect: map?.getAttribute("data-map-host-rect") ?? null,
      canvasCss: map?.getAttribute("data-map-canvas-css") ?? null,
      canvasBuffer: map?.getAttribute("data-map-canvas-buffer") ?? null,
      paintQuadrants: map?.getAttribute("data-map-paint-quadrants") ?? null,
      revealCameraBefore: map?.getAttribute("data-map-reveal-camera-before") ?? null,
      revealCameraAfter: map?.getAttribute("data-map-reveal-camera-after") ?? null,
      particleZoom: window.__particleEarthDebug?.().zoom ?? null,
      particleRotationX: window.__particleEarthDebug?.().rotationX ?? null,
      particleRotationY: window.__particleEarthDebug?.().rotationY ?? null,
    };
  });
}

async function measureIdleDiveScheduler(page, expectedStage) {
  // Wait for the renderer and React commit, then sample actual animation
  // frames. No delay stands in for readiness and no other renderer's rAF is
  // counted: this probe belongs only to LivingAtlasGlobe's Dive scheduler.
  const inputKeys = ["focusRevision", "focusAnchorViewportX", "focusAnchorViewportY", "focusAnchorScale", "semanticZoom", "localProgress"];
  const captureInputs = () => page.evaluate((keys) => {
    const scene = document.querySelector(".particle-earth-scene");
    return {
      frameRevision: scene?.dataset.sceneFrameRevision,
      ...Object.fromEntries(keys.map((key) => [key, scene?.dataset[key]])),
      zoom: window.__particleEarthDebug?.().zoom.toFixed(6),
      published: window.__earthDiveDebug?.().inputs,
    };
  }, inputKeys);
  const warmupInputsBefore = await captureInputs();
  await page.waitForFunction((warmup) => {
    const { stage } = warmup;
    const globe = document.querySelector(".living-atlas-globe");
    const probe = window.__earthDiveDebug?.();
    if (!probe || probe.stage !== stage || globe?.dataset.earthDive !== stage) return false;
    if (stage === "detail") {
      const map = document.querySelector(".detailed-earth-map");
      const layer = document.querySelector(".living-atlas-globe__detail-layer");
      return !probe.pending && globe.dataset.earthDiveOwner === "detail"
        && map?.dataset.mapReadiness === "fully-settled"
        && map.dataset.mapPostSyncRenderRevision === map.dataset.mapRevealRevision
        && layer?.dataset.earthDiveSpatialReveal === "off";
    }
    const scene = document.querySelector(".particle-earth-scene");
    // Focus settlement is the published semantic boundary. Do not require
    // interpolating screen-space floats to become byte-identical first: the
    // durable check below watches this scheduler's tickCount across twelve
    // real animation frames and still fails if any new input wakes it.
    return globe.dataset.earthDiveOwner === "particle"
      && Number(scene?.dataset.focusSettleCount ?? 0) > 0
      && !probe.pending;
  }, { stage: expectedStage, frame: null, inputs: null, stableFrames: 0 }, { timeout: 10_000 }).catch(async (error) => {
    throw new Error(`idle ${expectedStage} inputs never settled: ${JSON.stringify({
      before: warmupInputsBefore, after: await captureInputs(),
    })}`, { cause: error });
  });
  const inputsBefore = await captureInputs();
  const measurement = await page.evaluate(async (stage) => {
    const before = window.__earthDiveDebug();
    const samples = [];
    for (let index = 0; index < 12; index += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const sample = window.__earthDiveDebug();
      samples.push(sample);
      if (sample.stage !== stage || sample.pending || sample.tickCount !== before.tickCount) break;
    }
    return { before, after: samples.at(-1), observedFrames: samples.length };
  }, expectedStage);
  measurement.inputsBefore = inputsBefore;
  measurement.inputsAfter = await captureInputs();
  if (
    measurement.observedFrames !== 12
    || measurement.after.pending
    || measurement.after.stage !== expectedStage
    || measurement.after.tickCount !== measurement.before.tickCount
  ) throw new Error(`idle ${expectedStage} Dive scheduler kept running: ${JSON.stringify(measurement)}`);
  return measurement;
}

/** The stage ladder as the DOM published it, in order, with duplicates dropped. */
async function installStageRecorder(page) {
  await page.evaluate(() => {
    const section = document.querySelector(".living-atlas-globe");
    if (!section) throw new Error("living-atlas-globe section is absent");
    const sample = (stageOverride = null, ownerOverride = null) => {
      const map = document.querySelector(".detailed-earth-map");
      const detailLayer = document.querySelector(".living-atlas-globe__detail-layer");
      const detailStyle = detailLayer instanceof HTMLElement ? getComputedStyle(detailLayer) : null;
      const canvas = document.querySelector(".maplibregl-canvas");
      return {
        stage: stageOverride ?? section.getAttribute("data-earth-dive"),
        owner: ownerOverride ?? section.getAttribute("data-earth-dive-owner"),
        semanticZoom: document.querySelector(".particle-earth-scene")?.getAttribute("data-semantic-zoom") ?? null,
        anchorX: map?.dataset?.handoffAnchorX ? Number(map.dataset.handoffAnchorX) : null,
        anchorY: map?.dataset?.handoffAnchorY ? Number(map.dataset.handoffAnchorY) : null,
        scale: map?.dataset?.handoffScale ? Number(map.dataset.handoffScale) : null,
        mapZoom: map?.dataset?.handoffZoom ? Number(map.dataset.handoffZoom) : null,
        revealMode: detailLayer?.getAttribute("data-earth-dive-spatial-reveal") ?? null,
        maskImage: detailStyle?.maskImage || detailStyle?.webkitMaskImage || "none",
        transitionDuration: detailStyle?.transitionDuration ?? null,
        opacity: detailStyle ? Number(detailStyle.opacity) : null,
        canvasTabIndex: canvas instanceof HTMLElement ? canvas.tabIndex : null,
      };
    };
    window.__qaEarthDiveStages = [sample()];
    window.__qaEarthDiveWheelEvents = [];
    document.addEventListener("wheel", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      window.__qaEarthDiveWheelEvents.push({
        owner: section.getAttribute("data-earth-dive-owner"),
        stage: section.getAttribute("data-earth-dive"),
        tag: target?.tagName ?? null,
        className: target?.getAttribute("class") ?? null,
        deltaY: event.deltaY,
      });
    }, { capture: true });
    // Stage and owner are separate DOM writes. MutationObserver can batch both
    // (and several frames' writes) into one callback, so reconstruct their exact
    // ordered values from oldValue chains rather than sampling only final DOM.
    const recordStagePresentation = (stageOverride = null, ownerOverride = null) => {
      const next = sample(stageOverride, ownerOverride);
      const lastIndex = window.__qaEarthDiveStages.length - 1;
      const last = window.__qaEarthDiveStages[lastIndex];
      if (last && last.stage === next.stage && last.owner === next.owner) {
        // A newly-entered blending stage can intentionally start as `holding`
        // until its post-sync render arrives. Presentation-only mutations keep
        // that exact stage/owner pair current, but an owner transition is real
        // evidence and must remain a distinct entry even when the stage is same.
        window.__qaEarthDiveStages[lastIndex] = next;
        return;
      }
      window.__qaEarthDiveStages.push(next);
    };
    const observer = new MutationObserver((records) => {
      let currentStage = window.__qaEarthDiveStages.at(-1)?.stage
        ?? section.getAttribute("data-earth-dive");
      let currentOwner = window.__qaEarthDiveStages.at(-1)?.owner
        ?? section.getAttribute("data-earth-dive-owner");
      const finalStage = section.getAttribute("data-earth-dive");
      const finalOwner = section.getAttribute("data-earth-dive-owner");
      const nextAttributeValue = (index, attributeName, finalValue) => {
        for (let nextIndex = index + 1; nextIndex < records.length; nextIndex += 1) {
          if (records[nextIndex].attributeName === attributeName) return records[nextIndex].oldValue;
        }
        return finalValue;
      };
      for (let index = 0; index < records.length; index += 1) {
        const record = records[index];
        if (record.attributeName === "data-earth-dive") {
          currentStage = nextAttributeValue(index, "data-earth-dive", finalStage);
        } else if (record.attributeName === "data-earth-dive-owner") {
          currentOwner = nextAttributeValue(index, "data-earth-dive-owner", finalOwner);
        } else {
          continue;
        }
        if (currentStage && currentOwner) recordStagePresentation(currentStage, currentOwner);
      }
    });
    observer.observe(section, {
      attributes: true,
      attributeFilter: ["data-earth-dive", "data-earth-dive-owner"],
      attributeOldValue: true,
    });

    // The detail layer is intentionally absent while Particle owns the Dive.
    // Follow its actual mount/remount lifecycle, then observe the reveal
    // attribute on that exact current node so `holding` is replaced by the
    // final fallback/off/spatial presentation for the same stage entry.
    let observedDetailLayer = null;
    let revealObserver = null;
    const attachRevealObserver = () => {
      const nextDetailLayer = document.querySelector(".living-atlas-globe__detail-layer");
      if (nextDetailLayer === observedDetailLayer) return;
      revealObserver?.disconnect();
      revealObserver = null;
      observedDetailLayer = nextDetailLayer instanceof HTMLElement ? nextDetailLayer : null;
      if (!observedDetailLayer) return;
      revealObserver = new MutationObserver(() => recordStagePresentation());
      revealObserver.observe(observedDetailLayer, {
        attributes: true,
        attributeFilter: ["data-earth-dive-spatial-reveal"],
      });
      recordStagePresentation();
    };
    const detailMountObserver = new MutationObserver(attachRevealObserver);
    detailMountObserver.observe(section, { childList: true, subtree: true });
    attachRevealObserver();
    window.__qaEarthDiveReset = () => {
      window.__qaEarthDiveStages = [sample()];
      window.__qaEarthDiveWheelEvents = [];
    };
  });
}


function paintedQuadrants(value) {
  if (typeof value !== "string" || !value) return [];
  return value.split(",").map((sample) => sample.split(":").map(Number));
}

function allQuadrantsPainted(value) {
  const samples = paintedQuadrants(value);
  return samples.length === 4 && samples.every((rgba) => (
    rgba.length === 4
    && rgba.every(Number.isFinite)
    && rgba[3] > 0
    && (rgba[0] + rgba[1] + rgba[2]) > 0
  ));
}

async function stages(page) {
  return page.evaluate(() => window.__qaEarthDiveStages.reduce((ladder, entry) => {
    if (ladder.at(-1) !== entry.stage) ladder.push(entry.stage);
    return ladder;
  }, []));
}

async function stageEntries(page) {
  return page.evaluate(() => [...window.__qaEarthDiveStages]);
}


async function wheelEvents(page) {
  return page.evaluate(() => window.__qaEarthDiveWheelEvents ?? []);
}
async function wheelUntil(page, point, deltaY, predicate, label, maxSteps = 90, parkBlending = false) {
  let target = point;
  for (let step = 0; step <= maxSteps; step += 1) {
    const state = await readDive(page);
    // The predicate reads the recorded ladder as well as the live state,
    // because a stage the wheel passed through between two polls is a real
    // published stage and the recorder saw it even when a poll did not.
    if (predicate(state, await stages(page))) return state;
    if (step === maxSteps) break;
    const input = nextDiveFixtureInput(state, deltaY, FINE_WHEEL_DELTA, parkBlending);
    if (input.kind === "wait-blending") {
      // Readiness is not a request to keep zooming. Hold inside the blend band;
      // an unready map still fails the existing five-second presentation bound.
      await page.waitForFunction(() => {
        const globe = document.querySelector(".living-atlas-globe");
        return globe?.getAttribute("data-earth-dive") === "blending"
          && globe.getAttribute("data-earth-dive-owner") === "particle";
      }, null, { timeout: 5_000 });
      const presented = await readDive(page);
      if (!predicate(presented, await stages(page))) throw new Error(`${label}: unstable blend presentation`);
      return presented;
    }
    target = await gesturePoint(page, target);
    await wheelAt(page, target, input.deltaY);
  }
  throw new Error(`${label} never happened: ${JSON.stringify({
    state: await readDive(page),
    frames: await readFrames(page),
    reveal: await readSpatialReveal(page),
    hit: await hitTarget(page, point),
    stages: await stages(page),
  })}`);
}

async function wheelUntilDetailWithStableRetry(page, point, deltaY, label, maxSteps = 90) {
  let target = point;
  for (let step = 0; step <= maxSteps; step += 1) {
    const state = await readDive(page);
    if (state.stage === "detail") return state;
    if (
      state.stage === "blending"
      && state.semanticZoom === "local"
      && Number(state.localProgress) >= 0.999
    ) {
      // Stop sending wheel input while this exact commit attempt remains armed.
      // A stable non-converged renderer still has the same five-second liveness
      // bound; if the handoff is explicitly invalidated meanwhile, resume the
      // existing bounded wheel loop instead of grading a stale attempt.
      await page.waitForFunction(() => {
        const globe = document.querySelector(".living-atlas-globe");
        const scene = document.querySelector(".particle-earth-scene");
        const stage = globe?.getAttribute("data-earth-dive") ?? null;
        if (stage === "detail") return true;
        return stage !== "blending"
          || scene?.getAttribute("data-semantic-zoom") !== "local"
          || Number(scene?.dataset?.localProgress ?? 0) < 0.999;
      }, null, { timeout: 5_000 });
      const settled = await readDive(page);
      if (settled.stage === "detail") return settled;
      continue;
    }
    if (step === maxSteps) break;
    target = await gesturePoint(page, target);
    await wheelAt(page, target, deltaY);
  }
  throw new Error(`${label} never happened: ${JSON.stringify({
    state: await readDive(page),
    frames: await readFrames(page),
    reveal: await readSpatialReveal(page),
    hit: await hitTarget(page, point),
    stages: await stages(page),
  })}`);
}

async function tabToDetailCanvas(page) {
  const ready = await page.evaluate(() => {
    const canvas = document.querySelector(".maplibregl-canvas");
    if (!(canvas instanceof HTMLElement) || !canvas.parentElement) return false;
    const sentinel = document.createElement("button");
    sentinel.type = "button";
    sentinel.dataset.qaTabSentinel = "true";
    sentinel.textContent = "before map";
    canvas.parentElement.insertBefore(sentinel, canvas);
    sentinel.focus();
    return document.activeElement === sentinel;
  });
  if (!ready) return false;
  await page.keyboard.press("Tab");
  const reached = await page.evaluate(() => document.activeElement?.classList.contains("maplibregl-canvas") ?? false);
  await page.evaluate(() => document.querySelector('[data-qa-tab-sentinel="true"]')?.remove());
  return reached;
}

function cssDurationMs(value) {
  if (typeof value !== "string") return Number.NaN;
  const first = value.split(",")[0]?.trim() ?? "";
  if (first.endsWith("ms")) return Number.parseFloat(first);
  if (first.endsWith("s")) return Number.parseFloat(first) * 1000;
  return Number.NaN;
}

async function activateButton(page, locator) {
  await locator.focus();
  await page.keyboard.press("Enter");
}

/**
 * What each renderer is publishing right now, plus the error between them.
 * Both anchors are viewport CSS pixels and both scales are viewport CSS pixels
 * per degree of latitude, so the comparison is dimensionally honest.
 */
async function readFrames(page) {
  return page.evaluate(() => {
    const read = (value) => (value === undefined ? null : Number(value));
    const scene = document.querySelector(".particle-earth-scene");
    const map = document.querySelector(".detailed-earth-map");
    const particle = scene
      ? {
        anchorX: read(scene.dataset.focusAnchorViewportX),
        anchorY: read(scene.dataset.focusAnchorViewportY),
        scale: read(scene.dataset.focusAnchorScale),
      }
      : null;
    const detail = map
      ? {
        anchorX: read(map.dataset.handoffAnchorX),
        anchorY: read(map.dataset.handoffAnchorY),
        scale: read(map.dataset.handoffScale),
        mapZoom: read(map.dataset.handoffZoom),
      }
      : null;
    const comparable = Boolean(
      particle && detail
      && Number.isFinite(particle.anchorX) && Number.isFinite(detail.anchorX)
      && particle.scale > 0 && detail.scale > 0,
    );
    return {
      particle,
      detail,
      anchorDeltaPx: comparable
        ? Math.hypot(particle.anchorX - detail.anchorX, particle.anchorY - detail.anchorY)
        : null,
      localScaleError: comparable ? Math.abs(detail.scale / particle.scale - 1) : null,
    };
  });
}


async function readSpatialReveal(page) {
  return page.evaluate(() => {
    const read = (value) => {
      const parsed = Number.parseFloat(value ?? "");
      return Number.isFinite(parsed) ? parsed : null;
    };
    const scene = document.querySelector(".particle-earth-scene");
    const layer = document.querySelector(".living-atlas-globe__detail-layer");
    if (!(layer instanceof HTMLElement)) return null;
    const rect = layer.getBoundingClientRect();
    const style = getComputedStyle(layer);
    const x = read(style.getPropertyValue("--earth-dive-reveal-x"));
    const y = read(style.getPropertyValue("--earth-dive-reveal-y"));
    const particleX = read(scene?.dataset?.focusAnchorViewportX);
    const particleY = read(scene?.dataset?.focusAnchorViewportY);
    const anchorDeltaPx = x === null || y === null || particleX === null || particleY === null
      ? null
      : Math.hypot(rect.left + x - particleX, rect.top + y - particleY);
    return {
      mode: layer.dataset.earthDiveSpatialReveal ?? null,
      progress: read(style.getPropertyValue("--earth-dive-reveal-progress")),
      coreRadius: read(style.getPropertyValue("--earth-dive-reveal-core-radius")),
      edgeRadius: read(style.getPropertyValue("--earth-dive-reveal-edge-radius")),
      anchorDeltaPx,
      maskImage: style.maskImage || style.webkitMaskImage || "none",
    };
  });
}

async function readCommitAlignment(page) {
  return page.evaluate(() => {
    const layer = document.querySelector(".living-atlas-globe__detail-layer");
    const read = (value) => {
      const parsed = Number.parseFloat(value ?? "");
      return Number.isFinite(parsed) ? parsed : null;
    };
    return {
      anchorDeltaPx: read(layer?.getAttribute("data-earth-dive-commit-anchor-delta")),
      localScaleError: read(layer?.getAttribute("data-earth-dive-commit-scale-error")),
    };
  });
}
async function openDivePage(context, {
  blockStyle,
  focusShape = "route-point",
  motion = "animate",
  policy = "default",
  scope = "owner",
  style = QA_PAINT_STYLE,
}) {
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const requests = [];
  const workers = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("worker", (worker) => workers.push(worker.url()));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/api/auth/get-session", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: "null",
  }));
  // The app reads its map style through its own origin, so the lane stubs that
  // one request rather than reaching a real provider. Blocking it instead is
  // how the unloadable-detail case is produced.
  await page.route(MAP_STYLE_PATTERN, (route) => (
    blockStyle
      ? route.abort("failed")
      : route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(style),
      })
  ));
  await page.goto(qaUrl(focusShape, motion, policy, scope), { waitUntil: "domcontentloaded" });
  await page.locator('[data-scene-ready="true"]').waitFor({ timeout: 25_000 });
  await page.waitForFunction(() => Boolean(window.__particleEarthDebug?.()), null, { timeout: 25_000 });
  await page.waitForTimeout(300);
  await installStageRecorder(page);
  return { page, consoleErrors, pageErrors, requests, workers };
}

const context = await browser.newContext({
  viewport: VIEWPORT,
  deviceScaleFactor: 1,
});

const result = { baseUrl, viewport: VIEWPORT };

try {
  // ---------------------------------------------------- particle-only cold start
  // #331: hard policy must win before the legacy 350ms detail preload as well
  // as before stage/mount ownership. Wait beyond that timer, then drive the
  // accessible spatial command twice to prove it still changes particle zoom
  // without turning into a hidden renderer switch.
  const coldPolicy = await openDivePage(context, {
    blockStyle: false,
    policy: "particle-only",
  });
  await coldPolicy.page.waitForTimeout(800);
  const coldBefore = await readDive(coldPolicy.page);
  const coldIntent = coldPolicy.page.locator('[data-earth-dive-intent="true"]');
  await activateButton(coldPolicy.page, coldIntent);
  await coldPolicy.page.waitForFunction(
    (beforeZoom) => (window.__particleEarthDebug?.().zoom ?? beforeZoom) > beforeZoom + 0.01,
    coldBefore.particleZoom,
    { timeout: 5_000 },
  );
  const coldNear = await readDive(coldPolicy.page);
  await activateButton(coldPolicy.page, coldIntent);
  await coldPolicy.page.waitForFunction(
    (nearZoom) => (window.__particleEarthDebug?.().zoom ?? nearZoom) < nearZoom - 0.01,
    coldNear.particleZoom,
    { timeout: 5_000 },
  );
  const coldFar = await readDive(coldPolicy.page);
  await activateButton(coldPolicy.page, coldPolicy.page.locator("[data-qa-earth-motion-toggle]"));
  await coldPolicy.page.waitForFunction(
    (beforeBlendMs) => document.querySelector("[data-earth-dive]")?.style.getPropertyValue("--earth-dive-blend-ms") !== beforeBlendMs,
    coldBefore.blendMs,
    { timeout: 5_000 },
  );
  const coldReducedMotion = await readDive(coldPolicy.page);
  await activateButton(coldPolicy.page, coldPolicy.page.locator('[data-qa-earth-quality="low"]'));
  await coldPolicy.page.waitForFunction(() => document.querySelector(".particle-earth-scene")?.getAttribute("data-quality") === "low");
  const coldLowQuality = await readDive(coldPolicy.page);
  await activateButton(coldPolicy.page, coldPolicy.page.locator('[data-qa-earth-quality="high"]'));
  await coldPolicy.page.waitForFunction(() => document.querySelector(".particle-earth-scene")?.getAttribute("data-quality") === "high");
  const coldHighQuality = await readDive(coldPolicy.page);
  await activateButton(coldPolicy.page, coldPolicy.page.locator("[data-qa-earth-dive-refocus]"));
  await coldPolicy.page.waitForTimeout(250);
  const coldRefocus = await readDive(coldPolicy.page);
  const coldDetailRequests = coldPolicy.requests.filter((url) => (
    /DetailedEarthMap|maplibre-gl|\/api\/mapstyle|\/tiles?\/|glyph|sprite/i.test(url)
  ));
  const coldFailures = [];
  for (const [label, sample] of [
    ["before", coldBefore],
    ["near", coldNear],
    ["far", coldFar],
    ["reduced-motion", coldReducedMotion],
    ["low-quality", coldLowQuality],
    ["high-quality", coldHighQuality],
    ["programmatic-refocus", coldRefocus],
  ]) {
    if (sample.earthPolicy !== "particle-only" || sample.stage !== "particle" || sample.owner !== "particle") {
      coldFailures.push(`${label}: particle-only did not remain particle-owned: ${JSON.stringify(sample)}`);
    }
    if (sample.mapConstructionCount !== 0 || sample.mapDomCount !== 0 || sample.mapCanvasCount !== 0) {
      coldFailures.push(`${label}: particle-only created or mounted detail resources: ${JSON.stringify(sample)}`);
    }
  }
  if (coldDetailRequests.length > 0) {
    coldFailures.push(`particle-only loaded detail/module/map network resources: ${JSON.stringify(coldDetailRequests)}`);
  }
  // The base particle data worker belongs to the particle renderer. Every
  // other worker still violates the no-detail-resource check on this page.
  const particleOrigin = new URL(baseUrl).origin;
  const unexpectedWorkers = coldPolicy.workers.filter((url) => {
    const { origin, pathname } = new URL(url);
    return origin !== particleOrigin || (
      pathname !== "/src/scene/earthAssets.worker.ts"
      && !/^\/assets\/earthAssets\.worker-[\w-]+\.js$/.test(pathname)
    );
  });
  if (unexpectedWorkers.length > 0) {
    coldFailures.push(`particle-only created unexpected worker(s): ${JSON.stringify(unexpectedWorkers)}`);
  }
  if (!(coldNear.particleZoom > coldBefore.particleZoom)) {
    coldFailures.push(`particle-only accessible approach had no zoom effect: ${JSON.stringify({ before: coldBefore.particleZoom, near: coldNear.particleZoom })}`);
  }
  if (!(coldFar.particleZoom < coldNear.particleZoom)) {
    coldFailures.push(`particle-only accessible retreat had no zoom effect: ${JSON.stringify({ near: coldNear.particleZoom, far: coldFar.particleZoom })}`);
  }
  if (coldBefore.blendMs === coldReducedMotion.blendMs) {
    coldFailures.push(`live Reduced Motion change did not update the Dive presentation token: ${JSON.stringify({ before: coldBefore.blendMs, after: coldReducedMotion.blendMs })}`);
  }
  if (coldLowQuality.quality !== "low" || coldHighQuality.quality !== "high") {
    coldFailures.push(`particle-only did not survive low/high quality transitions: ${JSON.stringify({ low: coldLowQuality.quality, high: coldHighQuality.quality })}`);
  }
  if (coldPolicy.pageErrors.length > 0) coldFailures.push("particle-only cold start raised a page error");
  result.particleOnlyCold = {
    before: coldBefore,
    near: coldNear,
    far: coldFar,
    reducedMotion: coldReducedMotion,
    lowQuality: coldLowQuality,
    highQuality: coldHighQuality,
    programmaticRefocus: coldRefocus,
    detailRequests: coldDetailRequests,
    workers: coldPolicy.workers,
  };
  await coldPolicy.page.close();

  // ------------------------------------------- hard policy from active stages
  // Particle is covered above and committed detail below. Exercise the two
  // mounted-but-particle-owned stages separately so a stale readiness/render
  // callback cannot keep resources alive after hard policy wins.
  const intermediatePolicyTransitions = [];
  const intermediatePolicyFailures = [];
  for (const targetStage of ["prewarm", "blending"]) {
    const transition = await openDivePage(context, { blockStyle: false });
    const transitionPoint = await gesturePoint(transition.page);
    if (targetStage === "prewarm") {
      await wheelUntil(
        transition.page,
        transitionPoint,
        APPROACH_WHEEL_DELTA,
        (state) => state.stage === "prewarm",
        "prewarm policy fixture never reached prewarm",
      );
    } else {
      await wheelUntil(
        transition.page,
        transitionPoint,
        APPROACH_WHEEL_DELTA,
        (state) => state.semanticZoom === "local",
        "blending policy fixture never reached local",
      );
      await wheelUntil(
        transition.page,
        transitionPoint,
        FINE_WHEEL_DELTA,
        (state) => state.stage === "blending",
        "blending policy fixture never reached blending",
    90, true,
      );
    }
    // The stage attribute is not the resource. It flips as soon as the band
    // says so, before the lazily-loaded detail renderer has constructed
    // anything, so an iteration gated on the stage alone can tear down a
    // detail map that does not exist and pass vacuously. Wait for the
    // construction itself, WITHOUT further wheel input so the stage under
    // test is held (`regional` keeps prewarm even at readiness `mounted` --
    // src/scene/earthDive.test.ts:172). The budget covers the 350 ms preload
    // timer, the lazy chunk fetch and one MapLibre construction under
    // SwiftShader, so it is longer than this file's 5 s interaction waits.
    const detailConstructionObserved = await transition.page.waitForFunction(() => (
      (window.__detailedEarthMapConstructionCount ?? 0) >= 1
        && document.querySelector(".detailed-earth-map") !== null
    ), null, { timeout: 15_000 }).then(() => true, () => false);
    const before = await readDive(transition.page);
    // The teardown contract is about a LIVE resource, so the cumulative
    // construction counter alone is not enough: a renderer that was built and
    // then unmounted again while the stage stayed `prewarm`/`blending` leaves
    // that counter at one while the wait expires and the DOM is already empty,
    // and every later assertion then passes on nothing. Require the wait to
    // have actually observed the construction AND the detail surface to still
    // be mounted at the moment of the switch.
    if (!detailConstructionObserved || before.mapConstructionCount < 1 || before.mapDomCount < 1) {
      intermediatePolicyFailures.push(`${targetStage}: no live detail map was mounted before the policy switch, so its teardown assertion is vacuous: ${JSON.stringify({ detailConstructionObserved, before })}`);
    }
    await activateButton(transition.page, transition.page.locator('[data-qa-earth-policy="particle-only"]'));
    await transition.page.waitForFunction(() => {
      const globe = document.querySelector(".living-atlas-globe");
      return globe?.getAttribute("data-earth-policy") === "particle-only"
        && globe.getAttribute("data-earth-dive") === "particle"
        && globe.getAttribute("data-earth-dive-owner") === "particle"
        && !document.querySelector(".detailed-earth-map")
        && !document.querySelector(".maplibregl-canvas");
    }, null, { timeout: 5_000 });
    // Give any load/render/readiness callback that was already queued time to
    // arrive. Hard policy must stay terminal for detail resources regardless.
    await transition.page.waitForTimeout(500);
    const after = await readDive(transition.page);
    if (before.stage !== targetStage) {
      intermediatePolicyFailures.push(`${targetStage}: fixture entered ${before.stage}`);
    }
    if (after.stage !== "particle" || after.owner !== "particle" || after.earthPolicy !== "particle-only") {
      intermediatePolicyFailures.push(`${targetStage}: hard policy did not own the terminal state: ${JSON.stringify(after)}`);
    }
    // Both counters come from the SAME post-policy snapshot on purpose. The
    // stage attribute flips before a construction is observable, so a detail
    // map can be constructed between the `before` read and the policy switch;
    // comparing a post-switch removal count against a pre-switch construction
    // count then reds a run in which every construction was in fact removed.
    // Reading both after the switch is strictly stronger: a construction that
    // outlives hard policy fails here even when it raced the `before` read.
    if (after.mapDomCount !== 0 || after.mapCanvasCount !== 0 || after.mapRemovalCount !== after.mapConstructionCount) {
      intermediatePolicyFailures.push(`${targetStage}: detail lifetime survived hard policy: ${JSON.stringify({ before, after })}`);
    }
    if (after.cameraHandbackLat !== null || after.cameraHandbackLon !== null) {
      intermediatePolicyFailures.push(`${targetStage}: particle-owned policy transition incorrectly emitted a geographic handback: ${JSON.stringify(after)}`);
    }
    if (transition.pageErrors.length > 0) {
      intermediatePolicyFailures.push(`${targetStage}: page raised an error during hard-policy teardown`);
    }
    intermediatePolicyTransitions.push({ targetStage, before, after });
    await transition.page.close();
  }
  result.particleOnlyIntermediateStages = intermediatePolicyTransitions;

  // ---------------------------------------------------------------- round A
  // Wheel alone, in both directions, with a detail surface that can load.
  const forward = await openDivePage(context, { blockStyle: false });
  const routePoint = await readRoutePoint(forward.page);
  const point = await gesturePoint(forward.page);

  // Approach coarsely to the door of the `local` band, then descend in small
  // steps so the run parks INSIDE the blend band instead of crossing it whole.
  await wheelUntil(
    forward.page,
    point,
    APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "the particle Earth never reached the local band on wheel zoom alone",
  );
  const entered = await wheelUntil(
    forward.page,
    point,
    FINE_WHEEL_DELTA,
    (state) => state.stage === "blending",
    "the dive never reached blending on wheel zoom alone",
    90, true,
  );
  const blendingHit = await hitTarget(forward.page, point);

  // Park just short of the commit edge, then wait for the same readiness-driven
  // reveal publication contract used by the reduced-motion round below. A fixed
  // sleep races MapLibre load/post-sync render and can legally sample `holding`
  // even though the same run subsequently commits to detail.
  await forward.page.waitForFunction(hasPublishedDiveReveal, null, { timeout: 5_000 });
  const beforeCommit = await readDive(forward.page);
  const blendingFrames = await readFrames(forward.page);
  const blendingReveal = await readSpatialReveal(forward.page);
  const committed = await wheelUntilDetailWithStableRetry(
    forward.page,
    point,
    FINE_WHEEL_DELTA,
    "the dive never committed to detail on wheel zoom alone",
  );
  const commitAlignment = await readCommitAlignment(forward.page);
  await forward.page.waitForTimeout(500);
  const detailFrames = await readFrames(forward.page);
  const forwardWheelEvents = await wheelEvents(forward.page);
  const detailOwnedWheelCount = forwardWheelEvents.filter((event) => event.owner === "detail" && event.stage === "detail").length;
  const detailReveal = await readSpatialReveal(forward.page);
  const firstReveal = await readDive(forward.page);

  // The wheel-driven Dive preserves the geography under the user's pointer, so
  // the separately selected Route Point may legitimately end up off-screen at
  // the end of that manual zoom. Re-issue the fixture's existing focus intent
  // before grading the Route Point hit contract; the handoff continuity above
  // has already been captured against the untouched wheel-owned camera. Wait on
  // projection truth rather than adding a timing delay.
  const routePointOnScreen = await forward.page.evaluate(({ lon, lat }) => {
    const projected = window.__detailedEarthMapProject?.(lon, lat) ?? null;
    return Boolean(
      projected
      && Number.isFinite(projected.x)
      && Number.isFinite(projected.y)
      && projected.x >= 22
      && projected.y >= 22
      && projected.x <= window.innerWidth - 22
      && projected.y <= window.innerHeight - 22
    );
  }, routePoint);
  if (!routePointOnScreen) {
    // Entering the band is not the end of the refocus flight: wait for the
    // renderer's own focus-settled report for the new revision as well.
    const settledBefore = await forward.page.evaluate(() => {
      const atlas = document.querySelector(".living-atlas");
      return {
        revision: Number(atlas?.getAttribute("data-qa-earth-dive-focus-revision")),
        count: Number(atlas?.getAttribute("data-qa-earth-dive-focus-settled")),
      };
    });
    await activateButton(forward.page, forward.page.locator("[data-qa-earth-dive-refocus]"));
    await forward.page.waitForFunction(({ lon, lat, before }) => {
      const atlas = document.querySelector(".living-atlas");
      const settledCount = Number(atlas?.getAttribute("data-qa-earth-dive-focus-settled"));
      const settledRevision = Number(atlas?.getAttribute("data-qa-earth-dive-focus-settled-revision"));
      const projected = window.__detailedEarthMapProject?.(lon, lat) ?? null;
      return Boolean(
        settledCount > before.count
        && settledRevision > before.revision
        && projected
        && Number.isFinite(projected.x)
        && Number.isFinite(projected.y)
        && projected.x >= 22
        && projected.y >= 22
        && projected.x <= window.innerWidth - 22
        && projected.y <= window.innerHeight - 22
      );
    }, { lon: routePoint.lon, lat: routePoint.lat, before: settledBefore }, { timeout: 5_000 });
  }

  // The Detailed Earth source is not decorative: its hit target must resolve
  // through the existing Route Point activation callback, and a rapid Journey
  // switch must replace the exact same source without rebuilding the map or
  // leaving the previous Journey's features behind.
  const routePointActivation = await activateDetailedRoutePoint(forward.page, routePoint, {
    refocused: !routePointOnScreen,
  });
  const overlayBeforeSwitch = await readDive(forward.page);
  await activateButton(forward.page, forward.page.locator('[data-qa-earth-dive-route-switch="next"]'));
  await forward.page.waitForFunction((previousJourneyId) => {
    const marker = document.querySelector("[data-qa-earth-dive-route-point]");
    const map = document.querySelector(".detailed-earth-map");
    const nextJourneyId = marker?.getAttribute("data-journey-id");
    return Boolean(
      nextJourneyId
      && nextJourneyId !== previousJourneyId
      && map?.getAttribute("data-journey-overlay-ready") === "true"
      && map.getAttribute("data-journey-overlay-journey-id") === nextJourneyId,
    );
  }, routePoint.journeyId, { timeout: 5_000 });
  const switchedRoutePoint = await readRoutePoint(forward.page);
  const overlaySwitched = await readDive(forward.page);
  // Switch back immediately, before the first focus flight has any authority to
  // become a second source of Journey identity. The overlay revision must return
  // to the original Route while the same map instance remains mounted.
  await activateButton(forward.page, forward.page.locator('[data-qa-earth-dive-route-switch="first"]'));
  await forward.page.waitForFunction((journeyId) => {
    const map = document.querySelector(".detailed-earth-map");
    return map?.getAttribute("data-journey-overlay-ready") === "true"
      && map.getAttribute("data-journey-overlay-journey-id") === journeyId;
  }, routePoint.journeyId, { timeout: 5_000 });
  const overlayReturned = await readDive(forward.page);

  const forwardStages = await stages(forward.page);

  // Zoom out again at the SAME point. The map owns the wheel now and its layer
  // is the hit-test winner, so this is the reverse handoff through the owner
  // that actually has the camera.
  const detailHit = await hitTarget(forward.page, point);
  const detailCanvasTabIndex = await forward.page.locator(".maplibregl-canvas").evaluate((node) => node.tabIndex);
  const detailCanvasTabReachable = await tabToDetailCanvas(forward.page);
  await wheelUntil(
    forward.page,
    point,
    RETREAT_WHEEL_DELTA,
    (state, ladder) => state.owner === "particle"
      && ladder.lastIndexOf("detail") >= 0
      && ladder.lastIndexOf("prewarm") > ladder.lastIndexOf("detail"),
    "the detail surface never handed the camera back on wheel zoom-out",
  );
  // Reverse prewarm can last less than the polling interval. Grade the actual
  // recorded handoff after detail, not a later live frame or forward prewarm.
  // The exact ladder and this checkpoint's owner are still asserted below.
  const released = await forward.page.evaluate(() => {
    const recorded = window.__qaEarthDiveStages;
    const detailIndex = recorded.findLastIndex((entry) => entry.stage === "detail");
    return recorded.slice(detailIndex + 1).find((entry) => entry.stage === "prewarm");
  });
  const returned = await wheelUntil(
    forward.page,
    point,
    RETREAT_WHEEL_DELTA,
    (state) => state.stage === "particle",
    "the dive never returned to the particle Earth on wheel zoom-out",
  );
  await forward.page.waitForTimeout(50);
  const returnedMapFocusability = await forward.page.evaluate(() => {
    const canvas = document.querySelector(".maplibregl-canvas");
    return canvas instanceof HTMLElement
      ? { present: true, tabIndex: canvas.tabIndex }
      : { present: false, tabIndex: null };
  });

  const stageLadder = await stages(forward.page);

  // #355 lifecycle regression family: the first map instance was torn down on
  // reverse. Dive again on the same page and require a fresh single-load map to
  // reach the same post-sync reveal proof, with no stale callback from instance 1.
  await forward.page.evaluate(() => window.__qaEarthDiveReset());
  const reentryPoint = await gesturePoint(forward.page, point);
  await wheelUntil(
    forward.page, reentryPoint, APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "the second dive never returned to local",
  );
  await wheelUntil(
    forward.page, reentryPoint, FINE_WHEEL_DELTA,
    (state) => state.stage === "blending",
    "the second dive never reached blending",
    90, true,
  );
  await wheelUntilDetailWithStableRetry(
    forward.page, reentryPoint, FINE_WHEEL_DELTA,
    "the second dive never committed",
  );
  const reentryReveal = await readDive(forward.page);
  const reentryStages = await stages(forward.page);

  // #331 active-stage hard policy: move the detail camera so the handback has
  // observable geographic truth, then disable detail while it owns input. The
  // map subtree must disappear immediately, its instance must be removed, and
  // the particle camera must receive that latest observation. Restoring default
  // alone is not a new Dive request; only a fresh focus/zoom intent may re-arm.
  const policyDetailPoint = await gesturePoint(forward.page, reentryPoint);
  await forward.page.mouse.move(policyDetailPoint.x, policyDetailPoint.y);
  await forward.page.mouse.down();
  await forward.page.mouse.move(policyDetailPoint.x + 90, policyDetailPoint.y + 35, { steps: 6 });
  await forward.page.mouse.up();
  await forward.page.waitForTimeout(250);
  const policyBeforeDisable = await readDive(forward.page);
  // Drag inertia can advance between Playwright's read and Enter commands.
  // Sample at the actual activation event, before React handles the policy
  // switch, so handback is compared with the latest observation it received.
  await forward.page.locator('[data-qa-earth-policy="particle-only"]').evaluate(button => {
    button.addEventListener("click", () => {
      button.dataset.qaObservationAtActivation = document.querySelector(".detailed-earth-map")?.dataset.mapCameraObservation ?? "";
    }, { capture: true, once: true });
  });
  await activateButton(forward.page, forward.page.locator('[data-qa-earth-policy="particle-only"]'));
  const policyObservationAtActivation = await forward.page.locator('[data-qa-earth-policy="particle-only"]').getAttribute("data-qa-observation-at-activation");
  await forward.page.waitForFunction(() => {
    const globe = document.querySelector(".living-atlas-globe");
    return globe?.getAttribute("data-earth-policy") === "particle-only"
      && globe.getAttribute("data-earth-dive") === "particle"
      && globe.getAttribute("data-earth-dive-owner") === "particle"
      && !document.querySelector(".detailed-earth-map")
      && !document.querySelector(".maplibregl-canvas");
  }, null, { timeout: 5_000 });
  await forward.page.waitForTimeout(100);
  const policyDisabled = await readDive(forward.page);
  await activateButton(forward.page, forward.page.locator('[data-qa-earth-policy="default"]'));
  await forward.page.waitForTimeout(600);
  const policyDefaultHeld = await readDive(forward.page);
  await activateButton(forward.page, forward.page.locator("[data-qa-earth-dive-refocus]"));
  await forward.page.waitForFunction(() => (
    document.querySelector(".living-atlas-globe")?.getAttribute("data-earth-dive") !== "particle"
  ), null, { timeout: 5_000 });
  const policyFreshIntent = await readDive(forward.page);
  const policyTransitionFailures = [];
  const observed = policyObservationAtActivation?.split(",").map(Number) ?? [];
  if (policyDisabled.mapRemovalCount !== policyBeforeDisable.mapConstructionCount) {
    policyTransitionFailures.push(`hard policy did not release every constructed map: ${JSON.stringify({ before: policyBeforeDisable, after: policyDisabled })}`);
  }
  if (policyDisabled.mapDomCount !== 0 || policyDisabled.mapCanvasCount !== 0) {
    policyTransitionFailures.push(`hard policy left detail DOM mounted: ${JSON.stringify(policyDisabled)}`);
  }
  if (observed.length === 2 && observed.every(Number.isFinite)) {
    if (!matchesCameraHandback(observed, policyDisabled)) {
      policyTransitionFailures.push(`particle handback did not preserve the latest detail observation: ${JSON.stringify({ observed, disabled: policyDisabled })}`);
    }
  } else {
    policyTransitionFailures.push(`detail owner did not publish a geographic observation at policy activation: ${policyObservationAtActivation}`);
  }
  if (!Number.isFinite(policyDisabled.cameraHandbackErrorPx) || !(policyDisabled.cameraHandbackErrorPx <= ANCHOR_TOLERANCE_PX)) {
    policyTransitionFailures.push(`particle camera handback missed the observed center by ${policyDisabled.cameraHandbackErrorPx}px`);
  }
  if (policyDefaultHeld.stage !== "particle" || policyDefaultHeld.mapDomCount !== 0) {
    policyTransitionFailures.push(`restoring default replayed stale Dive intent: ${JSON.stringify(policyDefaultHeld)}`);
  }
  if (policyFreshIntent.stage === "particle") {
    policyTransitionFailures.push(`fresh focus intent did not re-arm default Dive: ${JSON.stringify(policyFreshIntent)}`);
  }
  result.particleOnlyTransition = {
    beforeDisable: policyBeforeDisable,
    observationAtActivation: policyObservationAtActivation,
    disabled: policyDisabled,
    defaultHeld: policyDefaultHeld,
    freshIntent: policyFreshIntent,
  };

  // Hard grade the overlap and the exact frame that AUTHORIZED ownership.
  // Once detail owns input, any later wheel legitimately moves MapLibre away
  // from the frozen particle camera and is not a handoff seam.
  const worstAnchorDeltaPx = Math.max(
    blendingFrames.anchorDeltaPx ?? Number.NaN,
    commitAlignment.anchorDeltaPx ?? Number.NaN,
  );
  const worstLocalScaleError = Math.max(
    blendingFrames.localScaleError ?? Number.NaN,
    commitAlignment.localScaleError ?? Number.NaN,
  );
  const mapZoomChange = (detailFrames.detail?.mapZoom ?? Number.NaN)
    - (blendingFrames.detail?.mapZoom ?? Number.NaN);
  // Globe projection deliberately makes CSS pixels-per-degree a function of
  // more than MapLibre's scalar zoom. The particle renderer is still the sole
  // camera authority for the commit-crossing wheel, so grade continuity against
  // its measured scale change instead of assuming `2 ** mapZoomChange` is the
  // projection's exact screen-space scale ratio. Same-frame anchor/scale checks
  // above still prove both renderers are aligned on each side of the handoff.
  const particleScaleChange = (detailFrames.particle?.scale ?? Number.NaN)
    / (blendingFrames.particle?.scale ?? Number.NaN);
  const detailScaleChange = (detailFrames.detail?.scale ?? Number.NaN)
    / (blendingFrames.detail?.scale ?? Number.NaN);
  const authorityScaleContinuityError = Math.abs(detailScaleChange / particleScaleChange - 1);

  result.forward = {
    stageLadder,
    stagesToDetail: forwardStages,
    routePoint,
    gesturePoint: point,
    hitTargets: { blending: blendingHit, detail: detailHit },
    detailAccessibility: {
      canvasTabIndex: detailCanvasTabIndex,
      tabReachable: detailCanvasTabReachable,
      returned: returnedMapFocusability,
    },
    entered: { stage: entered.stage, owner: entered.owner, semanticZoom: entered.semanticZoom },
    beforeCommit: {
      stage: beforeCommit.stage,
      owner: beforeCommit.owner,
      localProgress: beforeCommit.localProgress,
      readiness: beforeCommit.readiness,
    },
    committed: {
      stage: committed.stage,
      owner: committed.owner,
      earthMode: committed.earthMode,
      readiness: committed.readiness,
    },
    released: {
      stage: released.stage,
      owner: released.owner,
      semanticZoom: released.semanticZoom,
      mapZoom: released.mapZoom,
    },
    returned: {
      stage: returned.stage,
      owner: returned.owner,
      earthMode: returned.earthMode,
      semanticZoom: returned.semanticZoom,
    },
    reentry: {
      stages: reentryStages,
      readiness: reentryReveal.readiness,
      mapLoadCount: reentryReveal.mapLoadCount,
      revealRevision: reentryReveal.revealRevision,
      postSyncRenderRevision: reentryReveal.postSyncRenderRevision,
      revealStage: reentryReveal.revealStage,
      paintQuadrants: reentryReveal.paintQuadrants,
    },
    firstReveal: {
      readiness: firstReveal.readiness,
      mapLoadCount: firstReveal.mapLoadCount,
      mapRenderCount: firstReveal.mapRenderCount,
      mapIdleCount: firstReveal.mapIdleCount,
      mapResizeCount: firstReveal.mapResizeCount,
      revealRevision: firstReveal.revealRevision,
      postSyncRenderRevision: firstReveal.postSyncRenderRevision,
      revealStage: firstReveal.revealStage,
      revealReason: firstReveal.revealReason,
      revealSync: firstReveal.revealSync,
      hostRect: firstReveal.hostRect,
      canvasCss: firstReveal.canvasCss,
      canvasBuffer: firstReveal.canvasBuffer,
      paintQuadrants: firstReveal.paintQuadrants,
      cameraBefore: firstReveal.revealCameraBefore,
      cameraAfter: firstReveal.revealCameraAfter,
    },
    journeyOverlay: {
      activation: routePointActivation,
      beforeSwitch: overlayBeforeSwitch,
      switchedRoutePoint,
      switched: overlaySwitched,
      returned: overlayReturned,
    },
    handoff: {
      atBlending: blendingFrames,
      commitAlignment,
      postOwner: { frames: detailFrames, detailOwnedWheelCount },
      spatialReveal: { blending: blendingReveal, detail: detailReveal },
      worstAnchorDeltaPx,
      anchorTolerancePx: ANCHOR_TOLERANCE_PX,
      worstLocalScaleError,
      localScaleTolerance: LOCAL_SCALE_TOLERANCE,
      mapZoomChange,
      particleScaleChange,
      detailScaleChange,
      authorityScaleContinuityError,
    },
    consoleErrors: forward.consoleErrors,
    pageErrors: forward.pageErrors,
  };

  const expectedLadder = ["particle", "prewarm", "blending", "detail", "blending", "prewarm", "particle"];
  const ladderFailures = [];
  if (JSON.stringify(stageLadder) !== JSON.stringify(expectedLadder)) {
    ladderFailures.push("stage ladder is not the ordered progression and its exact reverse");
  }
  if (entered.owner !== "particle" || beforeCommit.owner !== "particle") {
    ladderFailures.push("the particle Earth lost input ownership before the commit");
  }
  if (committed.owner !== "detail" || committed.earthMode !== "detail") {
    ladderFailures.push("ownership did not transfer on the commit edge");
  }
  if (detailCanvasTabIndex !== 0 || !detailCanvasTabReachable) {
    ladderFailures.push(`detail ownership did not restore sequential keyboard reachability: ${JSON.stringify({ detailCanvasTabIndex, detailCanvasTabReachable })}`);
  }
  if (returnedMapFocusability.present && Number(returnedMapFocusability.tabIndex) >= 0) {
    ladderFailures.push(`particle ownership left the detail canvas in sequential focus order: ${JSON.stringify(returnedMapFocusability)}`);
  }
  if (released.owner !== "particle" || returned.owner !== "particle") {
    ladderFailures.push("ownership did not come home on the reverse handoff");
  }
  if (blendingHit && blendingHit.className && blendingHit.className.includes("detailed-earth-map")) {
    ladderFailures.push("the blending detail surface was already the hit-test owner");
  }
  if (routePoint?.focusShape !== "route-point" || !Number.isFinite(routePoint?.lat)) {
    ladderFailures.push(`the fixture did not focus a Route Point: ${JSON.stringify(routePoint)}`);
  }
  if (
    Math.abs(Number(routePoint?.focusPointLat) - routePoint.lat) > 0.001
    || Math.abs(Number(routePoint?.focusPointLon) - routePoint.lon) > 0.001
  ) {
    ladderFailures.push(`Route Point focus did not publish its point-only coordinates: ${JSON.stringify(routePoint)}`);
  }
  for (const [label, sample] of [
    ["blend", beforeCommit],
    ["first reveal", firstReveal],
    ["returned Journey", overlayReturned],
  ]) {
    if (
      sample.journeyOverlayReady !== "true"
      || sample.journeyOverlayJourneyId !== routePoint.journeyId
      || sample.journeyOverlayPointCount !== 4
      || sample.journeyOverlayStopCount !== 3
      || sample.journeyOverlayPassthroughCount !== 1
      || sample.journeyOverlayFeatureCount !== 7
      || sample.journeyOverlaySourceJourneyCount !== 1
    ) {
      ladderFailures.push(`${label} did not contain the complete scoped active Journey overlay: ${JSON.stringify(sample)}`);
    }
  }
  if (routePointActivation.activated !== `${routePoint.journeyId}:${routePoint.id}`) {
    ladderFailures.push(`Detailed Earth Route Point hit did not reuse the existing activation callback: ${JSON.stringify(routePointActivation)}`);
  }
  if (
    !switchedRoutePoint?.journeyId
    || switchedRoutePoint.journeyId === routePoint.journeyId
    || overlaySwitched.journeyOverlayReady !== "true"
    || overlaySwitched.journeyOverlayJourneyId !== switchedRoutePoint.journeyId
    || overlaySwitched.journeyOverlayPointCount !== 3
    || overlaySwitched.journeyOverlayStopCount !== 3
    || overlaySwitched.journeyOverlayPassthroughCount !== 0
    || overlaySwitched.journeyOverlayFeatureCount !== 5
    || overlaySwitched.journeyOverlaySourceJourneyCount !== 1
    || overlaySwitched.mapConstructionCount !== overlayBeforeSwitch.mapConstructionCount
    || overlayReturned.mapConstructionCount !== overlayBeforeSwitch.mapConstructionCount
    || overlayReturned.journeyOverlayRevision !== overlayBeforeSwitch.journeyOverlayRevision
  ) {
    ladderFailures.push(`rapid Journey replacement left stale/mixed source data or rebuilt Detailed Earth: ${JSON.stringify({ before: overlayBeforeSwitch, switchedRoutePoint, switched: overlaySwitched, returned: overlayReturned })}`);
  }
  if (
    blendingReveal?.mode !== "on"
    || !(blendingReveal.progress > 0 && blendingReveal.progress < 1)
    || !(blendingReveal.edgeRadius > blendingReveal.coreRadius && blendingReveal.coreRadius >= 0)
    || !(blendingReveal.anchorDeltaPx <= 1)
    || blendingReveal.maskImage === "none"
  ) {
    ladderFailures.push(`the normal-motion blend did not reveal detail from the calibrated particle anchor: ${JSON.stringify(blendingReveal)}`);
  }
  if (detailReveal?.mode !== "off" || detailReveal?.maskImage !== "none") {
    ladderFailures.push(`the spatial reveal mask survived after detail committed: ${JSON.stringify(detailReveal)}`);
  }
  if (commitAlignment.anchorDeltaPx === null || commitAlignment.localScaleError === null) {
    ladderFailures.push(`the ownership edge did not publish its alignment proof: ${JSON.stringify(commitAlignment)}`);
  }
  if (!(worstAnchorDeltaPx <= ANCHOR_TOLERANCE_PX)) {
    ladderFailures.push(`the two renderers put the focused anchor ${worstAnchorDeltaPx} CSS px apart at/through commit`);
  }
  if (!(worstLocalScaleError <= LOCAL_SCALE_TOLERANCE)) {
    ladderFailures.push(`the two renderers disagree on local scale by ${worstLocalScaleError}`);
  }
  if (detailOwnedWheelCount === 0 && !(detailFrames.anchorDeltaPx <= ANCHOR_TOLERANCE_PX)) {
    ladderFailures.push(`detail drifted to ${detailFrames.anchorDeltaPx}px without any detail-owned input`);
  }
  if (detailOwnedWheelCount === 0 && !(authorityScaleContinuityError <= LOCAL_SCALE_TOLERANCE)) {
    ladderFailures.push(`the detail frame diverged from particle camera authority by ${authorityScaleContinuityError} across handoff`);
  }
  if (
    JSON.stringify(reentryStages) !== JSON.stringify(["particle", "prewarm", "blending", "detail"])
    || reentryReveal.mapLoadCount !== 1
    || reentryReveal.postSyncRenderRevision !== reentryReveal.revealRevision
    || reentryReveal.revealStage !== "blending"
    || !allQuadrantsPainted(reentryReveal.paintQuadrants)
  ) {
    ladderFailures.push(`the reverse->dive lifecycle did not produce one fresh fully-painted map: ${JSON.stringify({ stages: reentryStages, reveal: reentryReveal })}`);
  }
  if (
    firstReveal.mapLoadCount !== 1
    || !(firstReveal.mapRenderCount > 0)
    || firstReveal.revealRevision <= 0
    || firstReveal.postSyncRenderRevision !== firstReveal.revealRevision
    || firstReveal.revealStage !== "blending"
  ) {
    ladderFailures.push(`the first reveal did not publish a current post-sync render revision: ${JSON.stringify(firstReveal)}`);
  }
  if (!allQuadrantsPainted(firstReveal.paintQuadrants)) {
    ladderFailures.push(`the first reveal did not paint all four deterministic QA quadrants: ${JSON.stringify(firstReveal.paintQuadrants)}`);
  }
  if (!firstReveal.hostRect || !firstReveal.canvasCss || !firstReveal.canvasBuffer) {
    ladderFailures.push(`the first reveal did not expose host/canvas geometry evidence: ${JSON.stringify(firstReveal)}`);
  }
  if (firstReveal.revealCameraBefore !== firstReveal.revealCameraAfter) {
    ladderFailures.push(`programmatic reveal sync changed camera/focus truth: ${JSON.stringify({ before: firstReveal.revealCameraBefore, after: firstReveal.revealCameraAfter })}`);
  }
  if (forward.pageErrors.length > 0) {
    ladderFailures.push("the page raised an error during the dive");
  }
  await forward.page.close();

  // -------------------------------------- authorized share scope + revocation
  // #338's privacy boundary is upstream authorization -> the exact JourneyRoute
  // list both renderers consume. Keep Detail mounted while that authorized list
  // is revoked, then prove the already-installed MapLibre source and BOTH hit
  // paths lose the old Journey rather than merely hiding Atlas DOM.
  const scopeFailures = [];
  const scopedRun = await openDivePage(context, { blockStyle: false, scope: "share" });
  const scopedRoutePoint = await readRoutePoint(scopedRun.page);
  if (!scopedRoutePoint) throw new Error("authorized share scope published no Route Point");
  const scopedPoint = await gesturePoint(scopedRun.page);
  await wheelUntil(
    scopedRun.page,
    scopedPoint,
    APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "authorized share scope never reached local",
  );
  await wheelUntil(
    scopedRun.page,
    scopedPoint,
    FINE_WHEEL_DELTA,
    (state) => state.stage === "blending",
    "authorized share scope never reached blending",
    90, true,
  );
  await wheelUntilDetailWithStableRetry(
    scopedRun.page,
    scopedPoint,
    FINE_WHEEL_DELTA,
    "authorized share scope never committed to Detailed Earth",
  );
  await scopedRun.page.waitForFunction((journeyId) => {
    const map = document.querySelector(".detailed-earth-map");
    return map?.getAttribute("data-journey-overlay-ready") === "true"
      && map.getAttribute("data-journey-overlay-journey-id") === journeyId;
  }, scopedRoutePoint.journeyId, { timeout: 5_000 });
  // The wheel sequence above is deliberately a real manual zoom. As in the
  // primary handoff round, it may leave the focused Route Point outside the
  // viewport after Detail owns the camera. Re-issue the existing focus intent
  // before grading pointer reachability; the handoff itself has already been
  // graded on the untouched wheel-owned camera.
  const scopedRoutePointOnScreen = await scopedRun.page.evaluate(({ lon, lat }) => {
    const projected = window.__detailedEarthMapProject?.(lon, lat) ?? null;
    return Boolean(
      projected
      && Number.isFinite(projected.x)
      && Number.isFinite(projected.y)
      && projected.x >= 22
      && projected.y >= 22
      && projected.x <= window.innerWidth - 22
      && projected.y <= window.innerHeight - 22
    );
  }, scopedRoutePoint);
  if (!scopedRoutePointOnScreen) {
    await activateButton(scopedRun.page, scopedRun.page.locator("[data-qa-earth-dive-refocus]"));
    await scopedRun.page.waitForFunction(({ lon, lat }) => {
      const projected = window.__detailedEarthMapProject?.(lon, lat) ?? null;
      return Boolean(
        projected
        && Number.isFinite(projected.x)
        && Number.isFinite(projected.y)
        && projected.x >= 22
        && projected.y >= 22
        && projected.x <= window.innerWidth - 22
        && projected.y <= window.innerHeight - 22
      );
    }, scopedRoutePoint, { timeout: 5_000 });
  }
  const scopedBefore = await readDive(scopedRun.page);
  const scopedActivation = await activateDetailedRoutePoint(scopedRun.page, scopedRoutePoint);
  const scopedHitBefore = await scopedRun.page.evaluate(({ lon, lat }) => {
    const projected = window.__detailedEarthMapProject?.(lon, lat) ?? null;
    if (!projected) return { projected: null, hit: null };
    return {
      projected,
      hit: window.__detailedEarthJourneyRoutePointHit?.(projected.x, projected.y) ?? null,
    };
  }, scopedRoutePoint);
  if (
    scopedBefore.journeyOverlayJourneyId !== scopedRoutePoint.journeyId
    || scopedBefore.journeyOverlayPointCount !== 4
    || scopedBefore.journeyOverlayFeatureCount !== 7
    || scopedBefore.journeyOverlaySourceJourneyCount !== 1
    || scopedActivation.activated !== `${scopedRoutePoint.journeyId}:${scopedRoutePoint.id}`
    || scopedHitBefore.hit?.journeyId !== scopedRoutePoint.journeyId
    || scopedHitBefore.hit?.routePointId !== scopedRoutePoint.id
  ) {
    scopeFailures.push(`authorized share scope did not bind one exact Journey into source/hits: ${JSON.stringify({ before: scopedBefore, activation: scopedActivation, hit: scopedHitBefore })}`);
  }
  const scopedConstructionCount = scopedBefore.mapConstructionCount;
  await activateButton(scopedRun.page, scopedRun.page.locator("[data-qa-earth-dive-scope-revoke]"));
  await scopedRun.page.waitForFunction(() => {
    const map = document.querySelector(".detailed-earth-map");
    const scope = document.querySelector("[data-qa-earth-dive-scope]");
    return scope?.getAttribute("data-qa-earth-dive-scope") === "revoked"
      && map?.getAttribute("data-journey-overlay-ready") === "true"
      && map.getAttribute("data-journey-overlay-revision") === "none"
      && map.getAttribute("data-journey-overlay-journey-id") === ""
      && map.getAttribute("data-journey-overlay-feature-count") === "0"
      && map.getAttribute("data-journey-overlay-source-journey-count") === "0";
  }, null, { timeout: 5_000 });
  const scopedAfter = await readDive(scopedRun.page);
  const scopedHitAfter = await scopedRun.page.evaluate((projected) => (
    projected
      ? window.__detailedEarthJourneyRoutePointHit?.(projected.x, projected.y) ?? null
      : null
  ), scopedHitBefore.projected);
  // Reuse the exact pointer-reachable location that activated the authorized
  // point. Do not wait for MapLibre's old rendered feature to disappear: the
  // current overlay must reject it through the real click path immediately.
  const revokedClickTarget = scopedActivation.target;
  const revokedClickReachable = await scopedRun.page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y);
    window.__qaRevokedRoutePointClick = null;
    document.addEventListener("click", (event) => {
      window.__qaRevokedRoutePointClick = {
        trusted: event.isTrusted,
        detailSurface: event.target instanceof Element
          && Boolean(event.target.closest(".detailed-earth-map")),
        x: event.clientX,
        y: event.clientY,
      };
    }, { capture: true, once: true });
    return target instanceof Element && Boolean(target.closest(".detailed-earth-map"));
  }, revokedClickTarget);
  if (!revokedClickReachable) {
    throw new Error(`revoked Route Point click no longer reaches Detailed Earth: ${JSON.stringify(revokedClickTarget)}`);
  }
  await scopedRun.page.mouse.click(revokedClickTarget.x, revokedClickTarget.y);
  const revokedClick = await scopedRun.page.evaluate(() => {
    const click = window.__qaRevokedRoutePointClick;
    delete window.__qaRevokedRoutePointClick;
    return click;
  });
  const revokedFixtureState = await scopedRun.page.evaluate(() => ({
    routePointPublished: Boolean(document.querySelector("[data-qa-earth-dive-route-point]")),
    activated: document.querySelector("[data-qa-earth-dive-activated-route-point]")
      ?.getAttribute("data-qa-earth-dive-activated-route-point") ?? null,
    scope: document.querySelector("[data-qa-earth-dive-scope]")
      ?.getAttribute("data-qa-earth-dive-scope") ?? null,
  }));
  if (
    scopedAfter.mapConstructionCount !== scopedConstructionCount
    || scopedAfter.journeyOverlayJourneyId !== ""
    || scopedAfter.journeyOverlayPointCount !== 0
    || scopedAfter.journeyOverlayFeatureCount !== 0
    || scopedAfter.journeyOverlaySourceJourneyCount !== 0
    || scopedHitAfter !== null
    || !revokedClick?.trusted
    || !revokedClick.detailSurface
    || revokedFixtureState.routePointPublished
    || revokedFixtureState.activated !== ""
    || revokedFixtureState.scope !== "revoked"
  ) {
    scopeFailures.push(`share scope revocation left stale Journey source or hit authority: ${JSON.stringify({ before: scopedBefore, after: scopedAfter, staleHit: scopedHitAfter, revokedClick, fixture: revokedFixtureState })}`);
  }
  if (scopedRun.pageErrors.length > 0) scopeFailures.push("share scope revocation raised a page error");
  result.shareScopeRevocation = {
    authorized: scopedBefore,
    activation: scopedActivation,
    hitBefore: scopedHitBefore,
    revoked: scopedAfter,
    hitAfter: scopedHitAfter,
    revokedClick,
    fixture: revokedFixtureState,
  };
  await scopedRun.page.close();

  // ---------------------------------------------------------------- round B
  // The same handoff for a focused JOURNEY, which publishes no focus point at
  // all: its anchor is the route frame's own centre. Without this round the
  // whole route branch could hand over uncalibrated and nothing would notice.
  const routeRun = await openDivePage(context, { blockStyle: false, focusShape: "route" });
  const routeRunPoint = await gesturePoint(routeRun.page);
  await wheelUntil(
    routeRun.page,
    routeRunPoint,
    APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "the particle Earth never reached the local band with a focused Journey",
  );
  const routeBlending = await wheelUntil(
    routeRun.page,
    routeRunPoint,
    FINE_WHEEL_DELTA,
    (state) => state.stage === "blending",
    "the dive never reached blending with a focused Journey",
    90, true,
  );
  await routeRun.page.waitForFunction(() => {
    const globe = document.querySelector(".living-atlas-globe");
    const layer = document.querySelector(".living-atlas-globe__detail-layer");
    return globe?.getAttribute("data-earth-dive") === "blending"
      && layer?.getAttribute("data-earth-dive-spatial-reveal") === "on";
  }, null, { timeout: 5_000 });
  const routeBlendingFrames = await readFrames(routeRun.page);
  const routeBlendingReveal = await readSpatialReveal(routeRun.page);
  const routeCommitted = await wheelUntilDetailWithStableRetry(
    routeRun.page,
    routeRunPoint,
    FINE_WHEEL_DELTA,
    "the focused-Journey dive never committed to detail",
  );
  const routeCommitAlignment = await readCommitAlignment(routeRun.page);
  const routeImmediateFrames = await readFrames(routeRun.page);
  await routeRun.page.waitForTimeout(500);
  const routeDetailFrames = await readFrames(routeRun.page);
  const routeWheelEvents = await wheelEvents(routeRun.page);
  const routeDetailOwnedWheelCount = routeWheelEvents.filter((event) => event.owner === "detail" && event.stage === "detail").length;
  const routeDetailReveal = await readSpatialReveal(routeRun.page);
  const routeFixture = await readRoutePoint(routeRun.page);
  const routeWorstAnchorDeltaPx = Math.max(
    routeBlendingFrames.anchorDeltaPx ?? Number.NaN,
    routeCommitAlignment.anchorDeltaPx ?? Number.NaN,
  );
  const routeWorstLocalScaleError = Math.max(
    routeBlendingFrames.localScaleError ?? Number.NaN,
    routeCommitAlignment.localScaleError ?? Number.NaN,
  );
  result.routeFocus = {
    fixture: routeFixture,
    beforeCommit: { stage: routeBlending.stage, owner: routeBlending.owner, frames: routeBlendingFrames, reveal: routeBlendingReveal },
    afterCommit: {
      stage: routeCommitted.stage, owner: routeCommitted.owner, commitAlignment: routeCommitAlignment,
      immediateFrames: routeImmediateFrames, postOwnerFrames: routeDetailFrames,
      detailOwnedWheelCount: routeDetailOwnedWheelCount, reveal: routeDetailReveal,
    },
    worstAnchorDeltaPx: routeWorstAnchorDeltaPx,
    worstLocalScaleError: routeWorstLocalScaleError,
    pageErrors: routeRun.pageErrors,
  };
  const routeFailures = [];
  if (routeFixture?.focusShape !== "route") {
    routeFailures.push(`the fixture did not focus the whole Journey: ${JSON.stringify(routeFixture)}`);
  }
  if (routeFixture?.focusPointLat !== null || routeFixture?.focusPointLon !== null) {
    routeFailures.push(`whole-Journey focus leaked point-only coordinates: ${JSON.stringify(routeFixture)}`);
  }
  if (routeBlending.owner !== "particle" || routeCommitted.owner !== "detail") {
    routeFailures.push("focused-Journey input ownership did not cross the same particle-to-detail edge");
  }
  if (routeCommitAlignment.anchorDeltaPx === null || routeCommitAlignment.localScaleError === null) {
    routeFailures.push(`focused-Journey ownership edge did not publish alignment proof: ${JSON.stringify(routeCommitAlignment)}`);
  }
  if (!(routeWorstAnchorDeltaPx <= ANCHOR_TOLERANCE_PX)) {
    routeFailures.push(`with a focused Journey the two renderers put the anchor ${routeWorstAnchorDeltaPx} CSS px apart at/through commit`);
  }
  if (!(routeWorstLocalScaleError <= LOCAL_SCALE_TOLERANCE)) {
    routeFailures.push(`with a focused Journey the two renderers disagree on local scale by ${routeWorstLocalScaleError}`);
  }
  if (routeBlendingReveal?.mode !== "on" || !(routeBlendingReveal.anchorDeltaPx <= 1)) {
    routeFailures.push(`focused-Journey reveal did not share the calibrated route anchor: ${JSON.stringify(routeBlendingReveal)}`);
  }
  if (routeDetailReveal?.mode !== "off" || routeDetailReveal?.maskImage !== "none") {
    routeFailures.push(`focused-Journey reveal mask survived detail commit: ${JSON.stringify(routeDetailReveal)}`);
  }
  if (routeDetailOwnedWheelCount === 0 && !(routeDetailFrames.anchorDeltaPx <= ANCHOR_TOLERANCE_PX)) {
    routeFailures.push(`focused-Journey detail drifted to ${routeDetailFrames.anchorDeltaPx}px without detail-owned input`);
  }
  if (routeRun.pageErrors.length > 0) {
    routeFailures.push("the page raised an error during the focused-Journey dive");
  }
  await routeRun.page.close();

  // ------------------------------------------------ keyboard command fallback
  // The accessibility command can enter the Dive from a non-local semantic
  // band. It must keep the existing full-frame opacity blend instead of using
  // a radial reveal with synthetic progress=1.
  const commandRun = await openDivePage(context, { blockStyle: false, motion: "animate" });
  const commandIntent = commandRun.page.locator('[data-earth-dive-intent="true"]');
  const commandIdleParticle = await measureIdleDiveScheduler(commandRun.page, "particle");
  await commandIntent.focus();
  await commandRun.page.keyboard.press("Enter");
  await commandRun.page.waitForFunction(() => window.__qaEarthDiveStages.some((entry) => entry.stage === "blending"));
  try {
    await commandRun.page.waitForFunction(() => window.__qaEarthDiveStages.some((entry) => entry.stage === "detail"), null, { timeout: 10_000 });
  } catch (error) {
    throw new Error(`keyboard command never committed: ${JSON.stringify({
      state: await readDive(commandRun.page),
      entries: await stageEntries(commandRun.page),
      frames: await readFrames(commandRun.page),
      reveal: await readSpatialReveal(commandRun.page),
    })}`, { cause: error });
  }
  const commandEntries = await stageEntries(commandRun.page);
  const commandBlend = commandEntries.find((entry) => entry.stage === "blending");
  const commandFailures = [];
  if (commandBlend?.owner !== "particle" || commandBlend?.revealMode !== "fallback" || commandBlend?.maskImage !== "none") {
    commandFailures.push(`keyboard command did not retain the normal full-frame blend: ${JSON.stringify(commandBlend)}`);
  }
  const commandBlendMs = cssDurationMs(commandBlend?.transitionDuration);
  if (!(commandBlendMs >= 500)) {
    commandFailures.push(`keyboard command lost the normal opacity transition duration: ${JSON.stringify(commandBlend)}`);
  }
  const commandIdleDetail = await measureIdleDiveScheduler(commandRun.page, "detail");
  await activateButton(commandRun.page, commandIntent);
  const commandIdleReturned = await measureIdleDiveScheduler(commandRun.page, "particle");
  await activateButton(commandRun.page, commandIntent);
  const commandIdleReentered = await measureIdleDiveScheduler(commandRun.page, "detail");
  const commandWakeStages = await stages(commandRun.page);
  if (JSON.stringify(commandWakeStages) !== JSON.stringify([
    "particle", "prewarm", "blending", "detail", "blending", "prewarm", "particle",
    "prewarm", "blending", "detail",
  ])) commandFailures.push(`idle command/release/reentry skipped a committed stage: ${JSON.stringify(commandWakeStages)}`);
  if (commandRun.pageErrors.length > 0) commandFailures.push("keyboard command page raised an error");
  result.keyboardCommand = {
    blend: commandBlend,
    idleScheduler: {
      particle: commandIdleParticle,
      detail: commandIdleDetail,
      returned: commandIdleReturned,
      reentered: commandIdleReentered,
      stages: commandWakeStages,
    },
    failures: commandFailures,
  };
  await commandRun.page.close();

  const reducedCommandRun = await openDivePage(context, { blockStyle: false, motion: "reduce" });
  const reducedCommandIntent = reducedCommandRun.page.locator('[data-earth-dive-intent="true"]');
  await reducedCommandIntent.focus();
  await reducedCommandRun.page.keyboard.press("Enter");
  await reducedCommandRun.page.waitForFunction(() => window.__qaEarthDiveStages.some((entry) => entry.stage === "blending"));
  try {
    await reducedCommandRun.page.waitForFunction(() => window.__qaEarthDiveStages.some((entry) => entry.stage === "detail"), null, { timeout: 10_000 });
  } catch (error) {
    throw new Error(`reduced keyboard command never committed: ${JSON.stringify({
      state: await readDive(reducedCommandRun.page),
      entries: await stageEntries(reducedCommandRun.page),
      frames: await readFrames(reducedCommandRun.page),
      reveal: await readSpatialReveal(reducedCommandRun.page),
    })}`, { cause: error });
  }
  const reducedCommandEntries = await stageEntries(reducedCommandRun.page);
  const reducedCommandBlend = reducedCommandEntries.find((entry) => entry.stage === "blending");
  const reducedCommandFailures = [];
  if (reducedCommandBlend?.owner !== "particle" || reducedCommandBlend?.revealMode !== "off" || reducedCommandBlend?.maskImage !== "none") {
    reducedCommandFailures.push(`reduced-motion keyboard command did not retain full-frame fallback: ${JSON.stringify(reducedCommandBlend)}`);
  }
  const reducedCommandBlendMs = cssDurationMs(reducedCommandBlend?.transitionDuration);
  if (!(reducedCommandBlendMs > 0 && reducedCommandBlendMs < commandBlendMs)) {
    reducedCommandFailures.push(`reduced-motion keyboard command did not keep the shortened opacity transition: ${JSON.stringify(reducedCommandBlend)}`);
  }
  if (reducedCommandRun.pageErrors.length > 0) reducedCommandFailures.push("reduced keyboard command page raised an error");
  result.reducedKeyboardCommand = { blend: reducedCommandBlend, failures: reducedCommandFailures };
  await reducedCommandRun.page.close();

  // ---------------------------------------------------------- reduced motion
  // Spatial reveal is motion, so reduced motion keeps the same calibrated
  // ownership handoff but falls back to the existing short full-frame blend.
  const reducedRun = await openDivePage(context, { blockStyle: false, motion: "reduce" });
  const reducedPoint = await gesturePoint(reducedRun.page);
  await wheelUntil(
    reducedRun.page, reducedPoint, APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "the reduced-motion particle Earth never reached local",
  );
  await wheelUntil(
    reducedRun.page, reducedPoint, FINE_WHEEL_DELTA,
    (state) => state.stage === "blending",
    "the reduced-motion dive never reached blending",
    90, true,
  );
  await reducedRun.page.waitForFunction(hasPublishedDiveReveal, null, { timeout: 5_000 });
  const reducedReveal = await readSpatialReveal(reducedRun.page);
  result.reducedMotion = { reveal: reducedReveal, pageErrors: reducedRun.pageErrors };
  const reducedFailures = [];
  if (reducedReveal?.mode !== "off" || reducedReveal?.maskImage !== "none") {
    reducedFailures.push(`reduced motion still used the spatial reveal mask: ${JSON.stringify(reducedReveal)}`);
  }
  if (reducedRun.pageErrors.length > 0) reducedFailures.push("the reduced-motion dive raised a page error");
  await reducedRun.page.close();

  // ---------------------------------------------------------------- round C
  // The same wheel gesture with the detail style unreachable. #252: the
  // particle Earth stays fully usable, nothing is revealed, and there is no
  // loading dialog.
  const blocked = await openDivePage(context, { blockStyle: true });
  const blockedPoint = await gesturePoint(blocked.page);
  await wheelUntil(
    blocked.page,
    blockedPoint,
    APPROACH_WHEEL_DELTA,
    (state) => state.stage === "prewarm",
    "the dive never prewarmed with the map style blocked",
  );
  const deep = await wheelUntil(
    blocked.page,
    blockedPoint,
    APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local" && Number(state.localProgress) >= 0.95,
    "the particle Earth would not zoom into the local band with the map style blocked",
  );
  // Hold. No timeout may reveal an unready map, so the stage must still be
  // prewarm after far longer than any load would have taken.
  await blocked.page.waitForTimeout(4_000);
  const held = await readDive(blocked.page);
  const blockedStages = await stages(blocked.page);

  // The particle Earth is still answering the wheel and the drag.
  const beforeGesture = await readDive(blocked.page);
  await wheelAt(blocked.page, await gesturePoint(blocked.page, blockedPoint), RETREAT_WHEEL_DELTA);
  await blocked.page.waitForTimeout(250);
  const afterWheel = await readDive(blocked.page);
  // Re-resolve first: a place label that drifted under the cursor would take
  // the pointerdown for a pick and the globe would never rotate.
  const dragPoint = await gesturePoint(blocked.page, blockedPoint);
  await blocked.page.mouse.move(dragPoint.x, dragPoint.y);
  await blocked.page.mouse.down();
  await blocked.page.mouse.move(dragPoint.x + 56, dragPoint.y + 30, { steps: 5 });
  await blocked.page.mouse.up();
  await blocked.page.waitForTimeout(400);
  const afterDrag = await readDive(blocked.page);
  const chrome = await blocked.page.evaluate(() => ({
    dialogs: document.querySelectorAll('[role="dialog"]').length,
    statuses: document.querySelectorAll('[role="status"]').length,
    legacyTransitionStatus: document.querySelectorAll(".living-atlas-globe__transition-status").length,
    loading: document.querySelectorAll(".living-atlas-globe__loading").length,
  }));

  result.blocked = {
    gesturePoint: blockedPoint,
    hit: await hitTarget(blocked.page, blockedPoint),
    stages: blockedStages,
    deep: { stage: deep.stage, semanticZoom: deep.semanticZoom, localProgress: deep.localProgress },
    held: {
      stage: held.stage,
      owner: held.owner,
      earthMode: held.earthMode,
      readiness: held.readiness,
      interactive: held.interactive,
      mapError: held.mapError,
    },
    gestures: {
      beforeGesture: {
        zoom: beforeGesture.particleZoom,
        semanticZoom: beforeGesture.semanticZoom,
        rotationY: beforeGesture.particleRotationY,
      },
      afterWheel: {
        zoom: afterWheel.particleZoom,
        semanticZoom: afterWheel.semanticZoom,
        rotationY: afterWheel.particleRotationY,
      },
      afterDrag: {
        zoom: afterDrag.particleZoom,
        semanticZoom: afterDrag.semanticZoom,
        rotationX: afterDrag.particleRotationX,
        rotationY: afterDrag.particleRotationY,
        point: dragPoint,
      },
    },
    chrome,
    pageErrors: blocked.pageErrors,
  };

  const blockedFailures = [];
  if (held.stage !== "prewarm") {
    blockedFailures.push("an unreachable detail style did not hold the dive at prewarm");
  }
  if (held.owner !== "particle" || held.earthMode !== "particle") {
    blockedFailures.push("the particle Earth was not the input owner while the map was unreachable");
  }
  if (held.interactive !== "true") {
    blockedFailures.push("the particle host stopped being interactive");
  }
  // The recorder starts at `particle`, so a run that revealed nothing has
  // exactly one further entry.
  if (JSON.stringify(blockedStages) !== JSON.stringify(["particle", "prewarm"])) {
    blockedFailures.push("the dive moved past prewarm with the map style blocked");
  }
  // The wheel is a zoom, so it moves the published semantic zoom; a drag is a
  // rotation, so it moves the published rotation. Both have to still reach the
  // particle Earth while the detail surface is stuck warming.
  if (
    afterWheel.semanticZoom === beforeGesture.semanticZoom
    && afterWheel.particleZoom === beforeGesture.particleZoom
  ) {
    blockedFailures.push("the wheel no longer changed the particle camera");
  }
  const rotated = Math.abs(afterDrag.particleRotationY - afterWheel.particleRotationY) > 0.01
    || Math.abs(afterDrag.particleRotationX - afterWheel.particleRotationX) > 0.01;
  if (!rotated) {
    blockedFailures.push("the drag no longer rotated the particle Earth");
  }
  if (chrome.dialogs > 0 || chrome.statuses > 0 || chrome.legacyTransitionStatus > 0 || chrome.loading > 0) {
    blockedFailures.push("a loading dialog or status element was present");
  }
  if (blocked.pageErrors.length > 0) {
    blockedFailures.push("the page raised an error while the map style was blocked");
  }
  await blocked.page.close();

  // ------------------------------------------ compact-mobile real Journey Dive
  // Source-review regression: desktop portrait is not compact mobile. Exercise
  // the real <=760px product mode with the same Journey overlay and ownership
  // ladder, including a rapid Journey swap, compact resize, reverse handback,
  // re-entry, reduced motion and the hard particle-only policy. Keep this
  // bounded to product-state edges rather than cloning every desktop metric.
  const compactFailures = [];
  const compactContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });
  const compactRun = await openDivePage(compactContext, { blockStyle: false });
  // The dedicated Earth-Dive fixture mounts the real LivingAtlasGlobe directly,
  // not LivingAtlasApp, so the product compact-mobile contract is published by
  // the real ParticleEarthScene rather than by the Atlas shell wrapper.
  await compactRun.page.locator('.particle-earth-scene[data-mobile-v2="on"]').waitFor({ state: "attached", timeout: 5_000 });
  const compactPoint = await gesturePoint(compactRun.page);
  await wheelUntil(
    compactRun.page, compactPoint, APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "compact-mobile Journey Dive never reached local",
  );
  await wheelUntil(
    compactRun.page, compactPoint, FINE_WHEEL_DELTA,
    (state) => state.stage === "blending",
    "compact-mobile Journey Dive never reached blending",
    90, true,
  );
  await wheelUntilDetailWithStableRetry(
    compactRun.page, compactPoint, FINE_WHEEL_DELTA,
    "compact-mobile Journey Dive never committed",
  );
  const compactRoutePoint = await readRoutePoint(compactRun.page);
  const compactFirst = await readDive(compactRun.page);
  if (
    compactFirst.journeyOverlayReady !== "true"
    || compactFirst.journeyOverlayJourneyId !== compactRoutePoint?.journeyId
    || compactFirst.journeyOverlayPointCount !== 4
    || compactFirst.journeyOverlayStopCount !== 3
    || compactFirst.journeyOverlayPassthroughCount !== 1
    || compactFirst.journeyOverlayFeatureCount !== 7
    || compactFirst.journeyOverlaySourceJourneyCount !== 1
  ) {
    compactFailures.push(`compact-mobile initial Journey overlay was not exact: ${JSON.stringify(compactFirst)}`);
  }
  const compactRoutePointOnScreen = await compactRun.page.evaluate(({ lon, lat }) => {
    const projected = window.__detailedEarthMapProject?.(lon, lat) ?? null;
    return Boolean(
      projected
      && Number.isFinite(projected.x)
      && Number.isFinite(projected.y)
      && projected.x >= 22
      && projected.y >= 22
      && projected.x <= window.innerWidth - 22
      && projected.y <= window.innerHeight - 22
    );
  }, compactRoutePoint);
  if (!compactRoutePointOnScreen) {
    await activateButton(compactRun.page, compactRun.page.locator("[data-qa-earth-dive-refocus]"));
    await compactRun.page.waitForFunction(({ lon, lat }) => {
      const projected = window.__detailedEarthMapProject?.(lon, lat) ?? null;
      return Boolean(
        projected
        && Number.isFinite(projected.x)
        && Number.isFinite(projected.y)
        && projected.x >= 22
        && projected.y >= 22
        && projected.x <= window.innerWidth - 22
        && projected.y <= window.innerHeight - 22
      );
    }, compactRoutePoint, { timeout: 5_000 });
  }
  const compactActivation = await activateDetailedRoutePoint(compactRun.page, compactRoutePoint);
  await activateButton(compactRun.page, compactRun.page.locator('[data-qa-earth-dive-route-switch="next"]'));
  await compactRun.page.waitForFunction((previousJourneyId) => {
    const map = document.querySelector(".detailed-earth-map");
    const marker = document.querySelector("[data-qa-earth-dive-route-point]");
    const journeyId = marker?.getAttribute("data-journey-id");
    return Boolean(
      journeyId && journeyId !== previousJourneyId
      && map?.getAttribute("data-journey-overlay-ready") === "true"
      && map.getAttribute("data-journey-overlay-journey-id") === journeyId
    );
  }, compactRoutePoint.journeyId, { timeout: 5_000 });
  const compactSwitched = await readDive(compactRun.page);
  if (
    compactSwitched.journeyOverlayPointCount !== 3
    || compactSwitched.journeyOverlayStopCount !== 3
    || compactSwitched.journeyOverlayPassthroughCount !== 0
    || compactSwitched.journeyOverlayFeatureCount !== 5
    || compactSwitched.journeyOverlaySourceJourneyCount !== 1
  ) {
    compactFailures.push(`compact-mobile A->B Journey overlay leaked stale geometry: ${JSON.stringify(compactSwitched)}`);
  }
  await activateButton(compactRun.page, compactRun.page.locator('[data-qa-earth-dive-route-switch="first"]'));
  await compactRun.page.waitForFunction((journeyId) => (
    document.querySelector(".detailed-earth-map")?.getAttribute("data-journey-overlay-journey-id") === journeyId
  ), compactRoutePoint.journeyId, { timeout: 5_000 });
  const compactBeforeResize = await readDive(compactRun.page);
  await compactRun.page.setViewportSize({ width: 430, height: 740 });
  // The dedicated Earth-Dive fixture mounts the real LivingAtlasGlobe directly,
  // not LivingAtlasApp, so the product compact-mobile contract is published by
  // the real ParticleEarthScene rather than by the Atlas shell wrapper.
  await compactRun.page.locator('.particle-earth-scene[data-mobile-v2="on"]').waitFor({ state: "attached", timeout: 5_000 });
  await compactRun.page.waitForFunction((journeyId) => {
    const map = document.querySelector(".detailed-earth-map");
    return map?.getAttribute("data-journey-overlay-ready") === "true"
      && map.getAttribute("data-journey-overlay-journey-id") === journeyId;
  }, compactRoutePoint.journeyId, { timeout: 5_000 });
  const compactResized = await readDive(compactRun.page);
  if (
    compactResized.mapConstructionCount !== compactBeforeResize.mapConstructionCount
    || compactResized.journeyOverlayPointCount !== 4
    || compactResized.journeyOverlayPassthroughCount !== 1
  ) {
    compactFailures.push(`compact-mobile resize rebuilt or lost Journey scope: ${JSON.stringify({ before: compactBeforeResize, after: compactResized })}`);
  }
  const compactRetreatPoint = await gesturePoint(compactRun.page, compactPoint);
  await wheelUntil(
    compactRun.page, compactRetreatPoint, RETREAT_WHEEL_DELTA,
    (state, ladder) => state.owner === "particle"
      && ladder.lastIndexOf("detail") >= 0
      && ladder.lastIndexOf("prewarm") > ladder.lastIndexOf("detail"),
    "compact-mobile detail never handed input back to Particle Earth",
  );
  await wheelUntil(
    compactRun.page, compactRetreatPoint, RETREAT_WHEEL_DELTA,
    (state) => state.stage === "particle",
    "compact-mobile reverse handoff never returned to particle",
  );
  await compactRun.page.evaluate(() => window.__qaEarthDiveReset());
  const compactReentryPoint = await gesturePoint(compactRun.page, compactRetreatPoint);
  await wheelUntil(
    compactRun.page, compactReentryPoint, APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "compact-mobile re-entry never reached local",
  );
  await wheelUntil(
    compactRun.page, compactReentryPoint, FINE_WHEEL_DELTA,
    (state) => state.stage === "blending",
    "compact-mobile re-entry never reached blending",
    90, true,
  );
  await wheelUntilDetailWithStableRetry(
    compactRun.page, compactReentryPoint, FINE_WHEEL_DELTA,
    "compact-mobile re-entry never committed",
  );
  const compactReentry = await readDive(compactRun.page);
  if (
    compactReentry.journeyOverlayJourneyId !== compactRoutePoint.journeyId
    || compactReentry.journeyOverlaySourceJourneyCount !== 1
  ) {
    compactFailures.push(`compact-mobile re-entry lost the current Journey scope: ${JSON.stringify(compactReentry)}`);
  }
  result.compactMobileJourneyDive = {
    initial: compactFirst,
    activation: compactActivation,
    switched: compactSwitched,
    resized: compactResized,
    reentry: compactReentry,
  };
  if (compactRun.pageErrors.length > 0) compactFailures.push("compact-mobile Journey Dive raised a page error");
  await compactRun.page.close();

  const compactReduced = await openDivePage(compactContext, { blockStyle: false, motion: "reduce" });
  const compactReducedPoint = await gesturePoint(compactReduced.page);
  await wheelUntil(
    compactReduced.page, compactReducedPoint, APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "compact-mobile reduced-motion Dive never reached local",
  );
  await wheelUntil(
    compactReduced.page, compactReducedPoint, FINE_WHEEL_DELTA,
    (state) => state.stage === "blending",
    "compact-mobile reduced-motion Dive never reached blending",
    90, true,
  );
  await wheelUntilDetailWithStableRetry(
    compactReduced.page, compactReducedPoint, FINE_WHEEL_DELTA,
    "compact-mobile reduced-motion Dive never committed",
  );
  const compactReducedDetail = await readDive(compactReduced.page);
  const compactReducedReveal = await readSpatialReveal(compactReduced.page);
  if (
    compactReducedDetail.journeyOverlayReady !== "true"
    || compactReducedDetail.journeyOverlayPointCount !== 4
    || compactReducedDetail.journeyOverlayPassthroughCount !== 1
    || compactReducedReveal.mode !== "off"
  ) {
    compactFailures.push(`compact-mobile reduced motion lost Journey or reveal semantics: ${JSON.stringify({ detail: compactReducedDetail, reveal: compactReducedReveal })}`);
  }
  if (compactReduced.pageErrors.length > 0) compactFailures.push("compact-mobile reduced-motion Dive raised a page error");
  await compactReduced.page.close();

  const compactParticleOnly = await openDivePage(compactContext, { blockStyle: false, policy: "particle-only" });
  const compactParticlePoint = await gesturePoint(compactParticleOnly.page);
  await wheelUntil(
    compactParticleOnly.page, compactParticlePoint, APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "compact-mobile particle-only Earth never reached local",
  );
  const compactParticleHeld = await readDive(compactParticleOnly.page);
  if (
    compactParticleHeld.stage !== "particle"
    || compactParticleHeld.owner !== "particle"
    || compactParticleHeld.earthPolicy !== "particle-only"
    || compactParticleHeld.mapConstructionCount !== 0
  ) {
    compactFailures.push(`compact-mobile particle-only policy admitted Detail: ${JSON.stringify(compactParticleHeld)}`);
  }
  if (compactParticleOnly.pageErrors.length > 0) compactFailures.push("compact-mobile particle-only Earth raised a page error");
  result.compactMobileParticleOnly = compactParticleHeld;
  await compactParticleOnly.page.close();
  await compactContext.close();

  // ------------------------------------------------------- 1920 cold reveal
  // #355 was observed at 1920x1080 specifically. Exercise a fresh map instance
  // at that geometry instead of resizing the existing page: a successful run
  // must not need the diagnostic 1080 -> 1081 -> 1080 user workaround.
  const wideContext = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  });
  const wideRun = await openDivePage(wideContext, { blockStyle: false });
  const widePoint = await gesturePoint(wideRun.page);
  await wheelUntil(
    wideRun.page, widePoint, APPROACH_WHEEL_DELTA,
    (state) => state.semanticZoom === "local",
    "the 1920x1080 cold reveal never reached local",
  );
  await wheelUntil(
    wideRun.page, widePoint, FINE_WHEEL_DELTA,
    (state) => state.stage === "blending",
    "the 1920x1080 cold reveal never reached blending",
    90, true,
  );
  await wheelUntilDetailWithStableRetry(
    wideRun.page, widePoint, FINE_WHEEL_DELTA,
    "the 1920x1080 cold reveal never committed",
  );
  const wideReveal = await readDive(wideRun.page);
  const wideFailures = [];
  const wideRevisionBeforeResize = wideReveal.revealRevision;
  await wideRun.page.setViewportSize({ width: 1080, height: 1920 });
  await wideRun.page.waitForFunction((previousRevision) => {
    const map = document.querySelector(".detailed-earth-map");
    const revision = Number(map?.getAttribute("data-map-reveal-revision") ?? 0);
    const committed = Number(map?.getAttribute("data-map-post-sync-render-revision") ?? 0);
    return revision > previousRevision && committed === revision;
  }, wideRevisionBeforeResize, { timeout: 5_000 });
  const portraitSync = await readDive(wideRun.page);
  await wideRun.page.setViewportSize({ width: 1920, height: 1080 });
  await wideRun.page.waitForFunction((previousRevision) => {
    const map = document.querySelector(".detailed-earth-map");
    const revision = Number(map?.getAttribute("data-map-reveal-revision") ?? 0);
    const committed = Number(map?.getAttribute("data-map-post-sync-render-revision") ?? 0);
    return revision > previousRevision && committed === revision;
  }, portraitSync.revealRevision, { timeout: 5_000 });
  const restoredSync = await readDive(wideRun.page);
  if (
    wideReveal.mapLoadCount !== 1
    || wideReveal.postSyncRenderRevision !== wideReveal.revealRevision
    || wideReveal.revealStage !== "blending"
  ) {
    wideFailures.push(`1920x1080 did not commit a current post-sync reveal frame: ${JSON.stringify(wideReveal)}`);
  }
  if (!allQuadrantsPainted(wideReveal.paintQuadrants)) {
    wideFailures.push(`1920x1080 did not paint all four quadrants: ${JSON.stringify(wideReveal.paintQuadrants)}`);
  }
  if (wideReveal.revealCameraBefore !== wideReveal.revealCameraAfter) {
    wideFailures.push(`1920x1080 reveal sync moved the camera: ${JSON.stringify({ before: wideReveal.revealCameraBefore, after: wideReveal.revealCameraAfter })}`);
  }
  for (const [label, sample] of [["portrait", portraitSync], ["restored", restoredSync]]) {
    if (sample.revealSync !== "resize" || sample.postSyncRenderRevision !== sample.revealRevision) {
      wideFailures.push(`${label} viewport change did not use one current geometry resize/render sync: ${JSON.stringify(sample)}`);
    }
    if (sample.revealCameraBefore !== sample.revealCameraAfter) {
      wideFailures.push(`${label} viewport resize changed camera truth: ${JSON.stringify({ before: sample.revealCameraBefore, after: sample.revealCameraAfter })}`);
    }
    if (sample.mapLoadCount !== 1 || sample.mapResizeCount > 8) {
      wideFailures.push(`${label} viewport change rebuilt the map or entered a resize loop: ${JSON.stringify({ loadCount: sample.mapLoadCount, resizeCount: sample.mapResizeCount })}`);
    }
  }
  if (wideRun.pageErrors.length > 0) wideFailures.push("the 1920x1080 cold reveal raised a page error");
  result.wideFirstReveal = { cold: wideReveal, portraitSync, restoredSync };
  await wideRun.page.close();
  await wideContext.close();

  // A controlled DEM proves that the real map consumes elevation tiles after
  // handoff. Other cases intentionally use the plain background-only style.
  const terrainRun = await openDivePage(context, {
    motion: "reduce",
    style: {
      ...QA_PAINT_STYLE,
      sources: { water: { type: "geojson", data: { type: "FeatureCollection", features: [] } } },
      layers: [...QA_PAINT_STYLE.layers, { id: "water", type: "fill", source: "water" }],
    },
  });
  const { page: terrainPage } = terrainRun;
  const terrainTile = await terrainPage.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const context = canvas.getContext("2d");
    const pixels = context.createImageData(512, 512);
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
      const elevation = 480 + Math.round(1200 * Math.sin(Math.PI * x / 512) ** 2 * Math.sin(Math.PI * y / 512) ** 2);
      const offset = (y * 512 + x) * 4;
      pixels.data.set([(32768 + elevation) >> 8, (32768 + elevation) & 255, 0, 255], offset);
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  let terrainRequests = 0;
  await terrainPage.route(/\/api\/mapstyle\?path=terrain(?:%2F|\/)/i, (route) => {
    terrainRequests++;
    return route.fulfill({ contentType: "image/png", body: Buffer.from(terrainTile, "base64") });
  });
  const terrainPoint = await gesturePoint(terrainPage);
  await wheelUntil(
    terrainPage, terrainPoint, APPROACH_WHEEL_DELTA,
    state => state.semanticZoom === "local" || state.owner === "detail",
    "the terrain fixture did not approach the detail view",
  );
  await wheelUntilDetailWithStableRetry(terrainPage, terrainPoint, FINE_WHEEL_DELTA, "terrain detail did not commit");
  await terrainPage.waitForFunction(() => {
    const state = window.__detailedEarthMapLayerState?.("startrips-mapterhorn", "startrips-terrain-hillshade");
    return state?.layerPresent && state.terrainElevation > 400;
  }, null, { timeout: 15_000 });
  const terrain = await terrainPage.evaluate(() => (
    window.__detailedEarthMapLayerState("startrips-mapterhorn", "startrips-terrain-hillshade")
  ));
  const terrainFailures = [];
  if (!terrainRequests || terrainRun.pageErrors.length) {
    terrainFailures.push(`terrain tiles did not load cleanly: ${JSON.stringify({ terrainRequests, pageErrors: terrainRun.pageErrors })}`);
  }
  result.terrain = { terrain, terrainRequests };
  await terrainPage.close();

  result.failures = [
    ...coldFailures,
    ...intermediatePolicyFailures,
    ...policyTransitionFailures,
    ...ladderFailures,
    ...scopeFailures,
    ...routeFailures,
    ...commandFailures,
    ...reducedCommandFailures,
    ...reducedFailures,
    ...blockedFailures,
    ...compactFailures,
    ...wideFailures,
    ...terrainFailures,
  ];
  console.log(JSON.stringify(result, null, 2));
  if (result.failures.length > 0) {
    throw new Error(`Semantic Earth Dive QA failed: ${JSON.stringify(result.failures)}`);
  }
} finally {
  await context.close();
  await browser.close();
}
