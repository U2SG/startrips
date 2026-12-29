// #339 / ST-118. Grade the real Atlas globe and Full Playback together in GitHub CI.
import assert from "node:assert/strict";
import { launchQaBrowser } from "./qa-browser.mjs";
import { qaOrigin, runLane, stubApi } from "./qa-harness/index.mjs";

const origin = qaOrigin();
const journeyId = "qa-playback-camera-journey";
const imageId = "qa-playback-camera-image";
const videoId = "qa-playback-camera-video";
const points = [
  { id: "qa-camera-hong-kong", latitude: 22.2855, longitude: 114.1577, label: "香港" },
  { id: "qa-camera-seoul", latitude: 37.5665, longitude: 126.9780, label: "首尔" },
  { id: "qa-camera-osaka", latitude: 34.6937, longitude: 135.5023, label: "大阪" },
];
const journey = {
  id: journeyId, atlasId: "qa-atlas", title: "镜头与旅程的交接", startedOn: "2026-04-06",
  endedOn: null, note: "", lightColor: "#77c8c2", lightEffect: null,
  coverMediaAssetId: null, revision: 1, createdByUserId: "qa-user",
  createdAt: "2026-04-06T00:00:00.000Z", updatedAt: "2026-04-06T00:00:00.000Z",
  routePoints: points.map((point, index) => ({
    ...point, journeyId, sortOrder: index, isStop: true, occurredAt: null, note: null,
    createdAt: `2026-04-0${index + 6}T00:00:00.000Z`,
  })),
  media: [
    { id: imageId, routePointId: points[1].id, fileName: "seoul.svg", mimeType: "image/svg+xml" },
    { id: videoId, routePointId: points[2].id, fileName: "osaka.webm", mimeType: "video/webm" },
  ].map((asset, index) => ({
    ...asset, journeyId, storageDriver: "qa", storageKey: asset.id, bytes: 128,
    sortOrder: index, uploadedByUserId: "qa-user", createdAt: "2026-04-07T00:00:00.000Z",
  })),
};
const mapStyle = {
  version: 8, name: "QA visible detail surface", sources: {},
  layers: [{ id: "qa-map-background", type: "background", paint: { "background-color": "#173d43" } }],
};
const mapStylePattern = /\/api\/mapstyle\?path=styles(?:%2F|\/)fiord(?:$|&)/i;
const imageUrl = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='60'%3E%3Crect width='80' height='60' fill='%2367b5a7'/%3E%3C/svg%3E";
const browser = await launchQaBrowser({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const reports = [];

async function open({ mobile = false, reduced = false, holdImage = false, fixtureJourney = journey, reader = "classic" } = {}) {
  const page = await browser.newPage({
    // Start on desktop so the responsive camera case can cross the compact
    // boundary during Playback on this same page.
    viewport: { width: 1280, height: 800 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: reduced ? "reduce" : "no-preference",
  });
  const errors = [];
  let markImageRequested = () => undefined;
  let releaseImage = () => undefined;
  let imageRequested = Promise.resolve();
  let imageGate = Promise.resolve();
  if (holdImage) {
    imageRequested = new Promise((resolve) => { markImageRequested = resolve; });
    imageGate = new Promise((resolve) => { releaseImage = resolve; });
  }
  page.on("pageerror", (error) => errors.push(error.message));
  await stubApi(page, {
    session: null,
    journeys: [fixtureJourney],
  });
  await page.route(mapStylePattern, (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(mapStyle),
  }));
  await page.route("**/api/uploads/assets/*/read-url", async (route) => {
    const isImage = route.request().url().includes(imageId);
    if (isImage && holdImage) {
      markImageRequested();
      await imageGate;
    }
    await route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        url: route.request().url().includes(videoId) ? `${origin}/demo-media/east-star-orbit.webm` : imageUrl,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    });
  });
  await page.goto(`${origin}/?qaState=living-atlas&qaMode=globe-chrome&qaRealRoutePointScene=1&qaRoutePointContext=1&mediaPresentation=${reader}`,
    { waitUntil: "domcontentloaded" });
  await page.locator(".living-atlas").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator('[data-scene-ready="true"]').waitFor({ timeout: 25_000 });
  await page.locator(".living-atlas__active-play").waitFor({ state: "visible" });
  await page.locator(".living-atlas__journey-rail button", { hasText: fixtureJourney.title }).first().click();
  return { page, errors, imageRequested, releaseImage };
}

function snapshot(page) {
  return page.evaluate(() => {
    const root = document.querySelector(".journey-playback");
    const map = document.querySelector(".detailed-earth-map");
    const focus = document.querySelector("[data-qa-route-point-context-focus]");
    const particle = window.__particleEarthDebug?.();
    const center = map?.dataset.mapCameraObservation?.split(",").map(Number) ?? [];
    return {
      step: Number(root?.dataset.playbackStep), phase: root?.dataset.playbackPhase ?? null,
      following: root?.dataset.cameraFollow ?? null, mapInteractive: root?.dataset.mapInteractive ?? null,
      mapOwner: map?.dataset.diveOwner ?? null, mapCenter: center,
      mapZoom: Number(map?.dataset.handoffZoom ?? NaN),
      focusRevision: Number(focus?.dataset.focusRevision ?? NaN),
      focusPoint: focus?.dataset.focusPoint ?? null,
      rotationX: particle?.rotationX ?? null, rotationY: particle?.rotationY ?? null,
      manualFocusOwner: particle?.manualFocusOwner ?? null,
      presented: root?.querySelector("[data-presented-asset]")?.getAttribute("data-presented-asset") ?? null,
    };
  });
}

async function visibleImage(page, assetId) {
  const result = await page.evaluate((id) => {
    const stage = document.querySelector(`[data-presented-asset="${id}"]`);
    const image = stage?.querySelector('[data-media-asset][aria-hidden="false"] img');
    const rect = image?.getBoundingClientRect();
    const samples = rect ? [0.3, 0.5, 0.7].flatMap((fx) => [0.3, 0.5, 0.7].map((fy) => {
      const hit = document.elementFromPoint(rect.left + rect.width * fx, rect.top + rect.height * fy);
      return Boolean(hit && stage.contains(hit));
    })) : [];
    return { loaded: image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
      width: rect?.width ?? 0, height: rect?.height ?? 0, visibleHits: samples.filter(Boolean).length };
  }, assetId);
  assert.ok(result.loaded && result.width > 40 && result.height > 40 && result.visibleHits >= 1,
    `presented image is not visibly reachable: ${JSON.stringify(result)}`);
  return result;
}

async function visibleVideo(page, surfaceSelector, assetId) {
  try {
    const handle = await page.waitForFunction(({ surfaceSelector, assetId }) => {
      const surface = document.querySelector(surfaceSelector);
      const pages = surface?.querySelector("[data-story-media-pages]");
      const stage = pages ?? surface?.querySelector(".playback-media-presentation");
      const video = surfaceSelector === ".journey-playback"
        ? stage?.querySelector('[data-media-slot][aria-hidden="false"] video')
        : stage?.querySelector('video[data-shared-media-id]');
      const effectiveOpacity = (candidate, boundary) => {
        if (!(candidate instanceof HTMLVideoElement) || !(boundary instanceof Element)) return 0;
        let opacity = 1;
        for (let node = candidate; node instanceof Element; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (node.hidden || node.getAttribute("aria-hidden") === "true"
            || style.display === "none" || style.visibility !== "visible") return 0;
          opacity *= Number(style.opacity);
          if (!(opacity > 0)) return 0;
          if (node === boundary) return opacity;
        }
        return 0;
      };
      const bounds = video?.getBoundingClientRect();
      const hit = bounds && bounds.width > 0 && bounds.height > 0
        ? document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
        : null;
      const allVideos = [...document.querySelectorAll(
        ".journey-story__media video, .journey-story-fullscreen video, .journey-playback video",
      )];
      const visibleVideos = allVideos.filter((candidate) => {
        const rect = candidate.getBoundingClientRect();
        const owner = candidate.closest(".journey-story__media, .journey-story-fullscreen, .journey-playback");
        return rect.width > 0 && rect.height > 0 && effectiveOpacity(candidate, owner) > 0
          && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === candidate;
      });
      const otherPlaying = allVideos.filter((candidate) => candidate !== video && !candidate.paused)
        .map((candidate) => ({
          assetId: candidate.getAttribute("data-shared-media-id")
            ?? candidate.closest("[data-media-asset]")?.getAttribute("data-media-asset") ?? null,
          surface: candidate.closest(".journey-story__media, .journey-story-fullscreen, .journey-playback")?.className ?? null,
        }));
      const state = {
        surface: surfaceSelector, assetId,
        currentId: pages?.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id")
          ?? stage?.getAttribute("data-presented-asset") ?? null,
        presentation: stage?.getAttribute("data-media-presentation") ?? null,
        videoId: video?.getAttribute("data-shared-media-id")
          ?? video?.closest("[data-media-asset]")?.getAttribute("data-media-asset") ?? null,
        readyState: video instanceof HTMLVideoElement ? video.readyState : null,
        decodedWidth: video instanceof HTMLVideoElement ? video.videoWidth : null,
        paused: video instanceof HTMLVideoElement ? video.paused : null,
        effectiveOpacity: effectiveOpacity(video, surface),
        hitIsVideo: hit === video, visibleVideoCount: visibleVideos.length, otherPlaying,
        liveClones: document.querySelectorAll('[data-shared-element-clone^="story-fullscreen-"]').length,
      };
      window.__qaJointVideoLast = state;
      return surface && !surface.hidden && state.presentation === "settled"
        && state.currentId === assetId && state.videoId === assetId
        && state.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        && state.decodedWidth > 0 && state.effectiveOpacity >= 0.95 && state.hitIsVideo
        && state.visibleVideoCount === 1 && state.otherPlaying.length === 0
        && state.liveClones === 0 ? state : false;
    }, { surfaceSelector, assetId }, { polling: "raf", timeout: 15_000 });
    return await handle.jsonValue();
  } catch (error) {
    const last = await page.evaluate(() => window.__qaJointVideoLast ?? null);
    throw new Error(`Joint video surface did not settle: ${JSON.stringify(last)}`, { cause: error });
  }
}

async function steeringPoint(page, detail, requireEnd = true) {
  const point = await page.evaluate(({ expectDetail, requireEnd }) => {
    const canvas = document.querySelector(expectDetail ? ".maplibregl-canvas" : 'canvas[data-three-scene="particle-earth"]');
    if (!(canvas instanceof HTMLCanvasElement)) return null;
    const rect = canvas.getBoundingClientRect();
    for (const offsetY of [0, -70, 70, -130, 130]) for (const offsetX of [0, -70, 70, -140, 140]) {
      const x = Math.round(rect.left + rect.width / 2 + offsetX);
      const y = Math.round(rect.top + rect.height / 2 + offsetY);
      const endX = x + (x < innerWidth / 2 ? 90 : -90);
      const endY = y + (y < innerHeight / 2 ? 35 : -35);
      if ([x, endX].some((value) => value < 8 || value > innerWidth - 8)
          || [y, endY].some((value) => value < 8 || value > innerHeight - 8)) continue;
      const hit = document.elementFromPoint(x, y);
      const endHit = document.elementFromPoint(endX, endY);
      const owns = (element) => element === canvas;
      if (owns(hit) && (!requireEnd || owns(endHit))) return { x, y, endX, endY, hit: hit?.className ?? "" };
    }
    return null;
  }, { expectDetail: detail, requireEnd });
  assert.ok(point, `no real ${detail ? "detail map" : "particle globe"} hit target at the current surface`);
  return point;
}

async function stopBlankPoint(page) {
  const point = await page.evaluate(() => {
    const stop = document.querySelector(".journey-playback__stop");
    const canvas = document.querySelector(".maplibregl-canvas");
    if (!(stop instanceof HTMLElement) || !(canvas instanceof HTMLCanvasElement)) return null;
    const rect = stop.getBoundingClientRect();
    const stageHeight = document.querySelector(".journey-playback__stage")?.getBoundingClientRect().height ?? 0;
    const chapterDensity = document.querySelector(".journey-playback")?.dataset.playbackChapterDensity ?? null;
    for (const fy of [0.3, 0.6, 0.8]) for (const fx of [0.16, 0.84, 0.25, 0.75]) {
      const x = Math.round(rect.left + rect.width * fx);
      const y = Math.round(rect.top + rect.height * fy);
      const endX = x + (fx < 0.5 ? 60 : -60);
      const endY = y + (fy < 0.5 ? 18 : -18);
      if (x < 8 || y < 8 || endX < 8 || endY < 8
          || x >= innerWidth - 8 || y >= innerHeight - 8
          || endX >= innerWidth - 8 || endY >= innerHeight - 8) continue;
      if (document.elementFromPoint(x, y) === canvas && document.elementFromPoint(endX, endY) === canvas) {
        return { x, y, endX, endY, stageHeight, chapterDensity,
          stopRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
      }
    }
    return null;
  });
  if (!point) {
    const diagnostic = await page.evaluate(() => {
      const root = document.querySelector(".journey-playback");
      const stop = root?.querySelector(".journey-playback__stop");
      const heading = stop?.querySelector("h3");
      const canvas = document.querySelector(".maplibregl-canvas");
      const describe = (element) => element instanceof Element
        ? `${element.tagName.toLowerCase()}.${typeof element.className === "string" ? element.className : ""}` : null;
      const rect = stop?.getBoundingClientRect();
      const headingRect = heading?.getBoundingClientRect();
      const style = stop instanceof HTMLElement ? getComputedStyle(stop) : null;
      const samples = rect ? [0.3, 0.6, 0.8].flatMap((fy) => [0.16, 0.84].map((fx) => {
        const x = Math.round(rect.left + rect.width * fx);
        const y = Math.round(rect.top + rect.height * fy);
        return { x, y, hit: describe(document.elementFromPoint(x, y)) };
      })) : [];
      return {
        phase: root?.dataset.playbackPhase, step: root?.dataset.playbackStep,
        arrivalGate: root?.dataset.arrivalGate, mapInteractive: root?.dataset.mapInteractive,
        chapterDensity: root?.dataset.playbackChapterDensity,
        mapOwner: document.querySelector(".detailed-earth-map")?.getAttribute("data-dive-owner"),
        canvas: describe(canvas), stop: describe(stop),
        stopRect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
        stopStyle: style ? { display: style.display, visibility: style.visibility,
          opacity: style.opacity, pointerEvents: style.pointerEvents } : null,
        headingRect: headingRect ? { x: headingRect.x, y: headingRect.y,
          width: headingRect.width, height: headingRect.height } : null,
        headingHit: headingRect ? describe(document.elementFromPoint(
          headingRect.left + headingRect.width / 2, headingRect.top + headingRect.height / 2)) : null,
        samples,
      };
    });
    assert.fail(`Stop caption's visible blank area must pass real pointer input to Detail Map: ${JSON.stringify(diagnostic)}`);
  }
  return point;
}

async function waitForVisibleStop(page, step) {
  await page.waitForFunction((expectedStep) => {
    const root = document.querySelector(".journey-playback");
    if (root?.dataset.playbackPhase !== "stop" || root.dataset.playbackStep !== String(expectedStep)
      || root.dataset.arrivalGate === "pending") return false;
    const heading = root.querySelector(".journey-playback__stop h3");
    if (!(heading instanceof HTMLElement)) return false;
    const rect = heading.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit === heading || heading.contains(hit);
  }, step, { timeout: 8_000 });
}

async function armPauseAtStop(page, step) {
  await page.evaluate((expectedStep) => {
    const root = document.querySelector(".journey-playback");
    if (!(root instanceof HTMLElement)) throw new Error("Playback root missing before Stop capture");
    const state = () => ({
      phase: root.dataset.playbackPhase, step: root.dataset.playbackStep,
      paused: root.classList.contains("is-paused"), arrivalGate: root.dataset.arrivalGate,
      following: root.dataset.cameraFollow,
    });
    const capture = { armed: state(), transitions: [], triggered: null };
    window.__qaPlaybackCameraStopCapture = capture;
    let lastTransition = "";
    const onTransition = () => {
      const current = state();
      const key = `${current.step}:${current.phase}:${current.paused}`;
      if (key !== lastTransition && capture.transitions.length < 16) {
        capture.transitions.push(current);
        lastTransition = key;
      }
      if (current.phase !== "stop" || current.step !== String(expectedStep)) return;
      observer.disconnect();
      const button = root.querySelector('.journey-playback__controls button[aria-label="暂停播放"]');
      capture.triggered = { ...current, buttonFound: button instanceof HTMLButtonElement,
        buttonDisabled: button instanceof HTMLButtonElement ? button.disabled : null,
        headingPresent: Boolean(root.querySelector(".journey-playback__stop h3")),
        clicked: false };
      if (current.paused) return;
      if (button instanceof HTMLButtonElement && !button.disabled) {
        // Pause the brief beat through its own control before QA crosses the process boundary.
        button.click();
        capture.triggered.clicked = true;
      }
    };
    const observer = new MutationObserver(onTransition);
    observer.observe(root, { attributes: true,
      attributeFilter: ["data-playback-phase", "data-playback-step"] });
    onTransition();
  }, step);
}

async function waitForCapturedStop(page, step) {
  try {
    await page.waitForFunction((expectedStep) => {
      const root = document.querySelector(".journey-playback");
      return root?.dataset.playbackPhase === "stop" && root.dataset.playbackStep === String(expectedStep)
        && root.classList.contains("is-paused")
        && window.__qaPlaybackCameraStopCapture?.triggered?.clicked;
    }, step, { timeout: 40_000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      capture: window.__qaPlaybackCameraStopCapture ?? null,
      current: (() => {
        const root = document.querySelector(".journey-playback");
        return root ? { phase: root.dataset.playbackPhase, step: root.dataset.playbackStep,
          paused: root.classList.contains("is-paused"), arrivalGate: root.dataset.arrivalGate,
          following: root.dataset.cameraFollow,
          pauseControl: Boolean(root.querySelector('.journey-playback__controls button[aria-label="暂停播放"]')) } : null;
      })(),
    }));
    throw new Error(`Stop was not captured and paused: ${JSON.stringify(diagnostic)}`, { cause: error });
  }
  return page.evaluate(() => window.__qaPlaybackCameraStopCapture);
}

async function dragSurface(page, detail) {
  const point = await steeringPoint(page, detail);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.endX, point.endY, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector(".journey-playback")?.dataset.cameraFollow === "free", null,
    { timeout: 5_000 });
  return point;
}

async function touchDragParticle(page) {
  const point = await steeringPoint(page, false);
  await page.evaluate(() => {
    window.__qaPlaybackCameraTouch = [];
    window.__qaPlaybackCameraTouchDown = [];
    const describe = (element) => element instanceof Element ? {
      tag: element.tagName.toLowerCase(),
      className: element.getAttribute("class") || "",
      id: element.id || null,
      threeScene: element.getAttribute("data-three-scene"),
      routePoint: element.getAttribute("data-route-point-id"),
    } : null;
    window.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch") return;
      const root = document.querySelector(".journey-playback");
      const globe = document.querySelector(".living-atlas-globe");
      const canvas = document.querySelector('canvas[data-three-scene="particle-earth"]');
      const target = event.target;
      const cityLabel = target instanceof SVGTextElement && target.classList.contains("particle-earth-city")
        ? target : null;
      const routePoint = target instanceof Element ? target.closest(
        ".particle-earth-route__label[data-journey-route][data-route-point-id], "
          + ".particle-earth-route__point[data-journey-route][data-route-point-id]",
      ) : null;
      const sourceLayer = cityLabel?.closest("svg.particle-earth-city-layer")
        ?? routePoint?.closest("svg.particle-earth-route-layer") ?? null;
      const sourceHostMatchesCanvas = canvas instanceof HTMLCanvasElement && Boolean(canvas.parentElement)
        && sourceLayer?.parentElement === canvas.parentElement;
      const source = target === canvas ? "canvas"
        : sourceHostMatchesCanvas && cityLabel ? "city-label"
          : sourceHostMatchesCanvas && routePoint ? "route-point" : null;
      window.__qaPlaybackCameraTouchDown.push({
        trusted: event.isTrusted, pointerType: event.pointerType, pointerId: event.pointerId,
        x: event.clientX, y: event.clientY,
        source, sourceLayer: describe(sourceLayer), sourceHostMatchesCanvas,
        target: describe(target),
        atPoint: describe(document.elementFromPoint(event.clientX, event.clientY)),
        composedPath: event.composedPath().filter((node) => node instanceof Element).slice(0, 10).map(describe),
        canvas: describe(canvas),
        canvasPointerEvents: canvas instanceof Element ? getComputedStyle(canvas).pointerEvents : null,
        phase: root?.dataset.playbackPhase, step: root?.dataset.playbackStep,
        cameraFollow: root?.dataset.cameraFollow, mapInteractive: root?.dataset.mapInteractive,
        arrivalGate: root?.dataset.arrivalGate,
        overlayPointerEvents: root instanceof Element ? getComputedStyle(root).pointerEvents : null,
        earthDiveOwner: globe?.getAttribute("data-earth-dive-owner"),
        detailOwner: document.querySelector(".detailed-earth-map")?.getAttribute("data-dive-owner"),
      });
    }, { capture: true });
    for (const type of ["pointerdown", "pointermove", "pointerup"]) {
      document.addEventListener(type, (event) => {
        if (event.target instanceof Element && event.target.matches('canvas[data-three-scene="particle-earth"]')) {
          window.__qaPlaybackCameraTouch.push({ type, pointerType: event.pointerType,
            pointerId: event.pointerId, trusted: event.isTrusted });
        }
      }, { capture: true });
    }
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: point.x, y: point.y }] });
    for (let step = 1; step <= 6; step += 1) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{
        x: point.x + (point.endX - point.x) * step / 6,
        y: point.y + (point.endY - point.y) * step / 6,
      }] });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally { await cdp.detach(); }
  await page.waitForFunction(() => document.querySelector(".journey-playback")?.dataset.cameraFollow === "free", null,
    { timeout: 5_000 });
  const { events, downEvents } = await page.evaluate(() => ({
    events: window.__qaPlaybackCameraTouch,
    downEvents: window.__qaPlaybackCameraTouchDown,
  }));
  const evidence = { point, events, downEvents };
  assert.equal(downEvents.length, 1, `expected one touch down: ${JSON.stringify(evidence)}`);
  const down = downEvents[0];
  assert.ok(down.trusted && down.pointerType === "touch"
    && ["canvas", "city-label", "route-point"].includes(down.source),
  `touch did not start on the renderer canvas or its delegated labels: ${JSON.stringify(evidence)}`);
  if (down.source !== "canvas") {
    assert.equal(down.sourceHostMatchesCanvas, true,
      `delegated touch layer does not belong to the particle canvas: ${JSON.stringify(evidence)}`);
  }
  assert.equal(down.mapInteractive, "true", `Playback did not yield map input: ${JSON.stringify(evidence)}`);
  assert.equal(down.overlayPointerEvents, "none", `Playback overlay intercepted touch: ${JSON.stringify(evidence)}`);
  if (down.source === "canvas") {
    assert.ok(events.some((event) => event.type === "pointerdown" && event.pointerId === down.pointerId
      && event.pointerType === "touch" && event.trusted),
    `canvas touch down was not observed: ${JSON.stringify(evidence)}`);
  }
  assert.ok(events.some((event) => event.type === "pointermove" && event.pointerId === down.pointerId
    && event.pointerType === "touch" && event.trusted),
  `trusted touch move did not reach particle canvas: ${JSON.stringify(evidence)}`);
  assert.ok(events.some((event) => event.type === "pointerup" && event.pointerId === down.pointerId
    && event.pointerType === "touch" && event.trusted),
  `trusted touch up did not reach particle canvas: ${JSON.stringify(evidence)}`);
  assert.ok(events.every((event) => event.pointerType === "touch"),
    `mouse pointer contaminated mobile gesture: ${JSON.stringify(evidence)}`);
  return { ...evidence, source: down.source, pointerId: down.pointerId };
}

async function enterDetail(page) {
  // Ordinary Atlas exposes the semantic Dive control while its background
  // particle canvas does not own pointer input. Use that user entry, then grade
  // real map wheel/drag/keyboard input after Full Playback gives it ownership.
  const intent = page.locator('[data-earth-dive-intent="true"]');
  assert.equal(await intent.count(), 1, "one semantic Dive control");
  await intent.focus();
  assert.ok(await intent.evaluate((button) => document.activeElement === button), "Dive control is keyboard reachable");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".living-atlas-globe")?.dataset.earthDive === "detail"
    && document.querySelector(".living-atlas-globe")?.dataset.earthDiveOwner === "detail",
  null, { timeout: 25_000 });
}

async function startPlayback(page, source = "atlas") {
  // A Story return can restore its Route Point card. Close that card through
  // the user control before using the restored Journey card's Playback entry.
  const context = page.locator(".living-atlas__route-point-context");
  if (await context.isVisible()) {
    await context.locator("[data-route-point-context-close]").click();
    await context.waitFor({ state: "detached" });
  }
  if (source === "story") {
    await page.locator(".living-atlas__active-actions button").first().click();
    await page.locator('.journey-story [data-story-primary-playback="quick-recap"]').click();
    await page.locator('.journey-playback[data-playback-mode="quick-recap"]').waitFor({ state: "visible" });
    return;
  }
  const play = page.locator(".living-atlas__active-play");
  await play.click();
  const menu = page.locator('.living-atlas__playback-mode-menu [data-playback-mode-option="full"]');
  await menu.waitFor({ state: "visible" });
  await menu.click();
  if (await page.locator(".journey-playback").count() === 0) {
    await page.waitForFunction(() => {
      const button = document.querySelector(".living-atlas__active-play");
      return button instanceof HTMLButtonElement && !button.disabled;
    });
    await play.click();
  }
  await page.locator('.journey-playback[data-playback-mode="full"]').waitFor({ state: "visible" });
  await page.locator(".journey-playback__tempo select").selectOption("immersive");
}

async function reachPlaybackVideo(page, complete = false) {
  await page.locator(".journey-playback__tempo select").selectOption("fast");
  await page.waitForFunction((id) => {
    const stage = document.querySelector(".journey-playback .playback-media-presentation");
    return stage?.getAttribute("data-presented-asset") === id
      && stage.getAttribute("data-media-presentation") === "settled";
  }, videoId, { timeout: 60_000 });
  if (complete) {
    await page.locator('.journey-playback__controls button[aria-label="重新播放"]')
      .waitFor({ state: "attached", timeout: 60_000 });
  } else {
    await page.locator('.journey-playback__controls button[aria-label="暂停播放"]')
      .evaluate((button) => button.click());
    await page.locator(".journey-playback.is-paused").waitFor();
  }
}

async function expectAtlasReturn(page, mobile = false) {
  await page.locator(".journey-playback").waitFor({ state: "detached" });
  const selection = mobile ? ".mobile-v2__journey-chip strong"
    : '.living-atlas__journey-rail button[aria-current="true"] strong';
  await page.waitForFunction(({ selection, mobile, title }) => {
    const active = document.querySelector(mobile ? ".mobile-v2__journey-chip" : ".living-atlas__active");
    return document.querySelector(selection)?.textContent === title && active && !active.hidden && !active.inert;
  }, { selection, mobile, title: journey.title }, { timeout: 10_000 });
  const returned = await page.evaluate((selection) => ({
    selectedJourney: document.querySelector(selection)?.textContent,
    readers: document.querySelectorAll(".journey-story, .journey-stream, .journey-book, .journey-reader-loading, .mobile-v2__sheet, .journey-playback").length,
    playingMedia: [...document.querySelectorAll("audio, video")].filter((node) => !node.paused && !node.ended).length,
  }), selection);
  assert.deepEqual(returned, { selectedJourney: journey.title, readers: 0, playingMedia: 0 });
  return returned;
}

async function recordArrivalProjection(page) {
  await page.evaluate(({ longitude, latitude }) => {
    const root = document.querySelector(".journey-playback");
    if (!root) throw new Error("Playback root missing before arrival recording");
    window.__qaPlaybackCameraArrival = [];
    const capture = () => {
      if (root.dataset.playbackPhase !== "stop" || root.dataset.playbackStep !== "6"
          || window.__qaPlaybackCameraArrival.length) return;
      const heading = root.querySelector(".journey-playback__stop h3");
      const headingRect = heading?.getBoundingClientRect();
      if (!(heading instanceof HTMLElement) || !headingRect?.width || !headingRect.height) return;
      const hit = document.elementFromPoint(headingRect.left + headingRect.width / 2,
        headingRect.top + headingRect.height / 2);
      if (root.dataset.arrivalGate === "pending" || (hit !== heading && !heading.contains(hit))) return;
      const map = document.querySelector(".detailed-earth-map");
      const rect = map?.getBoundingClientRect();
      const point = window.__detailedEarthMapProject?.(longitude, latitude) ?? null;
      const center = map?.dataset.mapCameraObservation?.split(",").map(Number) ?? [];
      window.__qaPlaybackCameraArrival.push({
        following: root.dataset.cameraFollow, mapOwner: map?.dataset.diveOwner ?? null,
        center, point, mapCenter: rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null,
        visible: true,
      });
    };
    const observer = new MutationObserver(capture);
    observer.observe(root, { attributes: true, childList: true, subtree: true });
    capture();
  }, points[2]);
}

async function armArrivalGateTrace(page, step) {
  await page.evaluate((expectedStep) => {
    const root = document.querySelector(".journey-playback");
    if (!(root instanceof HTMLElement)) throw new Error("Playback root missing before arrival gate trace");
    const trace = { pending: [], settled: null };
    window.__qaPlaybackArrivalGateTrace = trace;
    const read = () => {
      const heading = root.querySelector(".journey-playback__stop h3");
      const headingRect = heading?.getBoundingClientRect();
      const hit = headingRect?.width && headingRect.height
        ? document.elementFromPoint(headingRect.left + headingRect.width / 2,
          headingRect.top + headingRect.height / 2) : null;
      const fill = root.querySelector(".journey-playback__progress-fill");
      const track = root.querySelector(".journey-playback__progress");
      const center = document.querySelector(".detailed-earth-map")?.dataset.mapCameraObservation
        ?.split(",").map(Number) ?? [];
      return {
        step: root.dataset.playbackStep, phase: root.dataset.playbackPhase,
        gate: root.dataset.arrivalGate, following: root.dataset.cameraFollow,
        headingPresent: Boolean(heading), headingHit: hit === heading || Boolean(heading?.contains(hit)),
        center,
        fraction: fill && track?.getBoundingClientRect().width
          ? fill.getBoundingClientRect().width / track.getBoundingClientRect().width : null,
        transitionSeconds: fill ? Number.parseFloat(getComputedStyle(fill).transitionDuration) : null,
      };
    };
    const sample = () => {
      if (!root.isConnected) return;
      const current = read();
      if (current.step === String(expectedStep) && current.phase === "stop") {
        if (current.gate === "pending") trace.pending.push(current);
        else if (trace.pending.length) {
          trace.settled = current;
          return;
        }
      } else if (trace.pending.length) {
        trace.settled = current;
        return;
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, step);
}

async function waitForCenteredStop(page, step, point) {
  const handle = await page.waitForFunction(({ step, longitude, latitude }) => {
    const root = document.querySelector(".journey-playback");
    const map = document.querySelector(".detailed-earth-map");
    const heading = root?.querySelector(".journey-playback__stop h3");
    const headingRect = heading?.getBoundingClientRect();
    const headingHit = headingRect?.width && headingRect.height
      ? document.elementFromPoint(headingRect.left + headingRect.width / 2,
        headingRect.top + headingRect.height / 2) : null;
    const center = map?.dataset.mapCameraObservation?.split(",").map(Number);
    const projected = window.__detailedEarthMapProject?.(longitude, latitude);
    const mapRect = map?.getBoundingClientRect();
    const projectedDistance = projected && mapRect
      ? Math.hypot(projected.x - (mapRect.left + mapRect.width / 2),
        projected.y - (mapRect.top + mapRect.height / 2)) : Infinity;
    if (root?.dataset.playbackStep !== String(step) || root.dataset.playbackPhase !== "stop"
      || root.dataset.arrivalGate === "pending" || root.dataset.cameraFollow !== "follow"
      || (headingHit !== heading && !heading?.contains(headingHit)) || center?.length !== 2
      || Math.hypot(center[0] - longitude, center[1] - latitude) >= 0.05
      || projectedDistance >= 30) return false;
    return { center, projectedDistance, heading: heading?.textContent };
  }, { step, ...point }, { timeout: 15_000 });
  return handle.jsonValue();
}

await runLane("playback-manual-camera", async () => {
  // Only a reader that actually launched Playback should receive the last
  // presented video. Reopen Story after verifying the old video stopped.
  {
    const { page, errors } = await open();
    try {
      await page.locator(".living-atlas__active-actions button").first().click();
      await page.locator(".journey-story").waitFor({ state: "visible" });
      const osaka = page.locator(`.journey-story__route-points button[data-route-point-id="${points[2].id}"]`);
      await osaka.click();
      await page.waitForFunction((id) => document.querySelector(
        `.journey-story__route-points button[data-route-point-id="${id}"]`,
      )?.getAttribute("aria-pressed") === "true", points[2].id);
      const initialStory = await visibleVideo(page, ".journey-story__media", videoId);
      await page.locator(".journey-story__fullscreen-entry").click();
      await page.locator(".journey-story-fullscreen").waitFor({ state: "visible" });
      const fullscreen = await visibleVideo(page, ".journey-story-fullscreen", videoId);
      const fullscreenBox = await page.locator(".journey-story-fullscreen").boundingBox();
      assert.ok(fullscreenBox, "fullscreen must remain visible before Close");
      await page.mouse.move(fullscreenBox.x + fullscreenBox.width - 40, fullscreenBox.y + 40);
      await page.locator(".journey-story-fullscreen__close").waitFor({ state: "visible" });
      await page.locator(".journey-story-fullscreen__close").click();
      await page.locator(".journey-story-fullscreen").waitFor({ state: "hidden" });
      const inlineReturn = await visibleVideo(page, ".journey-story__media", videoId);

      await page.locator('.journey-story__media-nav button[aria-label="自动浏览当前媒体"]').click();
      await page.waitForFunction((id) => {
        const video = document.querySelector(`.journey-story__media video[data-shared-media-id="${id}"]`);
        return video instanceof HTMLVideoElement && !video.paused;
      }, videoId);
      await page.evaluate((id) => {
        window.__qaJointOldStoryVideo = document.querySelector(
          `.journey-story__media video[data-shared-media-id="${id}"]`,
        );
      }, videoId);
      await page.locator(".journey-story__close").click();
      await page.locator(".journey-story").waitFor({ state: "detached" });
      await page.waitForFunction(() => window.__qaJointOldStoryVideo instanceof HTMLVideoElement
        && !window.__qaJointOldStoryVideo.isConnected && window.__qaJointOldStoryVideo.paused,
      null, { timeout: 5_000 });
      const oldStoryStopped = await page.evaluate(() => ({
        disconnected: window.__qaJointOldStoryVideo instanceof HTMLVideoElement
          && !window.__qaJointOldStoryVideo.isConnected,
        paused: window.__qaJointOldStoryVideo instanceof HTMLVideoElement
          && window.__qaJointOldStoryVideo.paused,
      }));
      assert.ok(oldStoryStopped.disconnected && oldStoryStopped.paused,
        `old Story video kept playing after leaving Story: ${JSON.stringify(oldStoryStopped)}`);

      await startPlayback(page);
      await armPauseAtStop(page, 6);
      await page.locator(".journey-playback__tempo select").selectOption("fast");
      const osakaStop = await waitForCapturedStop(page, 6);
      await waitForVisibleStop(page, 6);
      await page.locator('.journey-playback__controls button[aria-label="下一个章节"]').click();
      await page.waitForFunction(() => document.querySelector(".journey-playback")?.dataset.playbackPhase === "media"
        && document.querySelector(".journey-playback")?.dataset.playbackStep === "7");
      const playback = await visibleVideo(page, ".journey-playback", videoId);
      await page.locator(".journey-playback__close").click();
      const atlas = await expectAtlasReturn(page);

      // Reopen Story explicitly. Its recap may use a different plan, so
      // identify the video by its settled asset, independently of step order.
      await startPlayback(page, "story");
      await reachPlaybackVideo(page);
      await page.locator(".journey-playback__close").click();
      await page.locator(".journey-playback").waitFor({ state: "detached" });
      await page.locator(".journey-story").waitFor({ state: "visible" });
      assert.equal(await osaka.getAttribute("aria-pressed"), "true", "Playback returned to another Route Point");
      const returnedStory = await visibleVideo(page, ".journey-story__media", videoId);
      assert.equal(returnedStory.paused, true, "returned Story started playing without user input");
      const playButton = page.locator('.journey-story__media-nav button[aria-label="自动浏览当前媒体"]');
      const reachable = await playButton.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return hit === button || button.contains(hit);
      });
      assert.ok(reachable, "stale presentation intercepts returned Story play control");
      const returnTime = await page.locator(`.journey-story__media video[data-shared-media-id="${videoId}"]`)
        .evaluate((video) => video.currentTime);
      await playButton.click();
      await page.waitForFunction(({ id, before }) => {
        const video = document.querySelector(`.journey-story__media video[data-shared-media-id="${id}"]`);
        return video instanceof HTMLVideoElement && !video.paused && video.currentTime > before + 0.1;
      }, { id: videoId, before: returnTime }, { polling: "raf", timeout: 8_000 });
      assert.deepEqual(errors, []);
      reports.push({ mode: "story-fullscreen-playback-video-return", routePointId: points[2].id,
        initialStory, fullscreen, inlineReturn, oldStoryStopped, osakaStop, playback, atlas,
        returnedStory, playControlReachable: reachable });
    } finally { await page.close(); }
  }

  // #245: only Story-originated Escape restores the committed media. A card
  // exit and natural completion leave the selected Journey on the globe.
  for (const ending of ["manual-exit-on-media", "story-exit-on-media", "completed"]) {
    const { page, errors } = await open();
    try {
      await startPlayback(page, ending === "story-exit-on-media" ? "story" : "atlas");
      await reachPlaybackVideo(page, ending === "completed");
      await page.keyboard.press("Escape");
      let returned;
      if (ending !== "story-exit-on-media") {
        returned = await expectAtlasReturn(page);
      } else {
        await page.locator(".journey-playback").waitFor({ state: "detached" });
        await page.locator(".journey-story").waitFor({ state: "visible" });
        returned = await page.waitForFunction(({ id, pointId }) => {
          const current = document.querySelector('.journey-story [data-media-page="current"]')
            ?.getAttribute("data-media-page-id") ?? null;
          const pressed = document.querySelector(
            `.journey-story__route-points button[data-route-point-id="${pointId}"]`,
          )?.getAttribute("aria-pressed") ?? null;
          window.__qaPlaybackReturnLast = { current, pressed };
          return current === id && pressed === "true" ? { current, pressed } : false;
        }, { id: videoId, pointId: points[2].id }, { timeout: 10_000 })
          .then((handle) => handle.jsonValue())
          .catch(async (error) => {
            const last = await page.evaluate(() => window.__qaPlaybackReturnLast ?? null);
            throw new Error(`Playback ${ending} did not return to the last presented media: ${JSON.stringify(last)}`,
              { cause: error });
          });
      }
      assert.deepEqual(errors, []);
      reports.push({ mode: `playback-return:${ending}`, returned });
    } finally { await page.close(); }
  }

  // Direct sheet playback must not launch the preferred reader on exit.
  for (const [mode, reader, exit] of [["quick-recap", "stream", "tap"], ["full", "book-3d", "Escape"]]) {
    const { page, errors } = await open({ mobile: true, reduced: true, reader });
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".mobile-v2__journey-chip").tap();
      await page.locator(`.mobile-v2__sheet [data-playback-mode-option="${mode}"]`).tap();
      const overlay = page.locator(`.journey-playback[data-playback-mode="${mode}"]`);
      await overlay.waitFor({ state: "visible", timeout: 8_000 });
      if (exit === "tap") await overlay.locator(".journey-playback__close").tap();
      else await page.keyboard.press("Escape");
      const returned = await expectAtlasReturn(page, true);
      assert.deepEqual(errors, []);
      reports.push({ mode: `mobile-sheet:${mode}:${exit}`, reader, returned });
    } finally { await page.close(); }
  }

  // Detail map: real keyboard pan and drag claim the camera; the director keeps
  // advancing content, then Return and Back restore the latest explicit location.
  {
    const { page, errors } = await open();
    try {
      await enterDetail(page);
      await startPlayback(page);
      await page.waitForFunction(() => document.querySelector(".detailed-earth-map")?.dataset.mapCameraObservation?.split(",").length === 2,
        null, { timeout: 10_000 });
      await page.waitForFunction(() => document.querySelector(".journey-playback")?.dataset.playbackPhase === "stop"
        && document.querySelector(".journey-playback")?.dataset.playbackStep === "1", null, { timeout: 40_000 });
      await page.locator('.journey-playback__controls button[aria-label="暂停播放"]').click();
      await page.locator(".journey-playback.is-paused").waitFor();
      await waitForVisibleStop(page, 1);
      const wheelPoint = await stopBlankPoint(page);
      const scaleBeforeWheel = await page.evaluate(({ longitude, latitude }) => {
        const a = window.__detailedEarthMapProject?.(longitude, latitude);
        const b = window.__detailedEarthMapProject?.(longitude + 1, latitude);
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null;
      }, points[0]);
      assert.ok(scaleBeforeWheel && scaleBeforeWheel > 0, "detail map must publish real projection before wheel");
      await page.mouse.move(wheelPoint.x, wheelPoint.y);
      await page.evaluate(() => {
        window.__qaPlaybackCameraWheelEvents = [];
        document.addEventListener("wheel", (event) => {
          const canvas = document.querySelector(".maplibregl-canvas");
          window.__qaPlaybackCameraWheelEvents.push({
            trusted: event.isTrusted, deltaY: event.deltaY, targetIsCanvas: event.target === canvas,
            target: event.target instanceof Element ? event.target.className : null,
          });
        }, { capture: true, once: true });
      });
      await page.mouse.wheel(0, -120);
      try {
        await page.waitForFunction(({ longitude, latitude, baseline }) => {
          const a = window.__detailedEarthMapProject?.(longitude, latitude);
          const b = window.__detailedEarthMapProject?.(longitude + 1, latitude);
          return document.querySelector(".journey-playback")?.dataset.cameraFollow === "free"
            && a && b && Math.hypot(a.x - b.x, a.y - b.y) > baseline * 1.05;
        }, { ...points[0], baseline: scaleBeforeWheel }, { timeout: 8_000 });
      } catch (error) {
        const wheelDebug = await page.evaluate(({ longitude, latitude, baseline, x, y }) => {
          const root = document.querySelector(".journey-playback");
          const map = document.querySelector(".detailed-earth-map");
          const canvas = document.querySelector(".maplibregl-canvas");
          const hit = document.elementFromPoint(x, y);
          const a = window.__detailedEarthMapProject?.(longitude, latitude);
          const b = window.__detailedEarthMapProject?.(longitude + 1, latitude);
          const scale = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null;
          return {
            phase: root?.dataset.playbackPhase, step: root?.dataset.playbackStep,
            following: root?.dataset.cameraFollow, mapOwner: map?.dataset.diveOwner,
            mapCenter: map?.dataset.mapCameraObservation, mapZoom: map?.dataset.handoffZoom,
            baseline, scale, scaleRatio: scale === null ? null : scale / baseline,
            canvasTabIndex: canvas?.tabIndex, hitIsCanvas: hit === canvas,
            hit: hit instanceof Element ? hit.className : null,
            wheelEvents: window.__qaPlaybackCameraWheelEvents ?? [],
          };
        }, { ...points[0], baseline: scaleBeforeWheel, x: wheelPoint.x, y: wheelPoint.y });
        throw new Error(`First Detail Map wheel did not release follow and zoom: ${JSON.stringify(wheelDebug)}`, { cause: error });
      }
      // MapLibre blocks keyboard pan while its scroll-zoom handler still owns
      // the gesture. Global map idle can lag tile loading after zoom settles.
      try {
        await page.waitForFunction(() => window.__detailedEarthMapScrollZoomActive?.() === false,
          null, { polling: "raf", timeout: 8_000 });
      } catch (error) {
        const state = await page.locator(".detailed-earth-map").evaluate((map) => ({
          scrollZoomActive: window.__detailedEarthMapScrollZoomActive?.(),
          center: map.dataset.mapCameraObservation,
          readiness: map.dataset.mapReadiness, owner: map.dataset.diveOwner,
        }));
        throw new Error(`Detail Map never released wheel ownership: ${JSON.stringify(state)}`, { cause: error });
      }
      const canvas = page.locator(".maplibregl-canvas");
      assert.equal(await canvas.evaluate((node) => node.tabIndex), 0, "detail map canvas must be keyboard reachable");
      await canvas.focus();
      assert.ok(await canvas.evaluate((node) => document.activeElement === node), "detail map canvas did not take focus");
      const beforeKey = await snapshot(page);
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction((before) => {
        const root = document.querySelector(".journey-playback");
        const center = document.querySelector(".detailed-earth-map")?.dataset.mapCameraObservation?.split(",").map(Number);
        return root?.dataset.cameraFollow === "free" && center?.length === 2
          && Math.hypot(center[0] - before[0], center[1] - before[1]) > 0.0001;
      }, beforeKey.mapCenter, { timeout: 8_000 });
      assert.equal(await page.locator(".journey-playback").getAttribute("aria-modal"), "false");
      const beforeStopDrag = await snapshot(page);
      await page.mouse.move(wheelPoint.x, wheelPoint.y);
      await page.mouse.down();
      await page.mouse.move(wheelPoint.endX, wheelPoint.endY, { steps: 6 });
      await page.mouse.up();
      await page.waitForFunction((before) => {
        const root = document.querySelector(".journey-playback");
        const center = document.querySelector(".detailed-earth-map")?.dataset.mapCameraObservation?.split(",").map(Number);
        return root?.dataset.playbackPhase === "stop" && root.dataset.cameraFollow === "free"
          && center?.length === 2 && Math.hypot(center[0] - before[0], center[1] - before[1]) > 0.0001;
      }, beforeStopDrag.mapCenter, { timeout: 8_000 });
      await armArrivalGateTrace(page, 3);
      await armPauseAtStop(page, 3);
      await page.locator('.journey-playback__controls button[aria-label="继续播放"]').click();
      await page.waitForFunction(() => document.querySelector(".journey-playback")?.dataset.playbackPhase === "travel"
        && document.querySelector(".journey-playback")?.dataset.playbackStep === "2", null, { timeout: 40_000 });
      const beforeDrag = await snapshot(page);
      const drag = await dragSurface(page, true);
      await page.waitForFunction((before) => {
        const center = document.querySelector(".detailed-earth-map")?.dataset.mapCameraObservation?.split(",").map(Number);
        return center?.length === 2 && Math.hypot(center[0] - before[0], center[1] - before[1]) > 0.0001;
      }, beforeDrag.mapCenter, { timeout: 8_000 });
      const free = await snapshot(page);
      const stopCapture = await waitForCapturedStop(page, 3);
      await waitForVisibleStop(page, 3);
      assert.equal((await page.evaluate(() => window.__qaPlaybackArrivalGateTrace.pending)).length, 0,
        "an automatic Stop with a free camera must not wait for camera arrival");
      const populatedStop = await stopBlankPoint(page);
      assert.equal(populatedStop.chapterDensity, "single", "Seoul image chapter must use populated stop layout");
      // #126 R2 Q3: a populated chapter's caption is content-sized in the top
      // row (capped at 34% of the stage), not a fixed 36% band and not the
      // centred single-item layout of an empty chapter.
      assert.ok(populatedStop.stageHeight > 0 && populatedStop.stopRect.height > 0
        && populatedStop.stopRect.height <= populatedStop.stageHeight * 0.34 + 1
        && populatedStop.stopRect.y < populatedStop.stageHeight * 0.2,
      `populated stop must sit in the content-sized caption row: ${JSON.stringify(populatedStop)}`);
      const beforePopulatedDrag = await snapshot(page);
      await page.mouse.move(populatedStop.x, populatedStop.y);
      await page.mouse.down();
      await page.mouse.move(populatedStop.endX, populatedStop.endY, { steps: 6 });
      await page.mouse.up();
      await page.waitForFunction((before) => {
        const root = document.querySelector(".journey-playback");
        const center = document.querySelector(".detailed-earth-map")?.dataset.mapCameraObservation?.split(",").map(Number);
        return root?.dataset.playbackPhase === "stop" && root.dataset.playbackStep === "3"
          && root.dataset.cameraFollow === "free" && center?.length === 2
          && Math.hypot(center[0] - before[0], center[1] - before[1]) > 0.0001;
      }, beforePopulatedDrag.mapCenter, { timeout: 8_000 });
      await page.locator('.journey-playback__controls button[aria-label="继续播放"]').click();
      await page.waitForFunction((asset) => document.querySelector(`[data-presented-asset="${asset}"]`)
        ?.getAttribute("data-media-presentation") === "settled", imageId, { timeout: 60_000 });
      const media = await snapshot(page);
      assert.equal(media.following, "free", "media presentation cannot retake the camera");
      assert.equal(media.focusRevision, free.focusRevision, "automatic chapter advance cannot issue focus commands");
      const image = await visibleImage(page, imageId);
      assert.deepEqual(errors, []);
      reports.push({ mode: "detail", input: "stop blank wheel and drag, keyboard, travel drag",
        stopBlank: wheelPoint, populatedStop, drag, free, media, image, stopCapture });
      await page.locator(".journey-playback__return-location").click();
      await page.waitForFunction((revision) => document.querySelector(".journey-playback")?.dataset.cameraFollow === "follow"
        && Number(document.querySelector("[data-qa-route-point-context-focus]")?.getAttribute("data-focus-revision")) > revision,
      free.focusRevision, { timeout: 5_000 });
      const returned = await snapshot(page);
      assert.ok(returned.focusPoint?.includes(`${points[1].latitude},${points[1].longitude}`),
        `Return should focus current Route Point: ${JSON.stringify(returned)}`);
      await page.waitForFunction(({ latitude, longitude }) => {
        const map = document.querySelector(".detailed-earth-map");
        const center = map?.dataset.mapCameraObservation?.split(",").map(Number);
        const point = window.__detailedEarthMapProject?.(longitude, latitude);
        const rect = map?.getBoundingClientRect();
        return center?.length === 2 && Math.hypot(center[0] - longitude, center[1] - latitude) < 0.01
          && point && rect && Math.hypot(point.x - (rect.left + rect.width / 2),
            point.y - (rect.top + rect.height / 2)) < 20;
      }, points[1], { timeout: 10_000 });
      await recordArrivalProjection(page);
      await page.locator(".journey-playback__tempo select").selectOption("fast");
      await page.waitForFunction(() => window.__qaPlaybackCameraArrival?.length > 0,
        null, { timeout: 60_000 });
      await page.locator('.journey-playback__controls button[aria-label="暂停播放"]').click();
      const arrival = await page.evaluate(() => window.__qaPlaybackCameraArrival[0]);
      assert.equal(arrival.following, "follow");
      assert.equal(arrival.mapOwner, "detail");
      assert.ok(arrival.visible && arrival.point && arrival.mapCenter,
        `arrival must have a projected destination: ${JSON.stringify(arrival)}`);
      assert.ok(Math.hypot(arrival.center[0] - points[2].longitude,
        arrival.center[1] - points[2].latitude) < 0.05,
      `fast long-haul arrival preceded camera settlement: ${JSON.stringify(arrival)}`);
      assert.ok(Math.hypot(arrival.point.x - arrival.mapCenter.x,
        arrival.point.y - arrival.mapCenter.y) < 30,
      `fast long-haul arrival projected away from destination: ${JSON.stringify(arrival)}`);
      reports.push({ mode: "detail-fast-long-haul", arrival });
      await page.locator('.journey-playback__controls button[aria-label="上一个章节"]').click();
      await page.waitForFunction((asset) => document.querySelector(".journey-playback")?.dataset.playbackStep === "4"
        && document.querySelector(`[data-presented-asset="${asset}"]`)?.getAttribute("data-media-presentation") === "settled"
        && document.querySelector(".journey-playback")?.dataset.playbackPresentationHold === "none",
      imageId, { timeout: 15_000 });
      await page.locator('.journey-playback__close').click();
      const atlas = await expectAtlasReturn(page);
      reports.push({ mode: "detail", returnAndBack: returned, lastPresentedAsset: imageId, atlas });
    } finally { await page.close(); }
  }

  // A long-haul camera flight must own a crossed-point Stop before the chapter
  // consumes time. The native progress scrub is a second, independent intent.
  {
    const london = { ...journey.routePoints[1], id: "qa-camera-london", sortOrder: 1,
      latitude: 51.5072, longitude: -0.1276, label: "伦敦" };
    const longHaulJourney = {
      ...journey,
      routePoints: [journey.routePoints[0], london,
        { ...journey.routePoints[1], sortOrder: 2 }, { ...journey.routePoints[2], sortOrder: 3 }],
    };
    const { page, errors } = await open({ fixtureJourney: longHaulJourney });
    try {
      await enterDetail(page);
      await startPlayback(page);
      await armPauseAtStop(page, 1);
      await waitForCapturedStop(page, 1);
      await waitForVisibleStop(page, 1);
      await waitForCenteredStop(page, 1, points[0]);

      await armArrivalGateTrace(page, 3);
      await page.locator('.journey-playback__controls button[aria-label="下一个章节"]').click();
      await page.waitForFunction(() => window.__qaPlaybackArrivalGateTrace?.pending.length > 0,
        null, { timeout: 8_000 });
      const pendingGate = await page.evaluate(() => window.__qaPlaybackArrivalGateTrace.pending[0]);
      assert.equal(pendingGate.step, "3", "explicit Next must reach London's Stop");
      assert.equal(pendingGate.following, "follow", "explicit Next must reclaim the camera");
      assert.equal(pendingGate.headingPresent, false, "Stop heading appeared before camera settlement");
      await page.locator('.journey-playback__controls button[aria-label="继续播放"]').click();

      await page.waitForFunction(() => window.__qaPlaybackArrivalGateTrace?.settled !== null,
        null, { timeout: 15_000 });
      const gateTrace = await page.evaluate(() => window.__qaPlaybackArrivalGateTrace);
      assert.equal(gateTrace.settled.gate, "settled", `arrival gate did not settle: ${JSON.stringify(gateTrace)}`);
      assert.ok(gateTrace.pending.every((frame) => !frame.headingPresent),
        `Stop heading leaked during flight: ${JSON.stringify(gateTrace)}`);
      const heldFrames = gateTrace.pending.filter((frame) => frame.transitionSeconds === 0
        && Number.isFinite(frame.fraction) && frame.center.length === 2);
      assert.ok(heldFrames.length >= 2, `no observable held camera flight: ${JSON.stringify(gateTrace)}`);
      const fractions = heldFrames.map((frame) => frame.fraction);
      assert.ok(Math.max(...fractions) - Math.min(...fractions) < 0.002,
        `Stop chapter consumed progress before camera settlement: ${JSON.stringify(gateTrace)}`);
      assert.ok(Math.hypot(heldFrames.at(-1).center[0] - heldFrames[0].center[0],
        heldFrames.at(-1).center[1] - heldFrames[0].center[1]) > 1,
      `camera did not move during held Stop: ${JSON.stringify(gateTrace)}`);
      const centered = await waitForCenteredStop(page, 3, london);
      await page.locator('.journey-playback__controls button[aria-label="下一个章节"]').click();
      await page.waitForFunction(() => document.querySelector(".journey-playback")?.dataset.playbackStep === "6"
        && document.querySelector(".journey-playback")?.dataset.playbackPhase === "media",
      null, { timeout: 15_000 });
      const image = await visibleImage(page, imageId);
      await page.locator('.journey-playback__controls button[aria-label="暂停播放"]').click();
      await page.locator(".journey-playback.is-paused").waitFor();

      await armArrivalGateTrace(page, 8);
      const scrubTarget = await page.locator('.journey-playback__progress input[type="range"]').evaluate((range) => {
        const tick = document.querySelectorAll(".journey-playback__progress-chapters i")[3];
        if (!(tick instanceof HTMLElement)) throw new Error("Osaka Stop scrub tick missing");
        const fraction = Number.parseFloat(tick.style.left) / 100 + 0.004;
        const rect = range.getBoundingClientRect();
        const thumbInset = 8;
        return { x: rect.left + thumbInset + (rect.width - thumbInset * 2) * fraction,
          y: rect.top + rect.height / 2, fraction };
      });
      await page.mouse.click(scrubTarget.x, scrubTarget.y);
      await page.waitForFunction(() => window.__qaPlaybackArrivalGateTrace?.pending.length > 0,
        null, { timeout: 8_000 });
      const scrubPending = await page.evaluate(() => window.__qaPlaybackArrivalGateTrace.pending[0]);
      assert.equal(scrubPending.step, "8", `native scrub missed Osaka Stop: ${JSON.stringify({ scrubTarget, scrubPending })}`);
      assert.equal(scrubPending.headingPresent, false, "scrubbed Stop appeared before camera settlement");
      await page.locator('.journey-playback__controls button[aria-label="上一个章节"]').click();
      await page.waitForFunction((asset) => document.querySelector(".journey-playback")?.dataset.playbackStep === "6"
        && document.querySelector(".journey-playback")?.dataset.playbackPhase === "media"
        && document.querySelector(".journey-playback")?.dataset.arrivalGate === "none"
        && document.querySelector(`[data-presented-asset="${asset}"]`)?.getAttribute("data-media-presentation") === "settled",
      imageId, { timeout: 15_000 });
      await page.locator(".journey-playback__close").click();
      const atlas = await expectAtlasReturn(page);
      assert.deepEqual(errors, []);
      reports.push({ mode: "detail-long-haul-arrival-gate", pendingSamples: gateTrace.pending.length,
        heldProgress: [Math.min(...fractions), Math.max(...fractions)], centered, image,
        scrubTarget, scrubPending, lastPresentedAsset: imageId, atlas });
    } finally { await page.close(); }
  }

  // A manual chapter choice at the same Route Point reclaims a released Detail
  // camera; the automatic stop -> media transition above must keep it free.
  {
    const { page, errors } = await open();
    try {
      await enterDetail(page);
      await startPlayback(page);
      await armPauseAtStop(page, 3);
      const stopCapture = await waitForCapturedStop(page, 3);
      await waitForVisibleStop(page, 3);
      const wheelPoint = await stopBlankPoint(page);
      await page.mouse.move(wheelPoint.x, wheelPoint.y);
      await page.mouse.wheel(0, -120);
      await page.waitForFunction(() => document.querySelector(".journey-playback")?.dataset.cameraFollow === "free",
        null, { timeout: 8_000 });
      const beforeDrag = await snapshot(page);
      await page.mouse.move(wheelPoint.x, wheelPoint.y);
      await page.mouse.down();
      await page.mouse.move(wheelPoint.endX, wheelPoint.endY, { steps: 6 });
      await page.mouse.up();
      await page.waitForFunction((before) => {
        const center = document.querySelector(".detailed-earth-map")?.dataset.mapCameraObservation?.split(",").map(Number);
        return center?.length === 2 && Math.hypot(center[0] - before[0], center[1] - before[1]) > 0.01;
      }, beforeDrag.mapCenter, { timeout: 8_000 });
      const free = await snapshot(page);
      assert.equal(free.following, "free");
      await page.mouse.move(16, 16);
      await page.locator('.journey-playback__controls button[aria-label="下一个章节"]').click();
      await page.waitForFunction((revision) => {
        const root = document.querySelector(".journey-playback");
        const focus = document.querySelector("[data-qa-route-point-context-focus]");
        return root?.dataset.playbackStep === "4" && root.dataset.playbackPhase === "media"
          && root.dataset.cameraFollow === "follow" && Number(focus?.dataset.focusRevision) > revision;
      }, free.focusRevision, { timeout: 10_000 });
      await page.waitForFunction(({ longitude, latitude }) => {
        const map = document.querySelector(".detailed-earth-map");
        const center = map?.dataset.mapCameraObservation?.split(",").map(Number);
        const point = window.__detailedEarthMapProject?.(longitude, latitude);
        const rect = map?.getBoundingClientRect();
        return center?.length === 2 && Math.hypot(center[0] - longitude, center[1] - latitude) < 0.01
          && point && rect && Math.hypot(point.x - (rect.left + rect.width / 2),
            point.y - (rect.top + rect.height / 2)) < 20;
      }, points[1], { timeout: 10_000 });
      const returned = await snapshot(page);
      assert.ok(returned.focusPoint?.includes(`${points[1].latitude},${points[1].longitude}`),
        `explicit same-point Next focused another location: ${JSON.stringify(returned)}`);
      assert.equal(await page.locator(".journey-playback").getAttribute("data-arrival-gate"), "none",
        "an already settled Route Point must not open an arrival gate");
      assert.deepEqual(errors, []);
      reports.push({ mode: "detail-explicit-same-point-next", wheelPoint, free, returned, stopCapture });
    } finally { await page.close(); }
  }

  // Reduced Motion on a phone starts with the particle renderer. Its trusted
  // gesture must still release follow and expose a reachable 44px Return target.
  {
    const { page, errors, imageRequested, releaseImage } = await open({ mobile: true, reduced: true, holdImage: true });
    try {
      await startPlayback(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => document.querySelector(".living-atlas")?.dataset.mobileV2 === "on");
      await page.waitForFunction(() => document.querySelector(".journey-playback")?.dataset.playbackPhase === "travel"
        && document.querySelector(".journey-playback")?.dataset.playbackStep === "2", null, { timeout: 40_000 });
      const before = await snapshot(page);
      const drag = await touchDragParticle(page);
      await page.waitForFunction((previous) => {
        const current = window.__particleEarthDebug?.();
        return current?.manualFocusOwner && Math.hypot(current.rotationX - previous.rotationX,
          current.rotationY - previous.rotationY) > 0.001;
      }, before, { timeout: 5_000 });
      const free = await snapshot(page);
      let deadline;
      try {
        await Promise.race([
          imageRequested,
          new Promise((_resolve, reject) => {
            deadline = setTimeout(() => reject(new Error("image read was never requested")), 30_000);
          }),
        ]);
      } finally { clearTimeout(deadline); }
      assert.equal((await snapshot(page)).following, "free", "slow media read cannot recapture the camera");
      releaseImage();
      await page.waitForFunction((asset) => document.querySelector(`[data-presented-asset="${asset}"]`)
        ?.getAttribute("data-media-presentation") === "settled", imageId, { timeout: 60_000 });
      const media = await snapshot(page);
      assert.equal(media.following, "free");
      assert.equal(media.focusRevision, free.focusRevision);
      const image = await visibleImage(page, imageId);
      const returnButton = page.locator(".journey-playback__return-location");
      const target = await returnButton.evaluate((button) => {
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return { x: box.left + box.width / 2, y: box.top + box.height / 2,
          width: box.width, height: box.height, hit: hit === button || button.contains(hit) };
      });
      assert.ok(target.width >= 44 && target.height >= 44 && target.hit, `mobile Return target: ${JSON.stringify(target)}`);
      await page.touchscreen.tap(target.x, target.y);
      await page.waitForFunction(() => document.querySelector(".journey-playback")?.dataset.cameraFollow === "follow");
      assert.deepEqual(errors, []);
      reports.push({ mode: "particle-mobile-reduced", drag, free, media, image, returnTarget: target });
    } finally { releaseImage(); await page.close(); }
  }
}, {
  browser,
  checks: reports,
  evidence: () => ({ lane: "qa-playback-manual-camera", reports }),
});
