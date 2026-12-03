import { revealStoryViewingOptions } from "./qa-browser.mjs";
import { beginCloneScreenCapture } from "./qa-clone-screen-capture.mjs";
/**
 * #489 (ST-134). Story / immersive viewing: real input reaching the presented
 * transport, and the same-Route-Point media handoff staying continuous.
 *
 * The user-visible report this lane exists for is "clicking the video jumps to
 * the next media instead of playing", plus flicker/black-frame/stale-asset
 * observations across image<->video handoffs. Everything here therefore uses
 * the production Story components behind the normal preview entry, a real
 * decodable clip, and real synthetic pointer/keyboard input.
 *
 * Deliberately NOT done here, because it would prove nothing:
 *   - no `video.play()`, DOM `.click()`, state setter or force-click;
 *   - no relaxed autoplay policy, no artificial sleeps, no weakened hit tests;
 *   - `HTMLMediaElement` is never patched, so `currentTime` is the real one.
 *
 * What the continuity sampler actually claims is stated per check: it observes
 * the stage on every DOM mutation and on every animation frame its chain
 * delivers, and records which asset owns the painted foreground at points
 * inside the presented media's own aperture. That is evidence about those
 * points on those frames, not a proof about every pixel of every refresh, and
 * each graded window reports its tick count so the two sources stay separable.
 */
import { launchQaBrowser } from "./qa-browser.mjs";
import { gradeChapterRailReveal } from "./qa-chapter-rail-observation.mjs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

const origin = process.env.QA_ORIGIN ?? "http://127.0.0.1:4173";
const storyPath = "/?qaState=journey-story&qaMode=mixed-media-pair";

// The preview journey is image -> video -> video -> image -> image inside one
// scope, so every handoff class the acceptance names has an adjacent pair:
// image<->video (I1/V1), video<->video (V1/V2), video<->image (V2/I2) and
// image<->image (I2/I3).
const I1 = "00000000-0000-4000-8000-000000000100";
const V1 = "00000000-0000-4000-8000-000000000152";
const V2 = "00000000-0000-4000-8000-000000000153";
const I2 = "00000000-0000-4000-8000-000000000102";
const I3 = "00000000-0000-4000-8000-000000000103";
const SEQUENCE = [I1, V1, V2, I2, I3];
// Checked-in artworks and clips with deliberately different aspect ratios, so
// every handoff above is also a mixed-aspect-ratio handoff: a wide scroll, a
// square clip, a vertical clip, a tall coffin lid and a second wide picture.
// Checked against the files themselves rather than their names: 1920x1167,
// 1280x1916 and 1280x893. The previous `TALL_PHOTO` here was 1920x873 -- also
// landscape -- so the sequence claimed a mixed-aspect handoff it never ran.
const WIDE_PHOTO = "/artworks/china-handscroll.jpg";
const TALL_PHOTO = "/artworks/mughal-akbarnama.jpg";
const SECOND_WIDE_PHOTO = "/artworks/hokusai-wave.jpg";
const CLIP = "/demo-media/east-star-orbit.webm";
const VERTICAL_CLIP = "/demo-media/qa-vertical-drift.webm";

const ASSET_URLS = {
  [I1]: WIDE_PHOTO,
  [V1]: CLIP,
  [V2]: VERTICAL_CLIP,
  [I2]: TALL_PHOTO,
  [I3]: SECOND_WIDE_PHOTO,
};

const STAGE = ".journey-story__media";
const FULLSCREEN = ".journey-story-fullscreen";

const checks = [];
let failed = false;

function record(entry) {
  checks.push(entry);
  if (entry.failed) failed = true;
}

function deferred() {
  let resolve;
  const promise = new Promise((ready) => { resolve = ready; });
  return { promise, resolve };
}

async function waitForFixture(promise, timeoutMs, label) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`${label} did not occur within ${timeoutMs}ms`)), timeoutMs);
    })]);
  } finally { clearTimeout(timeout); }
}

const browser = await launchQaBrowser();

/**
 * Input modality is part of what this lane claims, so it is part of what the
 * lane produces. A phone-shaped viewport with `hasTouch` driven by `page.mouse`
 * still delivers `pointerType: "mouse"`, and the product branches on exactly
 * that:
 *
 *   - `JourneyStory.handleStorySheetPointerDown` returns early for
 *     `pointerType === "mouse"`, so the compact story sheet's own gesture never
 *     runs under a mouse;
 *   - the whole native video owns streams starting on it, including controls
 *     whose browser-owned geometry changes; stage-edge swipes and visible step
 *     buttons still navigate;
 *   - `pointercancel` effectively never fires for a mouse, leaving the stage's
 *     cancellation and capture-loss paths unexercised.
 *
 * So every compact-mobile profile below drives real browser touch input. The
 * points go through CDP `Input.dispatchTouchEvent` -- the same browser-level
 * injection `page.touchscreen.tap` uses -- and never through page-script
 * `dispatchEvent`, which would produce untrusted events and prove nothing about
 * hit testing, capture or native control ownership.
 */
const inputDrivers = new WeakMap();

function mouseDriver(page) {
  return {
    kind: "mouse",
    down: async (x, y) => { await page.mouse.move(x, y); await page.mouse.down(); },
    move: async (x, y) => { await page.mouse.move(x, y); },
    up: async () => { await page.mouse.up(); },
    click: async (x, y) => { await page.mouse.click(x, y); },
  };
}

async function touchDriver(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  // One finger, one identifier for the whole stream. `touchEnd` carries no
  // points: the protocol expects the remaining contacts, and there are none.
  const finger = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1 }];
  return {
    kind: "touch",
    down: async (x, y) => { await send("touchStart", finger(x, y)); },
    move: async (x, y) => { await send("touchMove", finger(x, y)); },
    up: async () => { await send("touchEnd", []); },
    click: async (x, y) => {
      // The step commits on pointerup, so this trusted touch can release
      // immediately without relying on a browser compatibility click.
      await send("touchStart", finger(x, y));
      await send("touchEnd", []);
    },
  };
}

/** The modality this page was opened with. Every gesture helper goes through it. */
function input(page) {
  const driver = inputDrivers.get(page);
  if (!driver) throw new Error("the page was opened without an input driver");
  return driver;
}

/**
 * What the page actually received, read back from the trusted events the
 * sampler recorded rather than from what this script believes it sent.
 */
async function observedPointerTypes(page) {
  return await page.evaluate(() => [...new Set((window.__qaStage?.gestures ?? [])
    .map((entry) => entry.pointerType).filter(Boolean))].sort());
}

/**
 * `readDelays` and `byteDelays` hold the read-url and the media response of one
 * asset back by a fixed number of milliseconds. This is the acceptance matrix's
 * own row -- delayed image decode, delayed video first frame, a representative
 * frame ready while the live transport is not, a stale result arriving late --
 * and it makes the readiness gating do work that a file served off localhost
 * never asks of it. It is a scenario, not a wait inserted to pass: nothing is
 * asserted about the delay itself, and no assertion is relaxed while it runs.
 * `readHolds` gates a signed read until the scenario releases it after input.
 */
async function createStoryPage({
  mobile = false, viewport, reducedMotion = "no-preference", path = storyPath,
  videoEvidence = false,
  readDelays = {}, readHolds = {}, byteDelays = {}, renewPausedVideo = false,
  renewalByteFailure = false, renewalReadFailure = false, renewalSameUrlRetry = false,
  expiredRangeFailure = false,
} = {}) {
  if (videoEvidence) await mkdir("artifacts/story-media", { recursive: true });
  const page = await browser.newPage({
    viewport: viewport ?? (mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }),
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: 1,
    reducedMotion,
    ...(videoEvidence ? { recordVideo: { dir: "artifacts/story-media",
      size: viewport ?? (mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }) } } : {}),
  });
  inputDrivers.set(page, mobile ? await touchDriver(page) : mouseDriver(page));
  const consoleErrors = [];
  const pageErrors = [];
  const mediaDelays = [];
  const renewalReads = [];
  const renewalBytes = [];
  const renewalReadStarted = deferred();
  const renewalByteStarted = deferred();
  const retryReadStarted = deferred();
  const retryByteStarted = deferred();
  const releaseRenewalRead = deferred();
  const releaseRenewalBytes = deferred();
  const releaseRetryRead = deferred();
  const releaseRetryBytes = deferred();
  const readCounts = new Map();
  const initialRead = { issuedAt: null, expiresAt: null };
  const preSeekRanges = [];
  const expiredRanges = [];
  const expiredRangeDenied = deferred();
  const releaseExpiredRanges = deferred();
  let expiredSeekArmedAt = Number.POSITIVE_INFINITY;
  const initialVideoBytes = expiredRangeFailure
    ? await readFile(new URL("../public/demo-media/east-star-orbit.webm", import.meta.url)) : null;
  let sameUrlRetryReadServed = false;
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(installStageSampler);
  await page.route("**/api/auth/get-session", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: "null",
  }));
  const hold = (ms) => ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : null;
  await page.route("**/api/uploads/assets/*/read-url", async (route) => {
    const request = route.request().url();
    const asset = Object.keys(ASSET_URLS).find((id) => request.includes(id));
    const count = (readCounts.get(asset) ?? 0) + 1;
    readCounts.set(asset, count);
    if (renewPausedVideo && asset === V1 && count > 1) {
      const entry = { count, startedAt: Date.now(), releasedAt: null };
      renewalReads.push(entry);
      if ((renewalByteFailure || renewalReadFailure) && count === 3) {
        retryReadStarted.resolve(entry);
        await releaseRetryRead.promise;
      } else {
        renewalReadStarted.resolve(entry);
        await releaseRenewalRead.promise;
      }
      entry.releasedAt = Date.now();
      if (renewalReadFailure && count === 2) {
        entry.outcome = "failed";
        return route.fulfill({ status: 503, contentType: "application/json",
          body: JSON.stringify({ error: "READ_TEMPORARILY_UNAVAILABLE", message: "signed read unavailable" }) });
      }
      entry.outcome = "ready";
      if (renewalSameUrlRetry && count === 3) sameUrlRetryReadServed = true;
    }
    if (readHolds[asset]) await readHolds[asset];
    await hold(readDelays[asset] ?? 0);
    const expiresAt = Date.now() + (renewPausedVideo && asset === V1 && count === 1
      ? 5_000 : 900_000);
    if (renewPausedVideo && asset === V1 && count === 1) {
      initialRead.issuedAt = Date.now();
      initialRead.expiresAt = expiresAt;
    }
    const url = renewPausedVideo && asset === V1
      ? `${CLIP}?storyRenewal=${renewalSameUrlRetry && count === 3 ? 2 : count}`
      : ASSET_URLS[asset] ?? WIDE_PHOTO;
    if (renewPausedVideo && asset === V1 && count > 1) renewalReads.at(-1).url = url;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        url,
        expiresAt: new Date(expiresAt).toISOString(),
      }),
    });
  });
  if (renewPausedVideo) await page.route(/\/demo-media\/east-star-orbit\.webm\?storyRenewal=\d+$/, async (route) => {
    if (new URL(route.request().url()).searchParams.get("storyRenewal") === "1") {
      if (expiredRangeFailure && initialVideoBytes) {
        const range = route.request().headers().range ?? null;
        const start = Number(/^bytes=(\d+)-/.exec(range ?? "")?.[1] ?? 0);
        // Include the bytes needed to paint a real early-seek frame. The late
        // native seek still has to fetch an uncached part of this 200368-byte clip.
        const initialPaintBytes = 180_224;
        if (start >= initialPaintBytes) {
          const requestedAt = Date.now();
          const serveSparsePreSeekRange = () => {
            // Follow-up preload requests keep progressing without filling the
            // later seek target before the user acts. This models a slow origin.
            const end = Math.min(start + (preSeekRanges.length === 0 ? 1_023 : 63), initialVideoBytes.length - 1);
            preSeekRanges.push({ range, requestedAt, start, end });
            return route.fulfill({ status: 206, contentType: "video/webm",
              headers: { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${initialVideoBytes.length}` },
              body: initialVideoBytes.subarray(start, end + 1) });
          };
          if (requestedAt < expiredSeekArmedAt) {
            return serveSparsePreSeekRange();
          }
          const seekStartedAt = await releaseExpiredRanges.promise;
          if (requestedAt < seekStartedAt) {
            return serveSparsePreSeekRange();
          }
          const entry = { url: route.request().url(), range, requestedAt, status: 403, at: Date.now() };
          expiredRanges.push(entry);
          expiredRangeDenied.resolve(entry);
          return route.fulfill({ status: 403, contentType: "text/plain", body: "expired signed range" });
        }
        const end = Math.min(initialPaintBytes - 1, initialVideoBytes.length - 1);
        return route.fulfill({ status: 206, contentType: "video/webm",
          headers: { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${initialVideoBytes.length}` },
          body: initialVideoBytes.subarray(start, end + 1) });
      }
      return route.continue();
    }
    const token = new URL(route.request().url()).searchParams.get("storyRenewal");
    const retryBytes = token === "3" || (renewalSameUrlRetry && sameUrlRetryReadServed);
    const entry = { url: route.request().url(), range: route.request().headers().range ?? null,
      startedAt: Date.now(), releasedAt: null, attempt: retryBytes ? "retry" : "renewal" };
    renewalBytes.push(entry);
    if ((renewalByteFailure || renewalReadFailure) && retryBytes) {
      retryByteStarted.resolve(entry);
      await releaseRetryBytes.promise;
    } else {
      renewalByteStarted.resolve(entry);
      await releaseRenewalBytes.promise;
    }
    entry.releasedAt = Date.now();
    if (renewalByteFailure && token === "2" && !retryBytes) {
      entry.outcome = "failed";
      return route.fulfill({ status: 503, contentType: "text/plain", body: "renewed media unavailable" });
    }
    entry.outcome = "continued";
    return route.continue();
  });
  for (const [asset, ms] of Object.entries(byteDelays)) {
    if (!ms) continue;
    await page.route(`**${ASSET_URLS[asset]}`, async (route) => {
      const delayed = { asset, startedAt: Date.now(), releasedAt: null, delayMs: ms,
        range: route.request().headers().range ?? null };
      mediaDelays.push(delayed);
      await hold(ms);
      delayed.releasedAt = Date.now();
      return route.continue();
    });
  }
  const pageUrl = new URL(path, origin);
  // Exercise the component's independent-read races without artificially
  // blocking every asset that shares the delayed signature's batch.
  if (Object.keys(readDelays).length || Object.keys(readHolds).length) {
    pageUrl.searchParams.set("qaMediaReads", "single");
  }
  await page.goto(pageUrl.href, { waitUntil: "domcontentloaded" });
  await page.locator(".journey-story").waitFor({ state: "visible", timeout: 15_000 });
  return { page, consoleErrors, pageErrors, mediaDelays,
    renewal: renewPausedVideo ? {
      reads: renewalReads, bytes: renewalBytes, initialRead, preSeekRanges, expiredRanges,
      expiredRangeDenied: expiredRangeDenied.promise,
      armExpiredSeek: () => { expiredSeekArmedAt = Date.now(); },
      releaseExpiredRanges: (seekStartedAt = Number.POSITIVE_INFINITY) => releaseExpiredRanges.resolve(seekStartedAt),
      readStarted: renewalReadStarted.promise, byteStarted: renewalByteStarted.promise,
      retryReadStarted: retryReadStarted.promise, retryByteStarted: retryByteStarted.promise,
      releaseRead: () => releaseRenewalRead.resolve(),
      releaseBytes: () => releaseRenewalBytes.resolve(),
      releaseRetryRead: () => releaseRetryRead.resolve(),
      releaseRetryBytes: () => releaseRetryBytes.resolve(),
    } : null };
}

/* eslint-disable no-undef -- this function body is serialized into the page. */
function installStageSampler() {
  // One rAF sampler for the whole run. Each frame it hit-tests a small grid
  // inside the stage and records which asset actually draws the foreground
  // there, so a reversal, a stale layer or an uncovered stage is attributable
  // to a frame and an instance rather than to a screenshot.
  const state = { running: false, frames: [], roots: [], gestures: [], unmeasurable: 0 };
  window.__qaStage = state;
  // A bounded trace of the input the product actually received. A drag that
  // never commits is attributable to a missing axis lock, a missing neighbour
  // or a lost capture only with this, and none of it changes behaviour.
  const note = (entry) => {
    state.gestures.push({ at: Math.round(performance.now()), ...entry });
    if (state.gestures.length > 240) state.gestures.shift();
  };
  for (const type of [
    "pointerdown", "pointerup", "pointercancel", "lostpointercapture", "click",
    "dragstart", "drag", "selectstart",
  ]) {
    document.addEventListener(type, (event) => {
      const target = event.target;
      note({
        type,
        pointerId: event.pointerId ?? null,
        // Which modality the page actually received. A phone-shaped viewport
        // proves nothing about this on its own, and the product branches on it.
        pointerType: event.pointerType ?? null,
        x: Math.round(event.clientX ?? 0),
        y: Math.round(event.clientY ?? 0),
        tag: target instanceof Element ? target.tagName : null,
        cls: target instanceof Element ? String(target.className).slice(0, 60) : null,
        ...(type === "pointercancel" ? {
          selection: String(getSelection?.() ?? "").slice(0, 40),
          focused: document.hasFocus(),
          targetConnected: target instanceof Element ? target.isConnected : null,
        } : {}),
      });
    }, true);
  }
  document.addEventListener("pointermove", (event) => {
    const last = state.gestures.at(-1);
    if (last?.type === "pointermove") {
      last.x = Math.round(event.clientX);
      last.samples += 1;
      last.at = Math.round(performance.now());
      return;
    }
    note({
      type: "pointermove", pointerType: event.pointerType ?? null,
      x: Math.round(event.clientX), y: Math.round(event.clientY), samples: 1,
    });
  }, true);
  new MutationObserver((records) => {
    // A reveal-then-hide is a DOM/style change, so mutations sample too. An
    // animation-frame chain alone can go quiet in a window that contains no
    // pointer input, and a window with no observation is not evidence.
    sample();
    for (const mutation of records) {
      for (const [list, change] of [[mutation.addedNodes, "added"], [mutation.removedNodes, "removed"]]) {
        for (const node of list) {
          if (!(node instanceof Element)) continue;
          if (node.matches("[data-story-hit-surface]") || node.querySelector?.("[data-story-hit-surface]")) {
            note({ type: `hit-surface-${change}` });
          }
        }
      }
      if (mutation.type === "attributes") {
        note({ type: "stage-attribute", name: mutation.attributeName,
          value: mutation.target.getAttribute(mutation.attributeName) });
      }
    }
  // `document` is the observation root on purpose: this script runs before the
  // document element exists, and observing a null target throws away the whole
  // instrumentation.
  }).observe(document, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ["data-current-media-kind", "data-media-presentation", "data-media-page-ready", "data-media-requested"],
  });
  const identify = (node) => {
    if (!(node instanceof Element)) return null;
    const page = node.closest("[data-media-page]");
    if (node instanceof HTMLVideoElement) {
      return { kind: "video", asset: node.getAttribute("data-shared-media-id"), live: true };
    }
    if (!(node instanceof HTMLImageElement || node instanceof HTMLCanvasElement)) return null;
    if (node.hidden) return null;
    return {
      kind: node instanceof HTMLImageElement ? "image" : "canvas",
      asset: page?.getAttribute("data-media-page-id") ?? null,
      role: page?.getAttribute("data-media-page") ?? null,
      live: false,
    };
  };
  // A shared-element morph paints the handed-off picture from a clone that
  // `sharedElement.ts` appends to `document.body` with `pointer-events: none`
  // and strips of `data-shared-media-id`, while the destination image is held
  // at `visibility: hidden` for the whole morph. Neither node is reachable
  // through `elementsFromPoint`, so a point the morph is covering reads bare.
  // The clone publishes `data-shared-element-clone`, whose value is the morph
  // name `story-fullscreen-<assetId>`; a connected, sized clone whose box
  // contains the point is positive evidence that the picture WAS drawn there,
  // which is what separates a handoff from a blank stage. The asset is read
  // back out of that name on purpose: a morph carrying a picture this window
  // does not own is graded as a stale foreground like any other drawable,
  // rather than excusing the point because something was painted over it.
  const morphAt = (x, y) => {
    for (const clone of document.querySelectorAll("[data-shared-element-clone]")) {
      const box = clone.getBoundingClientRect();
      if (!(box.width > 0 && box.height > 0)) continue;
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
      const style = getComputedStyle(clone);
      if (style.visibility === "hidden" || Number(style.opacity) <= 0.05) continue;
      const name = clone.dataset.sharedElementClone;
      return {
        kind: "morph", morph: name, live: false,
        asset: /^story-fullscreen-(.+)$/.exec(name)?.[1] ?? null,
      };
    }
    return null;
  };
  // Hit testing is document-wide, so a window that spans a surface change
  // reads one stage through whatever is painted over it. A point on the
  // inline stage that the immersive surface has taken over is owned by that
  // surface -- it is attributable, not a bare stage -- while a point owned by
  // nothing at all still is. `peers` carries the other surfaces this window is
  // already observing; nothing outside that set can excuse a bare point.
  const drawableAt = (x, y, own, peers) => {
    for (const node of document.elementsFromPoint(x, y)) {
      const peer = peers.find((entry) => entry.node !== own && entry.node.contains(node));
      if (peer) return { occludedBy: peer.selector };
      const found = identify(node);
      if (!found) continue;
      const style = getComputedStyle(node);
      if (style.visibility === "hidden" || Number(style.opacity) <= 0.05) continue;
      return found;
    }
    return morphAt(x, y);
  };
  // An uncovered point is only useful if it says what WAS there. Clip paths
  // remove a region from hit testing, so the element stack plus each page's
  // clip and the presented picture's own geometry distinguish "the stage was
  // bare" from "the current picture is clipped away from this point" from
  // "the sampler aimed outside the real picture".
  const probeAt = (x, y) => {
    const stack = document.elementsFromPoint(x, y).slice(0, 6).map((node) => {
      const style = getComputedStyle(node);
      return {
        tag: node.tagName,
        cls: String(node.className ?? "").slice(0, 48),
        page: node.closest?.("[data-media-page]")?.getAttribute("data-media-page-id") ?? null,
        clip: style.clipPath === "none" ? null : style.clipPath.slice(0, 72),
        opacity: style.opacity,
        visibility: style.visibility,
      };
    });
    const round = (rect) => rect ? {
      x: Math.round(rect.left), y: Math.round(rect.top),
      w: Math.round(rect.width), h: Math.round(rect.height),
    } : null;
    const pages = [...document.querySelectorAll("[data-media-page]")].map((page) => {
      const media = page.querySelector("img:not([hidden]), canvas:not([hidden])");
      return {
        id: page.getAttribute("data-media-page-id"),
        role: page.getAttribute("data-media-page"),
        ready: page.getAttribute("data-media-page-ready"),
        clip: getComputedStyle(page).clipPath.slice(0, 72),
        transform: getComputedStyle(page).transform.slice(0, 72),
        box: round(page.getBoundingClientRect()),
        media: media ? {
          tag: media.tagName,
          box: round(media.getBoundingClientRect()),
          natural: media instanceof HTMLImageElement
            ? [media.naturalWidth, media.naturalHeight] : [media.width, media.height],
          objectFit: getComputedStyle(media).objectFit,
          clip: getComputedStyle(media).clipPath.slice(0, 72),
        } : null,
      };
    });
    return { point: { x: Math.round(x), y: Math.round(y) }, stack, pages };
  };
  // The page whose aperture the coverage claim is graded against. A page's
  // clip inset is NOT an identity signal: `applyMediaDragTransform` never
  // writes clipPath, so every inset read during a drag or a settle is the
  // PREVIOUS settle's spring output, in which the base is deliberately clipped
  // into the neighbour's aperture while `data-media-page="current"` never
  // moved. Read the presented page from the identity the product publishes,
  // and use the clip only to narrow the probe rectangle to the pixels that
  // page is actually allowed to paint.
  const presentedPage = (pages) => {
    // Only the declared current page. An incoming page is by definition not
    // the presented one, so a stack whose current page is unmeasurable has no
    // aperture to grade and fails as stale rather than being graded against a
    // neighbour that is not yet showing the picture.
    const current = pages.querySelector('[data-media-page="current"]');
    return current && current.getBoundingClientRect().width > 0 ? current : null;
  };
  // `inset()` is a box shorthand and the computed value drops repeated sides,
  // so `inset(0% 0%)` reads back as `inset(0%)`. Expand it with the CSS
  // top/right/bottom/left omission rules before resolving the visible band.
  const clipBand = (page, box) => {
    const clip = getComputedStyle(page).clipPath;
    if (!clip.startsWith("inset(")) return box;
    // A computed inset can carry exponent notation (`7.06392e-05%`), and a
    // digits-only pattern reads its exponent back as a separate negative side.
    const sides = (clip.match(/-?\d*\.?\d+(?:e[-+]?\d+)?%/gi) ?? []).map((side) => Number(side.slice(0, -1)));
    if (!sides.length) return box;
    const [top, right = top, bottom = top, left = right] = sides;
    return new DOMRect(box.left + box.width * left / 100, box.top + box.height * top / 100,
      box.width * (1 - (left + right) / 100), box.height * (1 - (top + bottom) / 100));
  };
  const intersect = (a, b) => {
    const left = Math.max(a.left, b.left);
    const top = Math.max(a.top, b.top);
    return new DOMRect(left, top,
      Math.max(0, Math.min(a.right, b.right) - left), Math.max(0, Math.min(a.bottom, b.bottom) - top));
  };
  // The rectangle the presented media actually occupies under `contain`. The
  // coverage claim is made inside this aperture only; the surrounding letterbox
  // is correct emptiness, not an uncovered stage.
  const aperture = (pages, owner) => {
    if (!owner) return new DOMRect(0, 0, 0, 0);
    const node = owner.querySelector("img:not([hidden]), canvas:not([hidden])")
      ?? pages.querySelector('.story-media-pages__video video:not([hidden])');
    const box = (node ?? owner).getBoundingClientRect();
    const natural = node instanceof HTMLImageElement ? [node.naturalWidth, node.naturalHeight]
      : node instanceof HTMLVideoElement ? [node.videoWidth, node.videoHeight]
        : node instanceof HTMLCanvasElement ? [node.width, node.height] : [0, 0];
    const scale = natural[0] && natural[1] && box.width && box.height
      ? Math.min(box.width / natural[0], box.height / natural[1]) : 0;
    const fitted = scale > 0
      ? new DOMRect(box.left + (box.width - natural[0] * scale) / 2,
        box.top + (box.height - natural[1] * scale) / 2, natural[0] * scale, natural[1] * scale)
      : box;
    // The presented page may legitimately be clipped into a neighbour's
    // aperture mid-settle. Those pixels are not part of the picture it is
    // being asked to draw, so the claim is made inside the band its own clip
    // still allows -- never widened, only narrowed to what it may paint.
    return intersect(fitted, clipBand(owner, owner.getBoundingClientRect()));
  };
  // Which morph snapshots are on screen this frame. Both kinds are invisible
  // to a DOM hit test: a View Transitions snapshot is a browser-composited
  // pseudo-element, and this product's own `runSharedElementMorph` clone is a
  // `pointer-events: none` node on `document.body`. Recording them is what
  // makes an uncovered stage during entry or exit attributable: either a morph
  // owns the picture on that frame, or nothing does and the stage was bare.
  const morphSnapshots = () => {
    const clones = [...document.querySelectorAll("[data-shared-element-clone]")]
      .filter((clone) => {
        const box = clone.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      })
      .map((clone) => clone.dataset.sharedElementClone);
    try {
      return [...document.getAnimations()
        .filter((animation) => String(animation.effect?.pseudoElement ?? "").startsWith("::view-transition"))
        .map((animation) => animation.effect.pseudoElement), ...clones].slice(0, 6);
    } catch { return clones.slice(0, 6); }
  };
  // Video and its captured representative frame are separate paint sources.
  // A DOM hit test misses opacity on an ancestor (and the pointer-transparent
  // morph clone), so record their effective visibility across BOTH stages.
  const visualState = (node) => {
    if (!(node instanceof HTMLElement)) return { painted: false, reason: "absent" };
    const box = node.getBoundingClientRect();
    const intersect = (left, right) => ({
      left: Math.max(left.left, right.left), top: Math.max(left.top, right.top),
      right: Math.min(left.right, right.right), bottom: Math.min(left.bottom, right.bottom),
    });
    const intrinsic = node instanceof HTMLVideoElement ? [node.videoWidth, node.videoHeight]
      : node instanceof HTMLCanvasElement ? [node.width, node.height] : [0, 0];
    const fit = getComputedStyle(node).objectFit;
    const scale = intrinsic[0] && intrinsic[1] && (fit === "contain" || fit === "scale-down")
      ? Math.min(box.width / intrinsic[0], box.height / intrinsic[1], fit === "scale-down" ? 1 : Infinity) : 0;
    const picture = scale > 0 ? {
      left: box.left + (box.width - intrinsic[0] * scale) / 2,
      top: box.top + (box.height - intrinsic[1] * scale) / 2,
      right: box.right - (box.width - intrinsic[0] * scale) / 2,
      bottom: box.bottom - (box.height - intrinsic[1] * scale) / 2,
    } : box;
    let visible = intersect(picture, { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    let opacity = 1;
    let reason = box.width > 0 && box.height > 0 ? null : "zero-box";
    for (let ancestor = node; ancestor && ancestor instanceof HTMLElement; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      opacity *= Number(style.opacity);
      if (ancestor.hidden || style.display === "none" || style.visibility !== "visible") {
        reason = `hidden:${ancestor.className || ancestor.tagName}`;
        break;
      }
      const bounds = ancestor.getBoundingClientRect();
      if (ancestor !== node && /^(hidden|clip|scroll|auto)$/.test(style.overflowX)) {
        visible = intersect(visible, bounds);
      }
      if (ancestor !== node && /^(hidden|clip|scroll|auto)$/.test(style.overflowY)) {
        visible = intersect(visible, bounds);
      }
      if (style.clipPath !== "none") {
        const inset = /^inset\(([^)]*)\)/.exec(style.clipPath);
        const sides = inset?.[1].split(" round ")[0].match(/-?\d*\.?\d+(?:e[-+]?\d+)?(?:%|px)/gi) ?? [];
        if (!inset || !sides.length) { reason = "unmeasurable-clip"; break; }
        const [top, right = top, bottom = top, left = right] = sides;
        const amount = (value, size) => value.endsWith("%")
          ? Number.parseFloat(value) * size / 100 : Number.parseFloat(value);
        visible = intersect(visible, {
          left: bounds.left + amount(left, bounds.width),
          top: bounds.top + amount(top, bounds.height),
          right: bounds.right - amount(right, bounds.width),
          bottom: bounds.bottom - amount(bottom, bounds.height),
        });
      }
    }
    if (!reason && opacity <= 0.01) reason = "zero-opacity";
    if (!reason && (visible.right - visible.left <= 1 || visible.bottom - visible.top <= 1)) {
      reason = "offscreen-or-fully-clipped";
    }
    return { painted: !reason, reason, opacity: Number(opacity.toFixed(3)),
      box: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) },
      visibleBox: { x: Math.round(visible.left), y: Math.round(visible.top),
        w: Math.round(Math.max(0, visible.right - visible.left)),
        h: Math.round(Math.max(0, visible.bottom - visible.top)) } };
  };
  const videoVisuals = (root, current) => {
    const video = root?.querySelector(".story-media-pages__video video");
    const frame = current?.querySelector("canvas:not([hidden])");
    return {
      video: { ...visualState(video), asset: video?.getAttribute("data-shared-media-id") ?? null,
        ready: video instanceof HTMLVideoElement && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
          && video.videoWidth > 0 && video.videoHeight > 0,
        paused: video instanceof HTMLVideoElement ? video.paused : null },
      frame: { ...visualState(frame), asset: current?.getAttribute("data-media-page-id") ?? null,
        ready: frame instanceof HTMLCanvasElement && frame.width > 0 && frame.height > 0 },
    };
  };
  // Capture before the entry/Close handler snapshots and pauses the source.
  // Mobile controls can activate on pointerup when a native scrub suppresses
  // the compatibility click; Back is captured before the surface listener.
  // The pixels stay in page memory; clone samples record only comparisons.
  const pixels64 = (source) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64; canvas.height = 64;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(source, 0, 0, 64, 64);
    return context.getImageData(0, 0, 64, 64).data;
  };
  // Compare light across areas rather than single star texels. Rotated and
  // shifted references are same-signal negative controls for a wrong picture.
  // The floor drops near-black noise; a zero floor compares all light.
  window.__qaSpatialFrameEvidence = (reference, visible, floor = 12) => {
    const source = Array(64).fill(0), screen = Array(64).fill(0);
    for (let y = 4; y < 60; y += 1) for (let x = 4; x < 60; x += 1) {
      const at = (y * 64 + x) * 4;
      const cell = Math.floor((y - 4) / 7) * 8 + Math.floor((x - 4) / 7);
      const light = (pixels) => Math.max(0,
        (pixels[at] + pixels[at + 1] + pixels[at + 2]) / 3 - floor);
      source[cell] += light(reference);
      screen[cell] += light(visible);
    }
    const correlation = (left, right) => {
      const meanLeft = left.reduce((sum, value) => sum + value, 0) / left.length;
      const meanRight = right.reduce((sum, value) => sum + value, 0) / right.length;
      let dot = 0, leftNorm = 0, rightNorm = 0;
      for (let index = 0; index < left.length; index += 1) {
        const a = left[index] - meanLeft, b = right[index] - meanRight;
        dot += a * b; leftNorm += a * a; rightNorm += b * b;
      }
      return leftNorm > 0 && rightNorm > 0 ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
    };
    const rotated = source.map((_, index) => source[(7 - index % 8) * 8 + Math.floor(index / 8)]);
    const shifted = source.map((_, index) => source[Math.floor(index / 8) * 8 + (index % 8 + 3) % 8]);
    const aligned = correlation(source, screen);
    const wrongRotation = correlation(rotated, screen);
    const wrongShift = correlation(shifted, screen);
    // A frame that already looks like itself turned 90 degrees (a near
    // rotation-symmetric star field) cannot tell a rotated paint from a
    // correct one, so only the shift control separates right from wrong.
    const selfRotation = correlation(source, rotated);
    const rotationInformative = selfRotation <= 0.75;
    const sourceEnergy = source.reduce((sum, value) => sum + value, 0);
    const visibleEnergy = screen.reduce((sum, value) => sum + value, 0);
    return { aligned: Number(aligned.toFixed(3)), wrongRotation: Number(wrongRotation.toFixed(3)),
      wrongShift: Number(wrongShift.toFixed(3)),
      selfRotation: Number(selfRotation.toFixed(3)), rotationInformative,
      margin: Number((aligned - (rotationInformative ? Math.max(wrongRotation, wrongShift) : wrongShift)).toFixed(3)),
      sourceEnergy: Math.round(sourceEnergy), visibleEnergy: Math.round(visibleEnergy),
      energyRatio: sourceEnergy ? Number((visibleEnergy / sourceEnergy).toFixed(3)) : 0,
      sourceCells: source.filter((value) => value > 48).length,
      visibleCells: screen.filter((value) => value > 48).length };
  };
  const signalOf = (pixels) => {
    if (!pixels) return 0;
    let nonBlack = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (Math.max(pixels[index], pixels[index + 1], pixels[index + 2]) > 24) nonBlack += 1;
    }
    return nonBlack;
  };
  const snapshotPixels64 = (video) => {
    const snapshot = document.createElement("canvas");
    snapshot.width = video.videoWidth;
    snapshot.height = video.videoHeight;
    const context = snapshot.getContext("2d");
    if (!context) return null;
    context.drawImage(video, 0, 0);
    return pixels64(snapshot);
  };
  const captureSource = (selector, trigger) => {
    if (!state.running) return;
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    if (!(video instanceof HTMLVideoElement) || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      // A rapid Back can reverse an unready destination while the entry clone
      // still owns the picture. Its already captured inline frame is the only
      // decoded source; do not replace it with the empty destination.
      if (trigger === "browser-back" && state.handoffSource?.pixels) return;
      state.handoffSource = { trigger, wallAt: Date.now(), error: "source has no decoded frame" };
      return;
    }
    try {
      const pixels = pixels64(video);
      const source = { trigger, wallAt: Date.now(), asset: video.getAttribute("data-shared-media-id"),
        time: video.currentTime, paused: video.paused, pixels, nonBlack: signalOf(pixels) };
      source.snapshotPixels = snapshotPixels64(video);
      source.snapshotNonBlack = signalOf(source.snapshotPixels);
      state.handoffSource = source;
      // The capture listener runs before React takes the snapshot and pauses a
      // playing video. A decoded frame can advance during that gesture. Read
      // the now-paused source after the handler, while its frame still exists.
      const capturePausedSource = () => {
        if (state.handoffSource !== source || source.paused || source.settled || !video.paused
          || video.getAttribute("data-shared-media-id") !== source.asset
          || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        try {
          const settledPixels = pixels64(video);
          if (!settledPixels) return;
          source.settled = { time: video.currentTime, pixels: settledPixels,
            nonBlack: signalOf(settledPixels) };
          source.settled.snapshotPixels = snapshotPixels64(video);
          source.settled.snapshotNonBlack = signalOf(source.settled.snapshotPixels);
        } catch { /* The gesture frame remains the only admissible reference. */ }
      };
      state.capturePausedSource = (pausedVideo) => {
        if (pausedVideo === video) capturePausedSource();
      };
      queueMicrotask(() => {
        capturePausedSource();
        if (!source.settled) requestAnimationFrame(capturePausedSource);
      });
    } catch (error) {
      state.handoffSource = { trigger, wallAt: Date.now(), error: String(error) };
    }
  };
  // The production handoff pauses its source and takes the snapshot in one
  // synchronous call. A microtask/rAF can run only after that source has been
  // detached and its decoder released. Observe the real native pause before
  // it returns to the caller, using the source video (never the clone) as the
  // reference. This wrapper delegates exactly one native call; it issues no
  // pause/play/seek of its own and changes none of the pixel thresholds.
  const nativePause = HTMLMediaElement.prototype.pause;
  HTMLMediaElement.prototype.pause = function (...args) {
    const result = nativePause.apply(this, args);
    if (state.running) state.capturePausedSource?.(this);
    return result;
  };
  const handoffControl = (target) => {
    if (!(target instanceof Element)) return null;
    if (target.closest(".journey-story__fullscreen-entry, .journey-story__mobile-media-fullscreen")) {
      return { kind: "entry", source: ".journey-story__media" };
    }
    if (target.closest(".journey-story-fullscreen__close")) {
      return { kind: "close", source: ".journey-story-fullscreen" };
    }
    return null;
  };
  let lastTouchHandoff = null;
  document.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch") lastTouchHandoff = null;
  }, true);
  document.addEventListener("pointerup", (event) => {
    if (event.pointerType !== "touch") return;
    const control = handoffControl(event.target);
    if (!control) return;
    captureSource(control.source, `${control.kind}-touch`);
    lastTouchHandoff = { kind: control.kind, at: performance.now() };
  }, true);
  document.addEventListener("click", (event) => {
    const control = handoffControl(event.target);
    if (!control) return;
    if (event.detail > 0 && lastTouchHandoff?.kind === control.kind
      && performance.now() - lastTouchHandoff.at < 1_000) {
      lastTouchHandoff = null;
      return;
    }
    captureSource(control.source, `${control.kind}-click`);
  }, true);
  window.addEventListener("popstate", () => captureSource(".journey-story-fullscreen", "browser-back"), true);
  const cloneFrameIdentity = (clone, asset) => {
    if (!(clone instanceof HTMLCanvasElement)) return { failed: true, reason: "video clone is not a canvas" };
    let pixels;
    try { pixels = pixels64(clone); } catch (error) {
      return { failed: true, reason: `clone canvas unreadable: ${String(error)}` };
    }
    const source = state.handoffSource;
    const nonBlack = signalOf(pixels);
    if (!pixels || !source?.pixels || source.asset !== asset) {
      return { failed: true, reason: "source frame missing or different asset",
        source: source ? { trigger: source.trigger, asset: source.asset, error: source.error } : null,
        nonBlack };
    }
    const compare = (candidate, label) => {
      let total = 0, retained = 0, signalDelta = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        total += Math.abs(pixels[index] - candidate.pixels[index]);
        total += Math.abs(pixels[index + 1] - candidate.pixels[index + 1]);
        total += Math.abs(pixels[index + 2] - candidate.pixels[index + 2]);
        if (Math.max(candidate.pixels[index], candidate.pixels[index + 1], candidate.pixels[index + 2]) <= 24) continue;
        const x = (index / 4) % 64, y = Math.floor(index / (64 * 4));
        let closest = 255;
        for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= 64 || ny >= 64) continue;
          const at = (ny * 64 + nx) * 4;
          if (Math.max(pixels[at], pixels[at + 1], pixels[at + 2]) <= 24) continue;
          const delta = (Math.abs(pixels[at] - candidate.pixels[index])
            + Math.abs(pixels[at + 1] - candidate.pixels[index + 1])
            + Math.abs(pixels[at + 2] - candidate.pixels[index + 2])) / 3;
          closest = Math.min(closest, delta);
        }
        if (closest <= 45) retained += 1;
        signalDelta += closest;
      }
      const meanDelta = total / (64 * 64 * 3);
      const retainedRatio = candidate.nonBlack ? retained / candidate.nonBlack : 0;
      const signalMeanDelta = candidate.nonBlack ? signalDelta / candidate.nonBlack : 255;
      return { frame: label, frameTime: candidate.time, sourceNonBlack: candidate.nonBlack,
        meanDelta: Number(meanDelta.toFixed(2)), retainedRatio: Number(retainedRatio.toFixed(2)),
        signalMeanDelta: Number(signalMeanDelta.toFixed(1)),
        failed: candidate.nonBlack < 16 || nonBlack < candidate.nonBlack * 0.6
          || retainedRatio < 0.7 || signalMeanDelta > 35 || meanDelta > 8 };
    };
    const candidates = [compare(source, "click")];
    if (source.snapshotPixels) candidates.push(compare({
      ...source, pixels: source.snapshotPixels, nonBlack: source.snapshotNonBlack,
    }, "click-snapshot"));
    if (!source.paused && source.settled) candidates.push(compare(source.settled, "snapshot"));
    if (!source.paused && source.settled?.snapshotPixels) candidates.push(compare({
      ...source.settled, pixels: source.settled.snapshotPixels,
      nonBlack: source.settled.snapshotNonBlack,
    }, "settled-snapshot"));
    const matching = candidates.find((entry) => !entry.failed)
      ?? candidates.sort((left, right) => left.signalMeanDelta - right.signalMeanDelta)[0];
    return { trigger: source.trigger, sourceTime: source.time, pausedAtClick: source.paused,
      nonBlack, candidates, ...matching };
  };
  function sampleRoot(selector, morphs, peers) {
    const root = document.querySelector(selector);
    const pages = root?.querySelector("[data-story-media-pages]");
    const measurable = pages ? pages.getBoundingClientRect() : null;
    if (!pages || !(measurable.width > 0) || !(measurable.height > 0)) return null;
    const front = presentedPage(pages);
    const bounds = aperture(pages, front);
    const points = [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7]];
    const at = ([fx, fy]) => [bounds.left + bounds.width * fx, bounds.top + bounds.height * fy];
    const drawables = bounds.width > 0 && bounds.height > 0
      ? points.map((point) => drawableAt(...at(point), root, peers))
      : [];
    const bare = drawables.indexOf(null);
    const current = pages.querySelector('[data-media-page="current"]');
    const incoming = pages.querySelector('[data-media-incoming="true"]');
    const videos = [...pages.querySelectorAll("video")];
    return {
      root: selector,
      at: Math.round(performance.now()),
      presentation: pages.getAttribute("data-media-presentation"),
      kind: pages.getAttribute("data-current-media-kind"),
      requestedId: root.getAttribute("data-media-requested"),
      currentId: current?.getAttribute("data-media-page-id") ?? null,
      incomingId: incoming?.getAttribute("data-media-page-id") ?? null,
      // Only the timer-driven probe needs the physical writer trace. Keep the
      // existing gesture suites' frame payloads small.
      slots: state.autoplayDetails ? [...pages.querySelectorAll("[data-media-page]")].map((slot) => {
        const picture = slot.querySelector("img");
        const style = getComputedStyle(slot);
        return {
          id: slot.getAttribute("data-media-page-id"),
          role: slot.getAttribute("data-media-page"),
          read: slot.getAttribute("data-media-read-state"),
          generation: slot.getAttribute("data-media-read-generation"),
          ready: slot.getAttribute("data-media-page-ready"),
          painted: picture instanceof HTMLImageElement && !picture.hidden && picture.currentSrc
            ? new URL(picture.currentSrc).searchParams.get("qaAsset") : null,
          opacity: style.opacity, zIndex: style.zIndex,
          transform: style.transform, clip: style.clipPath,
        };
      }) : undefined,
      centre: drawables[0]?.occludedBy ? null : drawables[0] ?? null,
      drawables,
      aperture: { width: Math.round(bounds.width), height: Math.round(bounds.height) },
      // The page this aperture was read from, and whether the stack offered a
      // usable one at all. A measurable stack that declares no presented page,
      // or whose presented page is clipped entirely out of its own picture,
      // cannot say where the picture is -- that frame fails as a stale
      // aperture rather than being graded against a rectangle nothing authored.
      front: front ? {
        id: front.getAttribute("data-media-page-id"),
        role: front.getAttribute("data-media-page"),
      } : null,
      staleAperture: !front || !(bounds.width > 0 && bounds.height > 0),
      occluded: drawables.filter((entry) => entry?.occludedBy).length,
      uncovered: drawables.filter((entry) => entry === null).length,
      bareProbe: bare >= 0 ? probeAt(...at(points[bare])) : undefined,
      // The presented page's own clip, every frame. A stale inset left over
      // from an earlier front is invisible in an end-state screenshot but
      // removes part of the picture from hit testing and from view, so the
      // frame that first wrote it is what separates "never reset" from
      // "reset and then overwritten".
      currentClip: current ? getComputedStyle(current).clipPath.slice(0, 40) : null,
      // #489 C/V6: whether the presented page is drawing its OWN picture this
      // frame. A destination that paints while a shared-element clone is still
      // flying is the recorded reveal-then-hide-then-smaller-reopen, and it is
      // invisible to the coverage grade because a painted destination reads as
      // perfectly covered.
      frontDrawn: (() => {
        const media = front?.querySelector("img:not([hidden]), canvas:not([hidden])");
        if (!media || !front) return false;
        const mediaStyle = getComputedStyle(media);
        const pageStyle = getComputedStyle(front);
        return mediaStyle.visibility !== "hidden" && Number(mediaStyle.opacity) > 0.05
          && pageStyle.visibility !== "hidden" && Number(pageStyle.opacity) > 0.05;
      })(),
      // Both waiting indicators acceptance item 3 names, kept apart because
      // they are different statements. `waiting` is the MEDIA STACK's own
      // "正在准备画面…" overlay, rendered by StoryMediaPages when it owns a
      // page it cannot present. `stageStatus` is JourneyStory's stage-level cue
      // for an asset whose read is still cold; over a stage NO page owns yet
      // that cue is correct product behaviour, which is why it is graded
      // against `currentReady` below rather than on its own.
      waiting: Boolean(pages.querySelector(":scope > .starlight-media-state.is-waiting")),
      stageStatus: Boolean(root.querySelector(".journey-story__media-state.is-waiting")),
      currentReady: current?.getAttribute("data-media-page-ready") === "true",
      videoCount: videos.length,
      videoOwner: videos.map((video) => video.getAttribute("data-shared-media-id")),
      videoVisuals: videoVisuals(root, current),
      morphs,
    };
  }
  function sample() {
    if (!state.running) return;
    const morphs = morphSnapshots();
    // Every root is read on the same frame, so a window that spans a surface
    // change grades the union rather than one stage that has already gone.
    const peers = state.roots
      .map((selector) => ({ selector, node: document.querySelector(selector) }))
      .filter((entry) => entry.node);
    const observed = state.roots.map((selector) => sampleRoot(selector, morphs, peers)).filter(Boolean);
    if (!observed.length) { state.unmeasurable += 1; return; }
    const clones = [...document.querySelectorAll("[data-shared-element-clone]")].map((node) => {
      const name = node.getAttribute("data-shared-element-clone") ?? "";
      const visual = visualState(node);
      const asset = name.startsWith("story-fullscreen-") ? name.slice("story-fullscreen-".length) : null;
      return { name, asset, ...visual,
        frame: visual.painted && asset ? cloneFrameIdentity(node, asset) : null };
    });
    const activeClones = clones.filter((entry) => entry.painted);
    const videoClone = activeClones.find((entry) => entry.asset) ?? { painted: false, asset: null };
    const surfaces = observed.map((entry) => ({
      root: entry.root, currentId: entry.currentId, uncovered: entry.uncovered,
      videoCount: entry.videoCount, videoVisuals: entry.videoVisuals,
    }));
    if (observed.length === 1) {
      state.frames.push({ ...observed[0], surfaces, clones, activeClones: activeClones.length, videoClone });
      return;
    }
    // One logical frame per tick: the surface presenting the picture owns it,
    // and a stage that is present but drawing nothing is the weaker claim.
    // A surface that only reports coverage because a peer is painted over it
    // is not the one drawing the picture, so a surface that actually draws is
    // preferred over a merely occluded one.
    const owner = observed.find((entry) => entry.uncovered === 0 && entry.centre && entry.currentId)
      ?? observed.find((entry) => entry.uncovered === 0 && entry.currentId)
      ?? observed.find((entry) => entry.currentId) ?? observed[0];
    state.frames.push({ ...owner, surfaces, clones, activeClones: activeClones.length, videoClone });
  }
  // Each window owns its own chain, retired by generation. A chain started at
  // document-start is not reliably carried into the committed document, and a
  // chain that only restarts on demand can be lost when a window closes.
  window.__qaStageStart = (rootSelector, options = {}) => {
    state.roots = Array.isArray(rootSelector) ? rootSelector : [rootSelector];
    state.autoplayDetails = Boolean(options.autoplayDetails);
    state.frames = [];
    state.gestures = [];
    state.unmeasurable = 0;
    state.handoffSource = null;
    state.capturePausedSource = null;
    state.running = true;
    state.generation = (state.generation ?? 0) + 1;
    const generation = state.generation;
    state.ticks = 0;
    const loop = () => {
      if (state.generation !== generation) return;
      state.ticks += 1;
      requestAnimationFrame(loop);
      sample();
    };
    requestAnimationFrame(loop);
  };
  window.__qaStageStop = () => {
    state.running = false;
    state.capturePausedSource = null;
    const source = state.handoffSource;
    return { frames: state.frames, gestures: state.gestures, unmeasurable: state.unmeasurable,
      ticks: state.ticks, source: source ? { trigger: source.trigger, wallAt: source.wallAt, asset: source.asset,
        time: source.time, nonBlack: source.nonBlack, error: source.error,
        pausedFrame: source.settled ? { time: source.settled.time, nonBlack: source.settled.nonBlack } : null } : null };
  };
}
/* eslint-enable no-undef */

async function startSampler(page, rootSelector, options = {}) {
  await page.evaluate(({ selector, options }) => window.__qaStageStart(selector, options),
    { selector: rootSelector, options });
}

async function stopSampler(page) {
  return await page.evaluate(() => window.__qaStageStop());
}

async function stopSamplerFrames(page) {
  const { frames, unmeasurable, ticks, source } = await stopSampler(page);
  frames.unmeasurable = unmeasurable;
  frames.ticks = ticks;
  frames.source = source;
  return frames;
}

/** Grade one recorded window against the B/C continuity acceptance. */
function gradeContinuity(frames, { allowedAssets, requireCoverage = true }) {
  const owned = new Set(allowedAssets);
  const staleFrames = frames.filter((frame) => frame.centre?.asset && !owned.has(frame.centre.asset));
  if (!frames.length) {
    return {
      sampledFrames: 0, failed: true,
      unmeasurableFrames: frames.unmeasurable ?? null,
      samplerTicks: frames.ticks ?? null,
      reason: "the sampler recorded no measurable frame for this window",
    };
  }
  // A frame whose aperture is uncovered while a view-transition group is
  // animating is owned by the morph snapshot, which no DOM hit test can see.
  // Those frames are counted and reported separately instead of being graded
  // as a bare stage or silently dropped from the claim.
  const morphCovered = frames.filter((frame) =>
    frame.currentId && frame.uncovered > 0 && frame.morphs?.length > 0);
  const blankFrames = requireCoverage
    ? frames.filter((frame) => frame.currentId && frame.uncovered > 0 && !(frame.morphs?.length > 0))
    : [];
  // A measurable stack that declares no presented page, or whose presented
  // page is clipped entirely out of its own picture, is showing an aperture
  // that belongs to nothing. That is the failure the front rule keeps
  // detectable.
  const staleApertureFrames = frames.filter((frame) => frame.staleAperture && frame.currentId);
  const waitingFrames = frames.filter((frame) => frame.waiting && frame.currentId);
  // #489 acceptance 3: the stage-level cue is forbidden "while a page is the
  // current owner", i.e. exactly when the stack has a presented page it can
  // already draw. The same cue over a stage that owns nothing yet is the cold
  // open and stays legal, so the grade is the cue AND a ready presented page.
  const stageWaitingFrames = frames.filter((frame) =>
    frame.stageStatus && frame.currentId && frame.currentReady);
  const multiVideoFrames = frames.filter((frame) => frame.videoCount > 1);
  // A foreground that goes new -> old -> new inside ONE transition is the
  // V1/V7 reversal. A deliberate A -> B -> A navigation legitimately brings A
  // back, so the chain is partitioned by the committed owner and each segment
  // is graded on its own.
  const owners = [];
  const reversals = [];
  let segment = [];
  let committed = null;
  for (const frame of frames) {
    if (frame.currentId !== committed) {
      committed = frame.currentId;
      segment = [];
    }
    const asset = frame.centre?.asset ?? null;
    if (!asset) continue;
    if (owners.at(-1) !== asset) owners.push(asset);
    if (segment.at(-1) === asset) continue;
    segment.push(asset);
    if (segment.length >= 3 && segment.at(-3) === asset) {
      reversals.push({ at: frame.at, committed, sequence: segment.slice(-3) });
    }
  }
  return {
    sampledFrames: frames.length,
    morphCoveredFrames: morphCovered.length,
    morphNames: [...new Set(morphCovered.flatMap((frame) => frame.morphs))].slice(0, 6),
    // Frames arrive from the animation-frame chain and from DOM mutations. The
    // tick count says which, so a claim about frames is never broader than the
    // observation that produced them.
    samplerTicks: frames.ticks ?? null,
    foregroundSequence: owners,
    staleForeground: staleFrames.slice(0, 4),
    blankStage: blankFrames.slice(0, 4),
    staleAperture: staleApertureFrames.slice(0, 4),
    // Points this surface no longer owns because another observed surface is
    // painted over them. Reported so a window that spans a surface change says
    // where its picture went rather than claiming it vanished.
    occludedFrames: frames.filter((frame) => frame.occluded > 0).length,
    waitingWhileOwned: waitingFrames.slice(0, 4),
    stageWaitingWhileOwned: stageWaitingFrames.slice(0, 4),
    concurrentLiveVideos: multiVideoFrames.slice(0, 2),
    foregroundReversals: reversals,
    failed: frames.length === 0 || staleFrames.length > 0 || blankFrames.length > 0
      || staleApertureFrames.length > 0
      || waitingFrames.length > 0 || stageWaitingFrames.length > 0
      || multiVideoFrames.length > 0 || reversals.length > 0,
  };
}

async function currentAsset(page, rootSelector = STAGE) {
  return await page.evaluate((selector) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const current = pages?.querySelector('[data-media-page="current"]');
    return {
      id: current?.getAttribute("data-media-page-id") ?? null,
      ready: current?.getAttribute("data-media-page-ready") === "true",
      kind: pages?.getAttribute("data-current-media-kind") ?? null,
      presentation: pages?.getAttribute("data-media-presentation") ?? null,
      hitSurfaces: pages?.querySelectorAll("[data-story-hit-surface]").length ?? 0,
    };
  }, rootSelector);
}

async function waitForSettledAsset(page, assetId, rootSelector = STAGE, timeout = 10_000) {
  await page.waitForFunction(({ selector, expected }) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const current = pages?.querySelector('[data-media-page="current"]');
    return current?.getAttribute("data-media-page-id") === expected
      && current?.getAttribute("data-media-page-ready") === "true"
      && pages?.getAttribute("data-media-presentation") === "settled";
  }, { selector: rootSelector, expected: assetId }, { polling: "raf", timeout });
}

/**
 * The point a viewer aims at: the centre of the contained picture, above the
 * transport's own control chrome. #489 forbids guessing where that chrome
 * begins from a fixed bottom inset, so `controlsTop` is the top of the real
 * control boxes `nativeControls` resolved from the browser itself.
 */
async function presentedVideoPoint(page, rootSelector, { fraction = 0.5, controlsTop = null } = {}) {
  return await page.evaluate(({ selector, fraction: at, controlsTop: chromeTop }) => {
    const root = document.querySelector(selector);
    const video = root?.querySelector(".story-media-pages__video video");
    if (!(video instanceof HTMLVideoElement)) throw new Error("no presented video on the stage");
    if (video.hidden) throw new Error("the presented video is hidden");
    if (!video.videoWidth || !video.videoHeight) throw new Error("the presented video has no decoded frame");
    const bounds = video.getBoundingClientRect();
    const scale = Math.min(bounds.width / video.videoWidth, bounds.height / video.videoHeight);
    const width = video.videoWidth * scale;
    const height = video.videoHeight * scale;
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + (bounds.height - height) / 2 + height * at;
    const controlStrip = chromeTop ?? bounds.bottom;
    if (y >= controlStrip) throw new Error("the sampled point falls inside the native control strip");
    const hit = document.elementFromPoint(x, y);
    return {
      x, y, width, height, controls: video.controls,
      hitIsVideo: hit === video,
      hitTag: hit instanceof Element ? hit.tagName : null,
      hitClass: hit instanceof Element ? hit.className : null,
      asset: video.getAttribute("data-shared-media-id"),
    };
  }, { selector: rootSelector, fraction, controlsTop });
}

/** A gesture start inside the stage's own edge, outside the native video. */
async function videoStageEdgePoint(page, rootSelector, { side = "right", fraction = 0.4 } = {}) {
  return await page.evaluate(({ selector, side: edge, fraction: at }) => {
    const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const video = stage?.querySelector(".story-media-pages__video video");
    if (!(stage instanceof HTMLElement) || !(video instanceof HTMLVideoElement) || video.hidden) {
      throw new Error("no live video stage for an edge gesture");
    }
    const box = stage.getBoundingClientRect();
    const videoBox = video.getBoundingClientRect();
    const x = edge === "right" ? (videoBox.right + box.right) / 2 : (box.left + videoBox.left) / 2;
    const y = box.top + box.height * at;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !stage.contains(hit) || hit === video || video.contains(hit)) {
      throw new Error(`stage edge does not own gesture start: ${hit?.tagName ?? "none"}`);
    }
    return { x, y, hitTag: hit.tagName, hitClass: String(hit.className).slice(0, 60),
      stageBox: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
      videoBox: { left: videoBox.left, right: videoBox.right, top: videoBox.top, bottom: videoBox.bottom } };
  }, { selector: rootSelector, side, fraction });
}

const cdpSessions = new WeakMap();

async function cdpFor(page) {
  let session = cdpSessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    await session.send("Accessibility.enable");
    cdpSessions.set(page, session);
  }
  return session;
}

/**
 * The transport's own native control chrome, resolved from the browser rather
 * than guessed from the element box. #489 A says outright that a fixed bottom
 * inset must not stand in for the real hit range of the native controls, and
 * the guess this replaces was wrong in both directions: on desktop it aimed at
 * the time scrubber and silently seeked instead of reaching play/pause, and on
 * phone landscape it aimed below the fold and reported the whole strip out of
 * reach while play, mute and full screen were on screen all along.
 *
 * Each control comes back with its accessible name, the centre a finger aims
 * at, and whether that centre is on screen and hit-tests to the transport --
 * which is exactly what acceptance item 2 asks about each of them.
 */
async function nativeControls(page, rootSelector, { timeout = 4_000 } = {}) {
  // Chromium lays its control panel out from the element box, so a query taken
  // in the same frame as a resize can still see buttons parked in the overflow
  // menu. Poll until the panel reports a play entry rather than grading a
  // half-laid-out panel; the wait is a settle condition on the read, and every
  // assertion downstream is unchanged by it.
  const deadline = Date.now() + timeout;
  let resolved = await readNativeControls(page, rootSelector);
  while (!playEntry(resolved.controls) && Date.now() < deadline) {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    resolved = await readNativeControls(page, rootSelector);
  }
  const reach = await page.evaluate(({ selector, points }) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    return points.map(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      const onScreen = x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight;
      return {
        onScreen, hitIsVideo: hit === video,
        hitTag: hit instanceof Element ? hit.tagName : null,
        hitClass: hit instanceof Element ? String(hit.className).slice(0, 60) : null,
        reachable: onScreen && hit === video,
      };
    });
  }, { selector: rootSelector, points: resolved.controls.map(({ x, y }) => ({ x, y })) });
  const controls = resolved.controls.map((control, index) => ({ ...control, ...reach[index] }));
  // The whole accessibility view of the panel travels with the graded controls,
  // so a panel that really is missing a control reads as that rather than as a
  // script that failed to find one.
  controls.panel = resolved.panel;
  return controls;
}

async function readNativeControls(page, rootSelector) {
  const cdp = await cdpFor(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: 1 });
  const { nodeId } = await cdp.send("DOM.querySelector", {
    nodeId: root.nodeId, selector: `${rootSelector} .story-media-pages__video video`,
  });
  if (!nodeId) throw new Error("no presented video on the stage");
  const { nodes } = await cdp.send("Accessibility.queryAXTree", { nodeId });
  const resolved = [];
  const panel = [];
  for (const node of nodes ?? []) {
    const name = node.name?.value;
    const role = node.role?.value;
    if (role === "button" || role === "slider") panel.push({ role, name: name ?? null, ignored: Boolean(node.ignored) });
    if (!name || (role !== "button" && role !== "slider")) continue;
    let quad = null;
    try {
      quad = (await cdp.send("DOM.getBoxModel", { backendNodeId: node.backendDOMNodeId })).model?.border ?? null;
    } catch { quad = null; }
    if (!Array.isArray(quad)) continue;
    const [left, top, , , right, bottom] = quad;
    resolved.push({
      name, role, ignored: Boolean(node.ignored),
      x: (left + right) / 2, y: (top + bottom) / 2,
      box: { left: Math.round(left), top: Math.round(top), right: Math.round(right), bottom: Math.round(bottom) },
    });
  }
  return { controls: resolved, panel };
}

/** The play entry a viewer's finger aims at; named "pause" once it is running. */
function playEntry(controls) {
  return controls.find((control) => control.role === "button" && !control.ignored
    && /^(play|pause)$/i.test(control.name)) ?? null;
}

/** Controls the viewer cannot get to: off screen, or something else in front. */
function unreachableControls(controls) {
  return controls.filter((control) => !control.reachable)
    .map(({ name, box, onScreen, hitTag, hitClass }) => ({ name, box, onScreen, hitTag, hitClass }));
}

/** The top of the real control chrome, so a picture point can stay above it. */
function controlChromeTop(controls) {
  return controls.length ? Math.min(...controls.map((control) => control.box.top)) : null;
}

/** Drag Chromium's own timeline thumb using this page's actual input device. */
async function seekNativeTimeline(page, rootSelector, { targetFraction = 0.7 } = {}) {
  const picture = await presentedVideoPoint(page, rootSelector);
  if (!picture.hitIsVideo || !picture.controls) {
    return { picture, failed: true, reason: "native video picture is covered or controls are disabled" };
  }
  // Native chrome can fade after idle. Hover on desktop or tap the actual
  // video on touch, then wait for its accessible timeline to be exposed.
  if (input(page).kind === "mouse") await page.mouse.move(picture.x, picture.y);
  else await input(page).click(picture.x, picture.y);
  const timeline = (entries) => entries.filter((entry) => entry.role === "slider"
    && !entry.ignored && !/volume/i.test(entry.name))
    .sort((left, right) => (right.box.right - right.box.left) - (left.box.right - left.box.left))[0] ?? null;
  let controls = await nativeControls(page, rootSelector);
  let slider = timeline(controls);
  const deadline = Date.now() + 4_000;
  while ((!slider?.reachable || slider.box.right - slider.box.left < 32) && Date.now() < deadline) {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    controls = await nativeControls(page, rootSelector, { timeout: 500 });
    slider = timeline(controls);
  }
  const before = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const stage = root?.querySelector("[data-story-media-pages]");
    const video = stage?.querySelector(".story-media-pages__video video");
    return {
      asset: video?.getAttribute("data-shared-media-id") ?? null,
      time: video instanceof HTMLVideoElement ? video.currentTime : null,
      duration: video instanceof HTMLVideoElement ? video.duration : null,
      paused: video instanceof HTMLVideoElement ? video.paused : null,
      presentation: stage?.getAttribute("data-media-presentation") ?? null,
    };
  }, rootSelector);
  if (!slider || !slider.reachable || slider.box.right - slider.box.left < 32
    || !Number.isFinite(before.duration) || before.duration <= 1) {
    return { picture, slider, controls: controls.panel, before, failed: true,
      reason: "no visible reachable native timeline or finite media duration" };
  }
  const y = slider.y;
  const width = slider.box.right - slider.box.left;
  const startX = slider.box.left + width * 0.2;
  const endX = slider.box.left + width * targetFraction;
  const hits = await page.evaluate(({ selector, points }) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    return points.map(({ x, y }) => {
      const target = document.elementFromPoint(x, y);
      return { x, y, isVideo: target === video,
        tag: target instanceof Element ? target.tagName : null };
    });
  }, { selector: rootSelector, points: [{ x: startX, y }, { x: endX, y }] });
  if (hits.some((hit) => !hit.isVideo)) {
    return { picture, slider, controls: controls.panel, before, hits, failed: true,
      reason: "native timeline path is covered" };
  }
  // Install this only after the picture tap/hover that reveals Chromium's
  // controls. Playback can advance currentTime by itself; a seek event from
  // this exact video during the subsequent pointer drag is direct evidence
  // that the native timeline, rather than the play surface, handled input.
  await page.evaluate((selector) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    if (!(video instanceof HTMLVideoElement)) throw new Error("native seek target disappeared");
    const probe = { video, events: [], startedAt: null };
    for (const type of ["seeking", "seeked"]) {
      video.addEventListener(type, (event) => {
        probe.events.push({ type, trusted: event.isTrusted, time: video.currentTime,
          duration: video.duration, at: performance.now() });
      });
    }
    window.__qaNativeTimelineSeek = probe;
  }, rootSelector);
  await startSampler(page, rootSelector);
  const pointer = input(page);
  await page.evaluate(() => { window.__qaNativeTimelineSeek.startedAt = performance.now(); });
  await pointer.down(startX, y);
  for (let step = 1; step <= 8; step += 1) {
    await pointer.move(startX + (endX - startX) * step / 8, y);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }
  await pointer.up();
  const reached = await page.waitForFunction(({ selector, duration, target }) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    const probe = window.__qaNativeTimelineSeek;
    return video instanceof HTMLVideoElement && probe?.video === video && !video.seeking
      && probe.events.some((event) => event.type === "seeking" && event.trusted
        && event.at >= probe.startedAt)
      && probe.events.some((event) => event.type === "seeked" && event.trusted
        && event.at >= probe.startedAt && event.time >= duration * (target - 0.1))
      && video.currentTime >= duration * (target - 0.08);
  }, { selector: rootSelector, duration: before.duration, target: targetFraction }, { polling: "raf", timeout: 4_000 })
    .then(() => true, () => false);
  const observation = await stopSampler(page);
  const seekProbe = await page.evaluate(() => ({
    startedAt: window.__qaNativeTimelineSeek?.startedAt ?? null,
    events: window.__qaNativeTimelineSeek?.events ?? [],
  }));
  const after = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const stage = root?.querySelector("[data-story-media-pages]");
    const video = stage?.querySelector(".story-media-pages__video video");
    const current = stage?.querySelector('[data-media-page="current"]');
    return {
      asset: video?.getAttribute("data-shared-media-id") ?? null,
      current: current?.getAttribute("data-media-page-id") ?? null,
      time: video instanceof HTMLVideoElement ? video.currentTime : null,
      duration: video instanceof HTMLVideoElement ? video.duration : null,
      paused: video instanceof HTMLVideoElement ? video.paused : null,
      presentation: stage?.getAttribute("data-media-presentation") ?? null,
      requested: document.querySelector("[data-media-requested]")?.getAttribute("data-media-requested") ?? null,
    };
  }, rootSelector);
  const ownershipChanges = observation.frames.filter((frame) => frame.currentId !== before.asset
    || frame.presentation !== "settled");
  const claims = observation.gestures.filter((entry) => entry.type === "stage-attribute" && (
    (entry.name === "data-media-presentation" && entry.value !== "settled")
    || (entry.name === "data-media-requested" && entry.value !== null)
  ));
  const nativeSeek = seekProbe.startedAt !== null
    && seekProbe.events.some((event) => event.type === "seeking" && event.trusted
      && event.at >= seekProbe.startedAt)
    && seekProbe.events.some((event) => event.type === "seeked" && event.trusted
      && event.at >= seekProbe.startedAt && event.time >= before.duration * (targetFraction - 0.1));
  return {
    picture, slider, controls: controls.panel, before, after, hits, input: pointer.kind, targetFraction,
    seekProbe, nativeSeek, reached,
    observedFrames: observation.frames.length, ownershipChanges: ownershipChanges.slice(0, 3),
    claims: claims.slice(0, 4), trace: observation.gestures.slice(-24),
    failed: !nativeSeek || !reached || !observation.frames.length
      || ownershipChanges.length > 0 || claims.length > 0
      || before.asset !== after.asset || after.current !== before.asset
      || before.presentation !== "settled" || after.presentation !== "settled" || after.requested !== null
      || before.paused !== after.paused || !Number.isFinite(after.time)
      || after.time - before.time < Math.max(0.3, before.duration * Math.min(0.25, targetFraction - 0.3))
      || after.time < before.duration * (targetFraction - 0.1)
      || after.time > before.duration * Math.min(0.95, targetFraction + 0.2),
  };
}

/** A real native seek into an uncached portion of an expired signed clip. */
async function seekExpiredNativeTimeline(page, rootSelector, armSeek, targetFraction = 0.85) {
  const picture = await presentedVideoPoint(page, rootSelector);
  if (!picture.hitIsVideo || !picture.controls) return { picture, failed: true, reason: "video target unavailable" };
  await page.mouse.move(picture.x, picture.y);
  const controls = await nativeControls(page, rootSelector);
  const slider = controls.filter((entry) => entry.role === "slider"
    && !entry.ignored && !/volume/i.test(entry.name))
    .sort((left, right) => (right.box.right - right.box.left) - (left.box.right - left.box.left))[0];
  if (!slider?.reachable || slider.box.right - slider.box.left < 32) {
    return { picture, controls: controls.panel, slider, failed: true, reason: "native timeline unavailable" };
  }
  const before = await videoHandoffState(page, rootSelector);
  await page.evaluate((selector) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    if (!(video instanceof HTMLVideoElement)) throw new Error("expired seek has no video");
    const probe = { video, startedAt: null, events: [] };
    for (const type of ["seeking", "seeked", "error"]) video.addEventListener(type, (event) => {
      probe.events.push({ type, trusted: event.isTrusted, time: video.currentTime, at: performance.now() });
    });
    window.__qaExpiredNativeSeek = probe;
  }, rootSelector);
  const width = slider.box.right - slider.box.left;
  const startX = slider.box.left + width * 0.2;
  const endX = slider.box.left + width * targetFraction;
  const y = slider.y;
  const hits = await page.evaluate(({ points, selector }) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    return points.map(({ x, y }) => document.elementFromPoint(x, y) === video);
  }, { selector: rootSelector, points: [{ x: startX, y }, { x: endX, y }] });
  if (hits.some((hit) => !hit)) return { picture, before, slider, hits, failed: true,
    reason: "native timeline covered before expired seek" };
  armSeek();
  await page.evaluate(() => { window.__qaExpiredNativeSeek.startedAt = performance.now(); });
  const pointer = input(page);
  await pointer.down(startX, y);
  for (let step = 1; step <= 8; step += 1) {
    await pointer.move(startX + (endX - startX) * step / 8, y);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }
  await pointer.up();
  await page.waitForFunction(({ selector, fraction }) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    const probe = window.__qaExpiredNativeSeek;
    return video instanceof HTMLVideoElement && probe?.video === video
      && probe.events.some((event) => event.type === "seeking" && event.trusted
        && event.at >= probe.startedAt && event.time >= video.duration * (fraction - 0.12));
  }, { selector: rootSelector, fraction: targetFraction }, { polling: "raf", timeout: 4_000 })
    .catch(() => null);
  const probe = await page.evaluate(() => ({
    timeOrigin: performance.timeOrigin,
    startedAt: window.__qaExpiredNativeSeek.startedAt,
    events: window.__qaExpiredNativeSeek.events,
  }));
  const trustedEvent = probe.events.find((event) => event.type === "seeking" && event.trusted
    && event.at >= probe.startedAt && event.time >= before.duration * (targetFraction - 0.12));
  const trustedSeek = Boolean(trustedEvent);
  const seekStartedAt = trustedEvent ? probe.timeOrigin + trustedEvent.at : null;
  return { picture, before, slider, hits, probe, targetFraction, trustedSeek, seekStartedAt,
    failed: !trustedSeek || before.asset !== V1 || !before.paused };
}

/** Real transport observation: the element's own clock, sampled repeatedly. */
async function samplePlayback(page, rootSelector, { samples = 4, everyMs = 180 } = {}) {
  return await page.evaluate(async ({ selector, samples: count, everyMs: gap }) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    if (!(video instanceof HTMLVideoElement)) return { error: "no presented video" };
    const times = [];
    for (let index = 0; index < count; index += 1) {
      times.push(Number(video.currentTime.toFixed(4)));
      if (index < count - 1) await new Promise((resolve) => setTimeout(resolve, gap));
    }
    return {
      times, paused: video.paused, readyState: video.readyState,
      advanced: times.at(-1) > times[0],
      monotonic: times.every((value, index) => index === 0 || value >= times[index - 1]),
    };
  }, { selector: rootSelector, samples, everyMs });
}

/**
 * The presented transport's raw geometry. `presentedVideoPoint` refuses to
 * return a point it cannot defend, and on a narrow viewport a contained picture
 * really can be too short for one. This is what that refusal is attributed
 * with, so a bad box reads as a bad box instead of as a navigation defect.
 */
async function presentedVideoBox(page, rootSelector) {
  return await page.evaluate((selector) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    if (!(video instanceof HTMLVideoElement)) return { present: false };
    const bounds = video.getBoundingClientRect();
    return {
      present: true, hidden: video.hidden, controls: video.controls,
      videoWidth: video.videoWidth, videoHeight: video.videoHeight,
      box: {
        left: Math.round(bounds.left), top: Math.round(bounds.top),
        width: Math.round(bounds.width), height: Math.round(bounds.height),
      },
      controlGuard: Math.round(Math.min(72, bounds.height * 0.25)),
    };
  }, rootSelector);
}

/** How many transports the stack is actually holding, live and total. */
async function liveTransports(page, rootSelector) {
  return await page.evaluate((selector) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const videos = [...(pages?.querySelectorAll("video") ?? [])];
    return { total: videos.length, presented: videos.filter((video) => !video.hidden).length };
  }, rootSelector);
}

/** The navigating half of a photograph's stationary click surface. */
async function photoClickPoint(page, rootSelector, direction) {
  return await page.evaluate(({ selector, direction: step }) => {
    const surface = document.querySelector(selector)?.querySelector("[data-story-hit-surface]");
    if (!surface) throw new Error("the photograph has no stationary click surface");
    const bounds = surface.getBoundingClientRect();
    return {
      x: bounds.left + bounds.width * (step < 0 ? 0.25 : 0.75),
      y: bounds.top + bounds.height * 0.5,
    };
  }, { selector: rootSelector, direction });
}

/**
 * Real drag across the stage, above any native control chrome, in this page's
 * own modality: a mouse on desktop, a browser touch stream on compact mobile.
 *
 * Each move crosses a browser frame so the product receives distinct pointer
 * samples and can derive release velocity from the real event timestamps.
 */
async function swipeStage(page, rootSelector, direction) {
  const geometry = await page.evaluate((selector) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const bounds = pages.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height * 0.35, width: bounds.width };
  }, rootSelector);
  const travel = Math.min(320, geometry.width * 0.45) * (direction > 0 ? -1 : 1);
  const pointer = input(page);
  await pointer.down(geometry.x, geometry.y);
  for (let step = 1; step <= 10; step += 1) {
    await pointer.move(geometry.x + travel * (step / 10), geometry.y);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }
  await pointer.up();
  return { ...geometry, travel, input: pointer.kind };
}

/**
 * One gesture that changes its mind: the finger travels past the commit
 * threshold one way and then back past it the other way without ever lifting.
 *
 * This is the only construction that exercises "a reversal fired before the
 * first navigation settles". Two separate swipes cannot: `swipeStage` ends in
 * `mouse.up()`, so the first navigation has already committed and the second
 * gesture addresses a stack that has already moved. Within one stream
 * the stage reselects the neighbour every time `dx` changes, so the
 * committed target must be the neighbour in the FINAL direction.
 */
async function reverseSwipeStage(page, rootSelector, firstDirection) {
  const geometry = await page.evaluate((selector) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const bounds = pages.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height * 0.35, width: bounds.width };
  }, rootSelector);
  const reach = Math.min(320, geometry.width * 0.45);
  const offset = (direction) => (direction > 0 ? -1 : 1) * reach;
  const pointer = input(page);
  const orderedNeighbor = async () => page.evaluate(async (selector) => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const current = stage?.querySelector('[data-media-page="current"]');
    if (!stage || !current) return null;
    const currentZ = Number(getComputedStyle(current).zIndex);
    const neighbor = [...stage.querySelectorAll("[data-media-page-id]")]
      .filter((node) => node !== current && node.getAttribute("data-media-page-ready") === "true")
      .sort((left, right) => Number(getComputedStyle(right).zIndex) - Number(getComputedStyle(left).zIndex))[0];
    const z = neighbor ? Number(getComputedStyle(neighbor).zIndex) : -Infinity;
    return z > currentZ && stage.getAttribute("data-media-presentation") === "dragging"
      ? { id: neighbor.getAttribute("data-media-page-id"), z, currentZ } : null;
  }, rootSelector);
  const glide = async (from, to, steps) => {
    for (let step = 1; step <= steps; step += 1) {
      await pointer.move(geometry.x + from + (to - from) * (step / steps), geometry.y);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    }
  };
  await pointer.down(geometry.x, geometry.y);
  await glide(0, offset(firstDirection), 8);
  const firstOrderedNeighbor = await orderedNeighbor();
  await glide(offset(firstDirection), offset(-firstDirection), 16);
  const latestOrderedNeighbor = await orderedNeighbor();
  await pointer.up();
  return { ...geometry, reach, firstDirection, finalDirection: -firstDirection,
    input: pointer.kind, orderedNeighbors: [firstOrderedNeighbor, latestOrderedNeighbor] };
}

/**
 * The stack's own rest contract, read back from the DOM: the presented page is
 * the top-painted one and is not clipped out of its own picture, and every
 * retained page is clipped into the presented page's aperture. `expected` is
 * recomputed here from the presented picture's natural size rather than
 * trusting the product's numbers, so a residue left by an abandoned handoff is
 * attributable to the page that wears it.
 */
async function stackRestState(page, rootSelector) {
  return await page.evaluate((selector) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const slots = [...(pages?.querySelectorAll("[data-media-page-id]") ?? [])];
    const front = pages?.querySelector('[data-media-page="current"]') ?? null;
    const insets = (node) => {
      const clip = getComputedStyle(node).clipPath;
      if (!clip.startsWith("inset(")) return [0, 0, 0, 0];
      // A computed inset can carry exponent notation (`7.06392e-05%`), and a
    // digits-only pattern reads its exponent back as a separate negative side.
    const sides = (clip.match(/-?\d*\.?\d+(?:e[-+]?\d+)?%/gi) ?? []).map((side) => Number(side.slice(0, -1)));
      if (!sides.length) return [0, 0, 0, 0];
      const [top, right = top, bottom = top, left = right] = sides;
      return [top, right, bottom, left];
    };
    // Compute the presented picture's aperture independently. The current
    // desktop page can be larger than its decorative neighbours, so each rear
    // inset must be graded against that rear page's own box.
    const media = front?.querySelector("img:not([hidden]), canvas:not([hidden])") ?? null;
    const natural = media instanceof HTMLImageElement ? [media.naturalWidth, media.naturalHeight]
      : media instanceof HTMLCanvasElement ? [media.width, media.height] : [0, 0];
    const box = front ? { width: front.clientWidth, height: front.clientHeight } : { width: 0, height: 0 };
    const fit = natural[0] && natural[1] && box.width && box.height
      ? Math.min(box.width / natural[0], box.height / natural[1]) : 0;
    const expectedRear = fit > 0
      ? [(1 - natural[1] * fit / box.height) * 50, (1 - natural[0] * fit / box.width) * 50]
      : [0, 0];
    return {
      frontId: front?.getAttribute("data-media-page-id") ?? null,
      frontNatural: natural,
      expectedRear: expectedRear.map((value) => Number(value.toFixed(2))),
      frontApertureSize: fit > 0 ? [natural[0] * fit, natural[1] * fit] : null,
      pages: slots.map((slot) => {
        const [top, right, bottom, left] = insets(slot);
        const rearFit = natural[0] && natural[1] && slot.clientWidth && slot.clientHeight
          ? Math.min(slot.clientWidth / natural[0], slot.clientHeight / natural[1]) : 0;
        const expectedInset = rearFit > 0
          ? [(1 - natural[1] * rearFit / slot.clientHeight) * 50,
            (1 - natural[0] * rearFit / slot.clientWidth) * 50]
          : [0, 0];
        return {
          id: slot.getAttribute("data-media-page-id"),
          role: slot.getAttribute("data-media-page"),
          ready: slot.getAttribute("data-media-page-ready"),
          zIndex: Number(getComputedStyle(slot).zIndex) || 0,
          clip: getComputedStyle(slot).clipPath.slice(0, 48),
          inset: [top, right, bottom, left].map((value) => Number(value.toFixed(2))),
          expectedInset: expectedInset.map((value) => Number(value.toFixed(2))),
          visibleSize: [slot.clientWidth * (1 - (left + right) / 100),
            slot.clientHeight * (1 - (top + bottom) / 100)],
        };
      }),
    };
  }, rootSelector);
}

/**
 * Grade one rest state. The presented page must be unclipped -- the product's
 * own `mediaStackClip` returns a zero inset for the front page, so any residue
 * there is an aperture nobody reclaimed -- must be painted above every other
 * page, and the retained pages must wear the presented picture's aperture.
 */
function gradeRestState(state, expectedFrontId, tolerance = 0.75) {
  const front = state.pages.find((slot) => slot.role === "current");
  const rear = state.pages.filter((slot) => slot.role !== "current");
  const frontResidue = front ? Math.max(...front.inset) : Number.POSITIVE_INFINITY;
  const misclipped = rear.filter((slot) =>
    Math.abs(slot.inset[0] - slot.expectedInset[0]) > tolerance
    || Math.abs(slot.inset[1] - slot.expectedInset[1]) > tolerance
    || Boolean(state.frontApertureSize && (
      slot.visibleSize[0] > state.frontApertureSize[0] + 2
      || slot.visibleSize[1] > state.frontApertureSize[1] + 2)));
  const occluding = rear.filter((slot) => front && slot.zIndex >= front.zIndex);
  return {
    front, rear, frontResidue, expectedRear: state.expectedRear,
    misclipped, occluding,
    failed: !front || front.id !== expectedFrontId || frontResidue > tolerance
      || misclipped.length > 0 || occluding.length > 0,
  };
}

/**
 * Commit a program navigation so its springs are running, then take the stack
 * with a pointer. The grab cancels that presentation mid-flight; the current
 * picture must regain its own aperture even though its identity never changed.
 */
async function grabDuringNavigation(page, rootSelector) {
  // The arrow key the presented picture advertises, not a click half: a click
  // half is a point on the stationary surface, and on a portrait photograph
  // that point is outside the picture, where the surface correctly resolves to
  // the backdrop. Either input reaches the same `step()`; only this one is
  // aspect-ratio independent.
  await page.evaluate((selector) => {
    const image = document.querySelector(selector)
      ?.querySelector('[data-media-page="current"] img:not([hidden])');
    if (!image) throw new Error("the presented page has no focusable picture");
    image.focus();
  }, rootSelector);
  await page.keyboard.press("ArrowRight");
  const geometry = await page.evaluate((selector) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    if (!pages) throw new Error("the media stage left the tree before the grab");
    const bounds = pages.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height * 0.35, width: bounds.width };
  }, rootSelector);
  const pointer = input(page);
  await pointer.down(geometry.x, geometry.y);
  // Past the 8px axis lock so the grab really fires, while 20px remains below
  // even the 36px minimum flick distance. Two browser frames per move preserve
  // a deliberate slow grab without a fixed millisecond hold.
  for (let step = 1; step <= 4; step += 1) {
    await pointer.move(geometry.x - step * 5, geometry.y);
    await page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  }
  await pointer.up();
  return { ...geometry, navigatedBy: "ArrowRight", input: pointer.kind };
}

/** Everything needed to attribute a stuck navigation to an instance. */
async function stageDiagnostic(page, rootSelector) {
  return await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const pages = root?.querySelector("[data-story-media-pages]");
    const video = pages?.querySelector(".story-media-pages__video video");
    return {
      presentation: pages?.getAttribute("data-media-presentation") ?? null,
      kind: pages?.getAttribute("data-current-media-kind") ?? null,
      // What the viewer last asked for, cold targets included, so a dropped
      // navigation is attributable instead of looking like no navigation.
      requested: root?.closest("[data-media-requested]")?.getAttribute("data-media-requested")
        ?? document.querySelector("[data-media-requested]")?.getAttribute("data-media-requested") ?? null,
      clickDirection: pages?.getAttribute("data-click-direction") ?? null,
      hitSurfaces: pages?.querySelectorAll("[data-story-hit-surface]").length ?? 0,
      slots: [...(pages?.querySelectorAll("[data-media-page]") ?? [])].map((slot) => ({
        id: slot.getAttribute("data-media-page-id"),
        role: slot.getAttribute("data-media-page"),
        ready: slot.getAttribute("data-media-page-ready"),
        incoming: slot.getAttribute("data-media-incoming"),
        layer: slot.getAttribute("data-media-layer"),
        zIndex: getComputedStyle(slot).zIndex,
        transform: getComputedStyle(slot).transform,
      })),
      video: video instanceof HTMLVideoElement ? {
        asset: video.getAttribute("data-shared-media-id"), hidden: video.hidden,
        paused: video.paused, currentTime: Number(video.currentTime.toFixed(3)),
        readyState: video.readyState, controls: video.controls,
      } : null,
    };
  }, rootSelector);
}

/** Which pages the stack currently reports as readable, and which own it. */
async function pageReadiness(page, rootSelector) {
  return await page.evaluate((selector) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const slots = [...(pages?.querySelectorAll("[data-media-page-id]") ?? [])];
    return {
      presentation: pages?.getAttribute("data-media-presentation") ?? null,
      current: pages?.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id") ?? null,
      ready: Object.fromEntries(slots.map((slot) => [
        slot.getAttribute("data-media-page-id"),
        slot.getAttribute("data-media-page-ready") === "true",
      ])),
    };
  }, rootSelector);
}

async function waitForReadablePage(page, rootSelector, assetId, timeout = 10_000) {
  await page.waitForFunction(({ selector, expected }) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const slot = [...(pages?.querySelectorAll("[data-media-page-id]") ?? [])]
      .find((page) => page.getAttribute("data-media-page-id") === expected);
    return slot?.getAttribute("data-media-page-ready") === "true";
  }, { selector: rootSelector, expected: assetId }, { polling: "raf", timeout });
}

/**
 * One gesture-driven step. A step that never settles returns its diagnostic
 * instead of throwing, so a single stuck transition cannot hide the rest of
 * the lane's evidence.
 */
async function navigateByGesture(page, rootSelector, direction, expectedId) {
  const gesture = await swipeStage(page, rootSelector, direction);
  // Read the stack the moment the finger lifts. Whether the target was cold at
  // release is what decides between a stuck navigation and the stack's own
  // cold-neighbour resistance, and by the time a settle wait times out the
  // target has long since become readable.
  const atRelease = await pageReadiness(page, rootSelector);
  try {
    await waitForSettledAsset(page, expectedId, rootSelector);
    return { ok: true, gesture, input: gesture.input, method: "image swipe", expectedId, atRelease };
  } catch {
    return {
      ok: false, gesture, input: gesture.input, method: "image swipe", expectedId, atRelease,
      diagnostic: await stageDiagnostic(page, rootSelector),
      trace: await page.evaluate(() => (window.__qaStage?.gestures ?? []).slice(-60)),
    };
  }
}

/** The visible video step button, which must itself be hit. */
async function navigateByVideoButton(page, rootSelector, direction, expectedId) {
  const step = direction < 0 ? "previous" : "next";
  const selector = rootSelector === FULLSCREEN
    ? `${FULLSCREEN} .journey-story-fullscreen__nav [data-video-step="${step}"]`
    : input(page).kind === "touch"
      ? `.journey-story__mobile-video-nav [data-video-step="${step}"]`
      : `.journey-story__media-nav [data-video-step="${step}"]`;
  const button = page.locator(selector);
  const count = await button.count();
  const visible = count === 1 && await button.isVisible();
  const enabled = visible && await button.isEnabled();
  const box = visible ? await button.boundingBox() : null;
  const hit = box ? await page.evaluate(({ selector: query, x, y }) => {
    const target = document.querySelector(query);
    const at = document.elementFromPoint(x, y);
    return { button: Boolean(target), hitButton: Boolean(target?.contains(at)),
      hitTag: at instanceof Element ? at.tagName : null,
      hitClass: at instanceof Element ? String(at.className).slice(0, 60) : null };
  }, { selector, x: box.x + box.width / 2, y: box.y + box.height / 2 }) : null;
  const control = { selector, count, visible, enabled, box, hit, input: input(page).kind };
  if (!enabled || !box || !hit?.hitButton) return {
    ok: false, button: control, method: "video button", input: input(page).kind,
    expectedId, diagnostic: await stageDiagnostic(page, rootSelector),
  };
  await input(page).click(box.x + box.width / 2, box.y + box.height / 2);
  const atRelease = await pageReadiness(page, rootSelector);
  try {
    await waitForSettledAsset(page, expectedId, rootSelector);
    return { ok: true, button: control, method: "video button", input: input(page).kind,
      expectedId, atRelease };
  } catch {
    return { ok: false, button: control, method: "video button", input: input(page).kind,
      expectedId, atRelease, diagnostic: await stageDiagnostic(page, rootSelector),
      trace: await page.evaluate(() => (window.__qaStage?.gestures ?? []).slice(-60)) };
  }
}

async function navigateByPresentedInput(page, rootSelector, direction, expectedId) {
  const before = await currentAsset(page, rootSelector);
  return before.kind === "video"
    ? navigateByVideoButton(page, rootSelector, direction, expectedId)
    : navigateByGesture(page, rootSelector, direction, expectedId);
}

// ---------------------------------------------------------------------------
// Story media engine (#530, #522, #489 ST-159). Helpers for the checks in the
// "A (engine)" block below. Every one drives trusted browser input and reads
// back the product's own published state; none of them waits on a clock.
// ---------------------------------------------------------------------------

const nextFrame = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));

/** Trace entries recorded after `since` (page clock) by the stage sampler's input listeners. */
async function gestureTraceSince(page, since) {
  return await page.evaluate((from) => (window.__qaStage?.gestures ?? [])
    .filter((entry) => entry.at >= from), since);
}

async function pageClock(page) {
  return await page.evaluate(() => performance.now());
}

/**
 * #530: a real swipe released past the commit threshold, then interrupted while
 * its settle is still running. The interruption is armed in the page before the
 * finger lifts and fires from the first animation frame on which the stage
 * reports `settling` with the starting picture still current, through the
 * same window event the product listens to. CI renders slowly enough that a
 * round trip back to this script can outlast the whole settle, so the
 * interruption is never scheduled from here.
 */
async function swipeThenInterruptSettle(page, rootSelector, direction, eventType) {
  await page.evaluate(({ selector, type }) => {
    const probe = { fired: null, frames: 0 };
    window.__qaSettleInterrupt = probe;
    const watch = () => {
      const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
      const presentation = stage?.getAttribute("data-media-presentation") ?? null;
      const current = stage?.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id") ?? null;
      probe.frames += 1;
      if (presentation === "settling") {
        probe.fired = { type, at: Math.round(performance.now()), presentation, current };
        window.dispatchEvent(type === "blur" ? new FocusEvent("blur") : new Event(type));
        return;
      }
      if (probe.frames < 600) requestAnimationFrame(watch);
    };
    probe.start = () => requestAnimationFrame(watch);
  }, { selector: rootSelector, type: eventType });
  const geometry = await page.evaluate((selector) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const bounds = pages.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height * 0.35, width: bounds.width };
  }, rootSelector);
  const travel = Math.min(320, geometry.width * 0.45) * (direction > 0 ? -1 : 1);
  const since = await pageClock(page);
  const pointer = input(page);
  await pointer.down(geometry.x, geometry.y);
  for (let step = 1; step <= 10; step += 1) {
    await pointer.move(geometry.x + travel * (step / 10), geometry.y);
    await nextFrame(page);
  }
  // Armed only now, so no frame of the drag itself can trigger it.
  await page.evaluate(() => window.__qaSettleInterrupt.start());
  await pointer.up();
  const interrupted = await page.waitForFunction(() => window.__qaSettleInterrupt?.fired ?? null,
    undefined, { polling: "raf", timeout: 3_000 }).then((handle) => handle.jsonValue(), () => null);
  return { geometry, travel, input: pointer.kind, since, eventType, interrupted };
}

/**
 * #522: the refusal a gesture surface declares, read from the computed style,
 * plus a prior selection covering it -- the state in which Chromium promotes
 * a pointer stream into native text drag-and-drop and cancels the pointer.
 */
async function coverSurfaceWithSelection(page, selector) {
  return await page.evaluate((query) => {
    const surface = document.querySelector(query);
    if (!surface) return { present: false };
    const style = getComputedStyle(surface);
    getSelection()?.selectAllChildren(surface);
    return {
      present: true,
      userSelect: style.userSelect,
      userDrag: style.getPropertyValue("-webkit-user-drag"),
      selectedText: String(getSelection() ?? "").length,
    };
  }, selector);
}

function gradeNativeDragRefusal(style, trace) {
  const hijack = trace.filter((entry) => entry.type === "pointercancel" || entry.type === "dragstart"
    || entry.type === "drag");
  return {
    style, hijack: hijack.slice(0, 6),
    failed: !style.present || style.userSelect !== "none" || style.userDrag !== "none" || hijack.length > 0,
  };
}

/** A real drag that starts at a given point, in this page's own modality. */
async function swipeFromPoint(page, x, y, travel) {
  const pointer = input(page);
  await pointer.down(x, y);
  for (let step = 1; step <= 10; step += 1) {
    await pointer.move(x + travel * (step / 10), y);
    await nextFrame(page);
  }
  await pointer.up();
  return { x, y, travel, input: pointer.kind };
}

async function waitForPresentedLiveVideo(page, rootSelector, assetId, timeout = 10_000) {
  return await page.waitForFunction(({ selector, expected }) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    return video instanceof HTMLVideoElement && !video.hidden && video.controls
      && video.getAttribute("data-shared-media-id") === expected
      && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  }, { selector: rootSelector, expected: assetId }, { polling: "raf", timeout }).then(() => true, () => false);
}

/** What the stage says about the current video's transport, in one read. */
async function transportState(page, rootSelector) {
  return await page.evaluate((selector) => {
    const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const current = stage?.querySelector('[data-media-page="current"]');
    const video = stage?.querySelector(".story-media-pages__video video");
    const notice = stage?.querySelector(":scope > [data-story-transport-pending]");
    const frame = current?.querySelector("canvas:not([hidden])");
    return {
      current: current?.getAttribute("data-media-page-id") ?? null,
      currentReady: current?.getAttribute("data-media-page-ready") === "true",
      presentation: stage?.getAttribute("data-media-presentation") ?? null,
      frameShown: frame instanceof HTMLCanvasElement && frame.width > 0 && frame.height > 0,
      videoHidden: video instanceof HTMLVideoElement ? video.hidden : null,
      videoControls: video instanceof HTMLVideoElement ? video.controls : null,
      notice: notice ? {
        asset: notice.getAttribute("data-story-transport-pending"),
        role: notice.getAttribute("role"),
        text: notice.textContent?.trim() ?? "",
        opacity: Number(getComputedStyle(notice).opacity),
      } : null,
      coveringWait: Boolean(stage?.querySelector(":scope > .starlight-media-state.is-waiting")),
      // Every <video> in the document, not only this stage's: the inactive
      // surface keeps its one persistent transport as a handoff destination.
      pageVideos: [...document.querySelectorAll("video")].map((node) => ({
        surface: node.closest(".journey-story-fullscreen") ? "immersive" : "inline",
        active: Boolean(node.closest(selector)),
        asset: node.getAttribute("data-shared-media-id"),
        hasSource: Boolean(node.currentSrc || node.getAttribute("src")),
        preload: node.preload, paused: node.paused, hidden: node.hidden,
      })),
    };
  }, rootSelector);
}

/**
 * The page-wide transport bound: at most one persistent <video> per Story
 * surface, at most one of them playing, and the inactive surface's node --
 * the fullscreen handoff destination -- paused, hidden and metadata-only.
 */
function gradePageVideos(videos) {
  const inactive = videos.filter((video) => !video.active);
  const offending = inactive.filter((video) => video.hasSource
    && (video.preload !== "metadata" || !video.paused || !video.hidden));
  return {
    videos, offending,
    failed: videos.length > 2 || videos.filter((video) => !video.paused).length > 1
      || videos.filter((video) => video.active).length > 1 || offending.length > 0,
  };
}

// Eight synthetic media identities (the preview's `many-media` Journey). The
// timed case overrides the default two-photo fixture with eight distinct
// public pictures, while the existing gesture cases keep their original shape.
// Each read URL names its own asset, exposing stale `currentSrc` on a slot.
const MANY_MEDIA = Array.from({ length: 8 }, (_, index) =>
  `00000000-0000-4000-8000-${String(100 + index).padStart(12, "0")}`);
const MANY_MEDIA_PHOTOS = [WIDE_PHOTO, SECOND_WIDE_PHOTO];
const AUTOPLAY_MEDIA_PHOTOS = [
  WIDE_PHOTO, TALL_PHOTO, SECOND_WIDE_PHOTO,
  "/artworks/egypt-coffin.jpg", "/artworks/monet-water-lilies.jpg",
  "/artworks/woman-power-poster.jpg", "/artworks/stieglitz-hand-of-man.jpg",
  "/artworks/prehistoric-hands.jpg",
];

/**
 * Reopen `session.page` on the eight-photo Journey. The page-level routes added
 * here run before `createStoryPage`'s (Playwright matches the newest route
 * first); `gates` holds one asset's read back until the caller releases it.
 */
async function openManyMediaStory(session, { gates = [], byteGates = [], photos = MANY_MEDIA_PHOTOS } = {}) {
  const { page } = session;
  const reads = [];
  const released = new Map(gates.map((id) => [id, deferred()]));
  const bytes = [];
  const bytesReleased = new Map(byteGates.map((id) => [id, deferred()]));
  await page.route("**/api/uploads/assets/*/read-url", async (route) => {
    const id = /\/assets\/([^/]+)\/read-url/.exec(new URL(route.request().url()).pathname)?.[1] ?? null;
    const index = MANY_MEDIA.indexOf(id);
    if (index < 0) return route.fallback();
    const entry = { id, index, requestedAt: Date.now(), servedAt: null };
    reads.push(entry);
    if (released.has(id)) await released.get(id).promise;
    entry.servedAt = Date.now();
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        url: `${photos[index % photos.length]}?qaAsset=${id}`,
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
      }),
    });
  });
  await page.route(/\/artworks\/[^?]+\?qaAsset=/, async (route) => {
    const url = new URL(route.request().url());
    const id = url.searchParams.get("qaAsset");
    const entry = { id, requestedAt: Date.now(), servedAt: null };
    bytes.push(entry);
    if (bytesReleased.has(id)) await bytesReleased.get(id).promise;
    url.search = "";
    const response = await route.fetch({ url: url.toString() });
    entry.servedAt = Date.now();
    return route.fulfill({ response });
  });
  const pageUrl = new URL("/?qaState=journey-story&qaMode=many-media", origin);
  if (gates.length) pageUrl.searchParams.set("qaMediaReads", "single");
  await page.goto(pageUrl.href, { waitUntil: "domcontentloaded" });
  await page.locator(".journey-story").waitFor({ state: "visible", timeout: 15_000 });
  return {
    reads, bytes,
    release: (id) => released.get(id)?.resolve(),
    releaseBytes: (id) => bytesReleased.get(id)?.resolve(),
    requested: (id) => reads.some((entry) => entry.id === id),
  };
}

/** Poll this script's own read log on browser frames, never on a timer. */
async function waitForReadRequests(page, story, ids, timeout = 5_000) {
  const deadline = Date.now() + timeout;
  while (!ids.every((id) => story.requested(id)) && Date.now() < deadline) await nextFrame(page);
  return ids.every((id) => story.requested(id));
}

async function waitForRequestedMedia(page, assetId, timeout = 3_000) {
  return await page.waitForFunction((expected) => {
    const requested = document.querySelector("[data-media-requested]")?.getAttribute("data-media-requested") ?? null;
    const current = document.querySelector(".journey-story__media [data-story-media-pages]")
      ?.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id") ?? null;
    return requested === expected || current === expected;
  }, assetId, { polling: "raf", timeout }).then(() => true, () => false);
}

/**
 * Every frame, every visible physical page: the asset its <img> is actually
 * painting (`currentSrc`) against the identity the page publishes. A reassigned
 * page keeps drawing its previous source until the new one decodes, which is
 * exactly the old-neighbour frame the stack must never expose.
 */
async function startPaintIdentityProbe(page, rootSelector) {
  await page.evaluate((selector) => {
    const probe = { running: true, frames: 0, mismatches: [], maxPages: 0, maxVideos: 0 };
    window.__qaPaintProbe = probe;
    const tick = () => {
      if (!probe.running) return;
      probe.frames += 1;
      const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
      const pages = [...(stage?.querySelectorAll("[data-media-page]") ?? [])];
      probe.maxPages = Math.max(probe.maxPages, pages.length);
      probe.maxVideos = Math.max(probe.maxVideos, stage?.querySelectorAll("video").length ?? 0);
      for (const node of pages) {
        const id = node.getAttribute("data-media-page-id");
        const image = node.querySelector("img");
        if (!id || !(image instanceof HTMLImageElement) || image.hidden || !image.currentSrc) continue;
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) <= 0.05) continue;
        const painted = new URL(image.currentSrc).searchParams.get("qaAsset");
        if (painted && painted !== id && probe.mismatches.length < 12) {
          probe.mismatches.push({ at: Math.round(performance.now()), page: id, painted,
            role: node.getAttribute("data-media-page"), ready: node.getAttribute("data-media-page-ready") });
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, rootSelector);
}

async function stopPaintIdentityProbe(page) {
  return await page.evaluate(() => {
    const probe = window.__qaPaintProbe;
    probe.running = false;
    return { frames: probe.frames, mismatches: probe.mismatches, maxPages: probe.maxPages, maxVideos: probe.maxVideos };
  });
}

/** One click on the navigating half of the presented photograph. */
async function clickNextPhoto(page) {
  const point = await photoClickPoint(page, STAGE, 1);
  await input(page).click(point.x, point.y);
  return Date.now();
}

// A minimal Atlas for the #522 scrubber check: two dated Journeys give the
// globe-focus time scrubber a real time domain to seek across.
const SCRUBBER_JOURNEYS = [0, 1].map((index) => {
  const startedOn = ["2026-08-20", "2025-12-28"][index];
  const id = `qa-scrubber-journey-${index}`;
  return {
    id, atlasId: "qa-atlas", title: ["海风经过深圳湾", "东京冬日散步"][index], startedOn, endedOn: null,
    note: null, lightColor: "#77c8c2", lightEffect: null, coverMediaAssetId: null, revision: 1,
    createdByUserId: "qa-user", createdAt: `${startedOn}T00:00:00.000Z`, updatedAt: `${startedOn}T00:00:00.000Z`,
    routePoints: [{
      id: `qa-scrubber-point-${index}`, journeyId: id, sortOrder: 0,
      latitude: 22.5 + index * 13, longitude: 114 + index * 25, label: ["深圳湾", "东京上野"][index],
      isStop: true, occurredAt: null, note: null, createdAt: `${startedOn}T00:00:00.000Z`,
    }],
    media: [],
  };
});

/**
 * #522 scrubber: a real mouse scrub across `.globe-time-scrubber__track` while a
 * prior selection covers the scrubber. The globe needs WebGL, so this page runs
 * in its own SwiftShader browser exactly as the globe lanes launch theirs.
 */
async function scrubberDragRefusal() {
  const atlasBrowser = await launchQaBrowser({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  try {
    const page = await atlasBrowser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.route("**/api/auth/get-session", (route) => route.fulfill({
      status: 200, contentType: "application/json", body: "null",
    }));
    await page.route("**/api/journeys", (route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({ journeys: SCRUBBER_JOURNEYS }),
    }));
    await page.route(/\/api\/mapstyle\?path=styles(?:%2F|\/)fiord(?:$|&)/i, (route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ version: 8, name: "QA empty detailed-earth style", sources: {}, layers: [] }),
    }));
    await page.goto(`${origin}/?qaState=living-atlas&qaMode=globe-chrome&qaLite=1`, { waitUntil: "domcontentloaded" });
    await page.locator(".living-atlas__active").waitFor({ state: "visible", timeout: 20_000 });
    // 只看地球 lives in the desktop header 更多 menu.
    await page.locator("[data-atlas-desktop-more-trigger]").click();
    await page.locator(".living-atlas__globe-focus").click();
    await page.waitForFunction(() => document.querySelector(".living-atlas")?.getAttribute("data-globe-focus") === "on",
      null, { timeout: 5_000 });
    const track = page.locator(".globe-time-scrubber__track");
    await track.waitFor({ state: "visible", timeout: 5_000 });
    const setup = await page.evaluate(() => {
      const node = document.querySelector(".globe-time-scrubber__track");
      const style = getComputedStyle(node);
      getSelection()?.selectAllChildren(node.closest(".globe-time-scrubber") ?? node);
      // Installed after the fixture selection, so only the scrub's own stream is recorded.
      const probe = { events: [] };
      window.__qaScrubberProbe = probe;
      for (const type of ["pointercancel", "dragstart", "drag", "selectstart"]) {
        document.addEventListener(type, (event) => probe.events.push({
          type, at: Math.round(performance.now()),
          target: event.target instanceof Element ? String(event.target.className).slice(0, 48) : null,
        }), true);
      }
      const box = node.getBoundingClientRect();
      return {
        userSelect: style.userSelect, userDrag: style.getPropertyValue("-webkit-user-drag"),
        selectedText: String(getSelection() ?? "").length,
        box: { left: box.left, top: box.top, width: box.width, height: box.height },
        before: Number(node.getAttribute("aria-valuenow")),
      };
    });
    const y = setup.box.top + setup.box.height / 2;
    const from = setup.box.left + setup.box.width * 0.2;
    const to = setup.box.left + setup.box.width * 0.8;
    await page.mouse.move(from, y);
    await page.mouse.down();
    for (let step = 1; step <= 8; step += 1) {
      await page.mouse.move(from + (to - from) * (step / 8), y);
      await nextFrame(page);
    }
    const during = Number(await track.getAttribute("aria-valuenow"));
    await page.mouse.up();
    await nextFrame(page);
    const after = await page.evaluate(() => ({
      value: Number(document.querySelector(".globe-time-scrubber__track")?.getAttribute("aria-valuenow")),
      events: window.__qaScrubberProbe?.events ?? [],
    }));
    return {
      setup, during, after, pageErrors,
      failed: setup.userSelect !== "none" || setup.userDrag !== "none"
        || after.events.length > 0
        || Math.abs(during - 80) > 2 || Math.abs(after.value - 80) > 2
        || pageErrors.length > 0,
    };
  } finally {
    await atlasBrowser.close();
  }
}

/** Every transition frame must have one picture owner; the snapshot alone owns a morph. */
function gradeVideoFullscreenFrames(frames, assetId, { requireClone = true } = {}) {
  const cloneFrames = frames.filter((frame) => frame.videoClone?.painted);
  const wrongClone = cloneFrames.filter((frame) => frame.videoClone.asset !== assetId
    || frame.activeClones !== 1 || frame.clones?.length !== 1);
  const extraOrUnpaintedClone = frames.filter((frame) => (frame.clones?.length ?? 0) > 1
    || ((frame.clones?.length ?? 0) === 1 && frame.activeClones !== 1));
  const badCloneFrame = cloneFrames.filter((frame) => frame.videoClone.frame?.failed !== false);
  const doublePaint = cloneFrames.flatMap((frame) => (frame.surfaces ?? [])
    .flatMap((surface) => ["video", "frame"].filter((kind) => surface.videoVisuals?.[kind]?.painted)
      .map((kind) => ({ at: frame.at, root: surface.root, kind,
        visual: surface.videoVisuals[kind], clone: frame.videoClone }))));
  const stalePaint = frames.flatMap((frame) => (frame.surfaces ?? [])
    .flatMap((surface) => ["video", "frame"].filter((kind) =>
      surface.videoVisuals?.[kind]?.painted && surface.videoVisuals[kind].asset !== assetId)
      .map((kind) => ({ at: frame.at, root: surface.root, kind,
        visual: surface.videoVisuals[kind] }))));
  const concurrentPlayback = frames.filter((frame) => (frame.surfaces ?? [])
    .filter((surface) => surface.videoVisuals?.video?.paused === false).length > 1);
  const uncovered = frames.filter((frame) => !frame.videoClone?.painted
    && !(frame.surfaces ?? []).some((surface) => {
      const visual = surface.videoVisuals;
      return (visual?.video?.painted && visual.video.ready && visual.video.asset === assetId)
        || (visual?.frame?.painted && visual.frame.ready && visual.frame.asset === assetId);
    }));
  return {
    sampledFrames: frames.length, ticks: frames.ticks ?? null,
    unmeasurableFrames: frames.unmeasurable ?? null,
    sourceFrame: frames.source ?? null,
    cloneFrames: cloneFrames.length,
    wrongClone: wrongClone.slice(0, 3).map((frame) => ({ at: frame.at, clone: frame.videoClone })),
    extraOrUnpaintedClone: extraOrUnpaintedClone.slice(0, 3)
      .map((frame) => ({ at: frame.at, clones: frame.clones })),
    badCloneFrame: badCloneFrame.slice(0, 3)
      .map((frame) => ({ at: frame.at, clone: frame.videoClone })),
    doublePaint: doublePaint.slice(0, 3),
    stalePaint: stalePaint.slice(0, 3),
    concurrentPlayback: concurrentPlayback.slice(0, 3).map((frame) => ({ at: frame.at, surfaces: frame.surfaces })),
    uncovered: uncovered.slice(0, 3).map((frame) => ({
      at: frame.at, clone: frame.videoClone, surfaces: frame.surfaces,
    })),
    failed: frames.length === 0 || !(frames.ticks > 0) || (frames.unmeasurable ?? 0) > 0
      || (requireClone && cloneFrames.length === 0)
      || wrongClone.length > 0 || extraOrUnpaintedClone.length > 0 || badCloneFrame.length > 0
      || doublePaint.length > 0 || stalePaint.length > 0
      || concurrentPlayback.length > 0 || uncovered.length > 0,
  };
}

async function videoHandoffState(page, rootSelector) {
  return await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const stage = root?.querySelector("[data-story-media-pages]");
    const video = root?.querySelector(".story-media-pages__video video");
    const current = stage?.querySelector('[data-media-page="current"]');
    const quality = video instanceof HTMLVideoElement ? video.getVideoPlaybackQuality?.() : null;
    const intent = selector.includes("fullscreen")
      ? root?.querySelector('.journey-story-fullscreen__nav [aria-pressed]')
      : document.querySelector('.journey-story__mobile-media-play, .journey-story__media-nav [aria-pressed]');
    return {
      at: performance.now(), visible: Boolean(root && !root.hidden && getComputedStyle(root).display !== "none"),
      id: current?.getAttribute("data-media-page-id") ?? null,
      presentation: stage?.getAttribute("data-media-presentation") ?? null,
      asset: video?.getAttribute("data-shared-media-id") ?? null,
      src: video instanceof HTMLVideoElement ? video.currentSrc : null,
      time: video instanceof HTMLVideoElement ? video.currentTime : null,
      duration: video instanceof HTMLVideoElement ? video.duration : null,
      paused: video instanceof HTMLVideoElement ? video.paused : null,
      muted: video instanceof HTMLVideoElement ? video.muted : null,
      volume: video instanceof HTMLVideoElement ? video.volume : null,
      playbackRate: video instanceof HTMLVideoElement ? video.playbackRate : null,
      readyState: video instanceof HTMLVideoElement ? video.readyState : null,
      dimensions: video instanceof HTMLVideoElement ? [video.videoWidth, video.videoHeight] : null,
      presentedFrames: quality?.totalVideoFrames ?? null,
      intentPressed: intent?.getAttribute("aria-pressed") ?? null,
    };
  }, rootSelector);
}

async function videoHandoffFailureDiagnostic(page) {
  return await page.evaluate(() => ({
    inline: document.querySelector('.journey-story__media [data-story-media-pages]')?.outerHTML.slice(0, 900) ?? null,
    fullscreen: document.querySelector('.journey-story-fullscreen [data-story-media-pages]')?.outerHTML.slice(0, 900) ?? null,
    fullscreenVisible: Boolean(document.querySelector('.journey-story-fullscreen:not([hidden])')),
    clones: [...document.querySelectorAll('[data-shared-element-clone]')]
      .map((clone) => clone.getAttribute('data-shared-element-clone')),
    historyStack: window.history.state?.__startripsMobileSurfaceStack ?? null,
    videos: [...document.querySelectorAll('.journey-story__media, .journey-story-fullscreen')]
      .map((root) => {
        const video = root.querySelector('.story-media-pages__video video');
        return { root: root.className, hidden: root.hidden,
          id: video?.getAttribute('data-shared-media-id') ?? null,
          src: video?.getAttribute('src') ?? null,
          currentSrc: video instanceof HTMLVideoElement ? video.currentSrc : null,
          generation: video?.getAttribute('data-story-read-generation') ?? null,
          handoffReady: video?.getAttribute('data-video-handoff-ready') ?? null,
          paused: video instanceof HTMLVideoElement ? video.paused : null,
          seeking: video instanceof HTMLVideoElement ? video.seeking : null,
          readyState: video instanceof HTMLVideoElement ? video.readyState : null };
      }),
  }));
}

async function waitForVideoHandoffState(page, rootSelector, assetId, paused) {
  await page.waitForFunction(({ selector, asset, expectedPaused }) => {
    const root = document.querySelector(selector);
    const stage = root?.querySelector("[data-story-media-pages]");
    const video = root?.querySelector(".story-media-pages__video video");
    return root && !root.hidden && getComputedStyle(root).display !== "none"
      && stage?.getAttribute("data-media-presentation") === "settled"
      && stage?.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id") === asset
      && video instanceof HTMLVideoElement && video.getAttribute("data-shared-media-id") === asset
      && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
      && video.videoWidth > 0 && video.videoHeight > 0 && video.paused === expectedPaused;
  }, { selector: rootSelector, asset: assetId, expectedPaused: paused }, { polling: "raf", timeout: 8_000 });
  return await videoHandoffState(page, rootSelector);
}

async function waitForPresentedVideoHit(page, rootSelector, assetId) {
  await page.waitForFunction(({ selector, asset }) => {
    const root = document.querySelector(selector);
    const video = root?.querySelector(".story-media-pages__video video");
    if (!(video instanceof HTMLVideoElement) || video.hidden
      || video.getAttribute("data-shared-media-id") !== asset
      || getComputedStyle(video).visibility !== "visible"
      || document.querySelector(`[data-shared-element-clone="story-fullscreen-${asset}"]`)) return false;
    const box = video.getBoundingClientRect();
    return box.width > 0 && box.height > 0
      && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === video;
  }, { selector: rootSelector, asset: assetId }, { polling: "raf", timeout: 8_000 });
}

function gradeVideoClock(before, after, paused, { requireIntent = true } = {}) {
  const elapsed = (after.at - before.at) / 1000;
  const advance = after.time - before.time;
  // The picture intentionally freezes while the clone flies. Playing resumes
  // at the destination; it may advance after cleanup, but must never jump
  // backward or outrun the elapsed wall time. rVFC and repeated clock samples
  // below independently prove that the transport actually resumed.
  const tolerance = paused ? 0.18 : 0.25;
  return {
    elapsed, advance, tolerance,
    failed: before.id !== V1 || after.id !== V1 || before.asset !== V1 || after.asset !== V1
      || before.src !== after.src || !before.src?.endsWith(CLIP)
      || before.presentation !== "settled" || after.presentation !== "settled"
      || before.paused !== paused || after.paused !== paused
      || before.muted !== after.muted || Math.abs(before.volume - after.volume) > 0.001
      || Math.abs(before.playbackRate - after.playbackRate) > 0.001
      || (requireIntent && (before.intentPressed !== (paused ? "false" : "true")
        || after.intentPressed !== (paused ? "false" : "true")))
      || !Number.isFinite(before.time) || !Number.isFinite(after.time)
      || (paused ? Math.abs(advance) > tolerance
        : advance < -0.18 || advance > elapsed + tolerance),
  };
}

/** Reload only the hidden destination under a held media response. */
async function prepareDelayedFullscreenTarget(page, session, delayMs) {
  const cdp = await cdpFor(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await page.route(`**${CLIP}`, async (route) => {
    const delayed = { asset: V1, startedAt: Date.now(), releasedAt: null, delayMs,
      range: route.request().headers().range ?? null };
    session.mediaDelays.push(delayed);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    delayed.releasedAt = Date.now();
    try { await route.continue(); delayed.outcome = "continued"; }
    catch (error) { delayed.outcome = `cancelled:${String(error).slice(0, 100)}`; }
  });
  const initiatedAt = Date.now();
  const target = await page.evaluate(({ inline, fullscreen }) => {
    const source = document.querySelector(inline)?.querySelector(".story-media-pages__video video");
    const destination = document.querySelector(fullscreen)?.querySelector(".story-media-pages__video video");
    if (!(source instanceof HTMLVideoElement) || !(destination instanceof HTMLVideoElement)
      || !source.currentSrc || (destination.currentSrc || destination.src) !== source.currentSrc) {
      return { failed: true, reason: "hidden destination is not bound to the inline source" };
    }
    const before = { readyState: destination.readyState, currentSrc: destination.currentSrc };
    // Fixture operation on the hidden persistent destination only. User input
    // still owns seek, fullscreen and Back; no play/currentTime/state setter.
    destination.load();
    const readProbe = { readyAt: null, events: [] };
    for (const type of ["loadeddata", "canplay", "error"]) {
      destination.addEventListener(type, () => {
        readProbe.events.push({ type, at: Date.now(), readyState: destination.readyState });
        if (destination.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && readProbe.readyAt === null) {
          readProbe.readyAt = Date.now();
        }
      });
    }
    window.__qaTargetReadProbe = readProbe;
    return { before, after: { readyState: destination.readyState, currentSrc: destination.currentSrc },
      failed: destination.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA };
  }, { inline: STAGE, fullscreen: FULLSCREEN });
  const deadline = Date.now() + 2_000;
  let request = session.mediaDelays.find((entry) => entry.startedAt >= initiatedAt) ?? null;
  while (!request && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    request = session.mediaDelays.find((entry) => entry.startedAt >= initiatedAt) ?? null;
  }
  return { initiatedAt, target, requestStartedAt: request?.startedAt ?? null,
    failed: target.failed || !request };
}

/** Native seek can reveal/play a touch video; restore paused intent through its own control. */
async function pauseNativeVideoIfNeeded(page, rootSelector) {
  let state = await videoHandoffState(page, rootSelector);
  if (state.paused) return { before: state, after: state, clicked: false };
  const picture = await presentedVideoPoint(page, rootSelector);
  if (input(page).kind === "mouse") await page.mouse.move(picture.x, picture.y);
  else await input(page).click(picture.x, picture.y);
  state = await videoHandoffState(page, rootSelector);
  if (state.paused) return { before: state, after: state, clicked: false };
  const controls = await nativeControls(page, rootSelector);
  const pause = playEntry(controls);
  if (!pause?.reachable || pause.name.toLowerCase() !== "pause") {
    return { before: state, controls: controls.panel, pause, failed: true };
  }
  await input(page).click(pause.x, pause.y);
  const after = await waitForVideoHandoffState(page, rootSelector, V1, true);
  return { before: state, after, clicked: true, pause };
}

async function startStoryVideoPlayback(page, mobile) {
  const selector = mobile ? ".journey-story__mobile-media-play" : ".journey-story__media-nav [aria-pressed]";
  const button = page.locator(selector);
  const before = await button.getAttribute("aria-pressed");
  await page.evaluate(() => {
    const video = document.querySelector('.journey-story__media .story-media-pages__video video');
    const probe = { events: [] };
    window.__qaPlaybackStart = probe;
    if (!(video instanceof HTMLVideoElement)) return;
    for (const type of ["play", "playing", "pause", "ended", "error", "waiting", "stalled"]) {
      video.addEventListener(type, (event) => {
        if (probe.events.length < 24) probe.events.push({ type, trusted: event.isTrusted,
          at: performance.now(), time: video.currentTime, readyState: video.readyState });
      });
    }
  });
  let activation = null;
  try {
    activation = before !== "true" ? await clickHandoffButton(page, selector) : null;
    const after = await waitForVideoHandoffState(page, STAGE, V1, false);
    return { before, after, activation, pressed: await button.getAttribute("aria-pressed"), failed: false };
  } catch (error) {
    const diagnostic = await page.evaluate((query) => {
      const video = document.querySelector('.journey-story__media .story-media-pages__video video');
      const control = document.querySelector(query);
      return { events: window.__qaPlaybackStart?.events ?? [],
        pressed: control?.getAttribute("aria-pressed") ?? null,
        disabled: control instanceof HTMLButtonElement ? control.disabled : null,
        video: video instanceof HTMLVideoElement ? {
          time: video.currentTime, duration: video.duration, paused: video.paused,
          ended: video.ended, readyState: video.readyState, networkState: video.networkState,
          errorCode: video.error?.code ?? null,
        } : null };
    }, selector);
    return { before, activation, pressed: await button.getAttribute("aria-pressed"), failed: true,
      reason: error instanceof Error ? error.message : String(error), diagnostic };
  }
}

async function clickHandoffButton(page, selector) {
  const button = page.locator(selector);
  const box = await button.boundingBox();
  if (!box || !await button.isEnabled()) throw new Error(`handoff button unavailable: ${selector}`);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const hit = await page.evaluate(({ query, x: atX, y: atY }) => {
    const button = document.querySelector(query);
    const target = document.elementFromPoint(atX, atY);
    return { hitButton: Boolean(button?.contains(target)),
      tag: target instanceof Element ? target.tagName : null,
      className: target instanceof Element ? String(target.className).slice(0, 80) : null };
  }, { query: selector, x, y });
  if (!hit.hitButton) throw new Error(`handoff button covered: ${selector}: ${JSON.stringify(hit)}`);
  await input(page).click(x, y);
  return { selector, input: input(page).kind, hit };
}

/** Reveal the desktop overlay with real pointer activity before Close. */
async function clickFullscreenClose(page) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("fullscreen viewport unavailable");
  await page.mouse.move(viewport.width - 40, 40);
  const selector = `${FULLSCREEN} .journey-story-fullscreen__close`;
  await page.locator(selector).waitFor({ state: "visible", timeout: 2_000 });
  return await clickHandoffButton(page, selector);
}

/** Prove that the paused frame in the screenshot is the decoded video frame. */
async function pausedVideoScreenPixels(page, rootSelector, diagnosticName = null) {
  const native = await readNativeControls(page, rootSelector).catch(() => null);
  const nativeChromeTop = native?.controls
    .filter((control) => !control.ignored)
    .reduce((top, control) => Math.min(top, control.box.top), Number.POSITIVE_INFINITY);
  const screenshotBuffer = await page.screenshot();
  const screenshot = screenshotBuffer.toString("base64");
  const result = await page.evaluate(async ({ selector, png, captureFrame, chromeTop }) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    if (!(video instanceof HTMLVideoElement) || !video.paused || video.readyState < 2) {
      return { failed: true, reason: "no paused decoded video" };
    }
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const screen = document.createElement("canvas");
    screen.width = 64; screen.height = 64;
    const screenContext = screen.getContext("2d", { willReadFrequently: true });
    const frame = document.createElement("canvas");
    frame.width = 64; frame.height = 64;
    const frameContext = frame.getContext("2d", { willReadFrequently: true });
    if (!screenContext || !frameContext) return { failed: true, reason: "canvas context unavailable" };
    frameContext.drawImage(video, 0, 0, 64, 64);
    const pixels = frameContext.getImageData(0, 0, 64, 64).data;
    const decodedFramePng = captureFrame ? frame.toDataURL("image/png").split(",")[1] : null;
    const asset = video.getAttribute("data-shared-media-id");
    let reference = window.__qaPausedFrameReference;
    if (!reference) {
      const signal = [];
      const spread = Array(16).fill(null);
      for (let y = 2; y < 62; y += 1) for (let x = 2; x < 62; x += 1) {
        const at = (y * 64 + x) * 4;
        const strength = Math.max(pixels[at], pixels[at + 1], pixels[at + 2]);
        if (strength <= 24) continue;
        const point = { x, y, strength, at };
        signal.push(point);
        const cell = Math.floor(y / 16) * 4 + Math.floor(x / 16);
        if (!spread[cell] || strength > spread[cell].strength) spread[cell] = point;
      }
      signal.sort((left, right) => right.strength - left.strength);
      const points = spread.filter(Boolean).sort((left, right) => right.strength - left.strength).slice(0, 12);
      for (const point of signal) {
        if (points.length >= 12) break;
        if (!points.some((selected) => selected.at === point.at)) points.push(point);
      }
      reference = { asset, pixels: new Uint8ClampedArray(pixels), signal: signal.map((point) => point.at),
        brightPixels: signal.length, cells: spread.flatMap((point, cell) => point ? [cell] : []),
        spreadCells: spread.filter(Boolean).length, points };
      window.__qaPausedFrameReference = reference;
    }
    const box = video.getBoundingClientRect();
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    const width = video.videoWidth * scale, height = video.videoHeight * scale;
    const left = box.left + (box.width - width) / 2, top = box.top + (box.height - height) / 2;
    const screenshotScaleX = image.naturalWidth / innerWidth;
    const screenshotScaleY = image.naturalHeight / innerHeight;
    const raster = document.createElement("canvas");
    raster.width = Math.max(1, Math.round(width * screenshotScaleX));
    raster.height = Math.max(1, Math.round(height * screenshotScaleY));
    const rasterContext = raster.getContext("2d");
    if (!rasterContext) return { failed: true, reason: "screen raster unavailable" };
    rasterContext.drawImage(video, 0, 0, raster.width, raster.height);
    frameContext.clearRect(0, 0, 64, 64);
    frameContext.drawImage(raster, 0, 0, 64, 64);
    const screenExpected = frameContext.getImageData(0, 0, 64, 64).data;
    // Compare the same 64x64 spatial footprint. Reading one screenshot pixel
    // against a downsampled decoded frame mistakes compositor scaling for a
    // different picture, especially on sparse star fields.
    screenContext.drawImage(image, left * screenshotScaleX, top * screenshotScaleY,
      width * screenshotScaleX, height * screenshotScaleY, 0, 0, 64, 64);
    const visiblePixels = screenContext.getImageData(0, 0, 64, 64).data;
    const spatialDirect = window.__qaSpatialFrameEvidence(pixels, visiblePixels);
    const spatialRaster = window.__qaSpatialFrameEvidence(screenExpected, visiblePixels);
    // Native controls are browser chrome composited over the decoded picture.
    // Exclude their observed accessibility bounds from both images before
    // asking whether the unobscured picture is the same frame.
    const unobscuredSource = new Uint8ClampedArray(pixels);
    const unobscuredRaster = new Uint8ClampedArray(screenExpected);
    const unobscuredVisible = new Uint8ClampedArray(visiblePixels);
    const maskedRows = [];
    if (Number.isFinite(chromeTop) && chromeTop > top && chromeTop < top + height) {
      for (let y = 0; y < 64; y += 1) {
        if (top + height * (y + 0.5) / 64 < chromeTop) continue;
        maskedRows.push(y);
        for (let x = 0; x < 64; x += 1) {
          const at = (y * 64 + x) * 4;
          for (const image of [unobscuredSource, unobscuredRaster, unobscuredVisible]) {
            image[at] = 0; image[at + 1] = 0; image[at + 2] = 0;
          }
        }
      }
    }
    const unobscuredSpatialDirect = window.__qaSpatialFrameEvidence(unobscuredSource, unobscuredVisible);
    const unobscuredSpatialRaster = window.__qaSpatialFrameEvidence(unobscuredRaster, unobscuredVisible);
    const visibleCells = new Set();
    for (let y = 2; y < 62; y += 1) for (let x = 2; x < 62; x += 1) {
      const at = (y * 64 + x) * 4;
      if (Math.max(visiblePixels[at], visiblePixels[at + 1], visiblePixels[at + 2]) > 24) {
        visibleCells.add(Math.floor(y / 16) * 4 + Math.floor(x / 16));
      }
    }
    const retainedCells = reference.cells.filter((cell) => visibleCells.has(cell)).length;
    const samples = reference.points.map(({ x: px, y: py, at }) => {
      const fx = (px + 0.5) / 64, fy = (py + 0.5) / 64;
      const x = left + width * fx, y = top + height * fy;
      const hit = document.elementFromPoint(x, y);
      const sx = Math.round(x * screenshotScaleX);
      const sy = Math.round(y * screenshotScaleY);
      const offscreen = sx < 0 || sy < 0 || sx >= image.naturalWidth || sy >= image.naturalHeight;
      const decoded = [pixels[at], pixels[at + 1], pixels[at + 2]];
      const expected = [screenExpected[at], screenExpected[at + 1], screenExpected[at + 2]];
      let visible = [0, 0, 0];
      let delta = expected.reduce((sum, channel) => sum + channel, 0) / 3;
      // Filtering can move a source texel by one 64px cell. Keep the nearest
      // matching light there; the bright-count and spread checks reject a
      // blank or covered picture even when a weak texel filters to black.
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const nx = px + dx, ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= 64 || ny >= 64) continue;
        const near = (ny * 64 + nx) * 4;
        const candidate = [visiblePixels[near], visiblePixels[near + 1], visiblePixels[near + 2]];
        if (Math.max(...candidate) <= 24) continue;
        const candidateDelta = candidate.reduce((sum, channel, index) =>
          sum + Math.abs(channel - expected[index]), 0) / 3;
        if (candidateDelta < delta) { delta = candidateDelta; visible = candidate; }
      }
      return { fx, fy, hitIsVideo: hit === video, offscreen, visible, decoded, expected,
        delta: Number(delta.toFixed(1)) };
    });
    const meanDelta = samples.reduce((sum, sample) => sum + sample.delta, 0) / samples.length;
    let retained = 0, signalDelta = 0;
    for (const at of reference.signal) {
      const expected = reference.pixels;
      if (Math.max(pixels[at], pixels[at + 1], pixels[at + 2]) > 24) retained += 1;
      signalDelta += (Math.abs(pixels[at] - expected[at])
        + Math.abs(pixels[at + 1] - expected[at + 1])
        + Math.abs(pixels[at + 2] - expected[at + 2])) / 3;
    }
    const retainedRatio = reference.signal.length ? retained / reference.signal.length : 0;
    const signalMeanDelta = reference.signal.length ? signalDelta / reference.signal.length : 255;
    const visibleBright = samples.filter((sample) => Math.max(...sample.visible) > 24).length;
    const picture = unobscuredSpatialDirect;
    // A sparse star can move by one raster cell under compositor scaling.
    // Compare the visible spatial pattern with the decoded frame and two wrong
    // arrangements measured from this same frame; also reject a blank or
    // heavily dimmed screen by its occupied cells and total light.
    const visibleFrameWrong = picture.aligned < 0.8 || picture.margin < 0.08
      || picture.visibleCells < Math.ceil(picture.sourceCells * 0.6)
      || picture.energyRatio < 0.5 || picture.energyRatio > 2;
    return { meanDelta: Number(meanDelta.toFixed(1)), samples,
      spatialDirect, spatialRaster,
      unobscuredSpatialDirect, unobscuredSpatialRaster, nativeChromeTop: chromeTop,
      maskedRows: maskedRows.length,
      decodedFramePng,
      brightPixels: reference.brightPixels, spreadCells: reference.spreadCells,
      retainedCells, visibleBright, retainedRatio: Number(retainedRatio.toFixed(2)),
      signalMeanDelta: Number(signalMeanDelta.toFixed(1)),
      visibleFrameWrong,
      failed: asset !== reference.asset || reference.brightPixels < 16 || reference.spreadCells < 3
        || samples.length < 8 || visibleFrameWrong
        || samples.some((sample) => !sample.hitIsVideo || sample.offscreen)
        || retainedRatio < 0.75 || signalMeanDelta > 20 };
  }, { selector: rootSelector, png: screenshot, captureFrame: Boolean(diagnosticName),
    chromeTop: Number.isFinite(nativeChromeTop) ? nativeChromeTop : null });
  if (diagnosticName) {
    await mkdir("artifacts/story-media", { recursive: true });
    await writeFile(`artifacts/story-media/${diagnosticName}-visible.png`, screenshotBuffer);
    if (result.decodedFramePng) {
      await writeFile(`artifacts/story-media/${diagnosticName}-decoded.png`,
        Buffer.from(result.decodedFramePng, "base64"));
    }
  }
  delete result.decodedFramePng;
  return result;
}

function gradePausedFrameIdentity(before, after) {
  if (!before.samples || before.samples.length < 8 || after.samples?.length !== before.samples.length) {
    return { failed: true, reason: "missing signal-bearing decoded frame samples" };
  }
  const pairs = before.samples.map((sample, index) => ({
    at: [sample.fx, sample.fy],
    delta: sample.decoded.reduce((sum, channel, component) =>
      sum + Math.abs(channel - after.samples[index].decoded[component]), 0) / 3,
  }));
  const meanDelta = pairs.length
    ? pairs.reduce((sum, pair) => sum + pair.delta, 0) / pairs.length : null;
  return { meanDelta, pairs, failed: before.failed || after.failed
    || pairs.length < 8 || meanDelta > 12 || after.retainedRatio < 0.75 || after.signalMeanDelta > 20 };
}

/**
 * Record the picture on screen while the expired Range is still withheld, i.e.
 * the last frame the viewer saw before the failure. Later held-frame checks
 * must show this same picture.
 */
async function capturePreErrorScreen(page, rootSelector) {
  const native = await readNativeControls(page, rootSelector).catch(() => null);
  const chromeTop = native?.controls
    .filter((control) => !control.ignored)
    .reduce((top, control) => Math.min(top, control.box.top), Number.POSITIVE_INFINITY);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const screenshot = (await page.screenshot()).toString("base64");
  return await page.evaluate(async ({ selector, png, controlsTop }) => {
    window.__qaPreErrorScreen = null;
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    const alert = document.querySelector(`${selector} .journey-story__media-state.is-over-media[role="alert"]`);
    if (!(video instanceof HTMLVideoElement) || video.hidden || !video.videoWidth || !video.videoHeight) {
      return { failed: true, reason: "no presented video before the Range failure" };
    }
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const box = video.getBoundingClientRect();
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    const width = video.videoWidth * scale, height = video.videoHeight * scale;
    const left = box.left + (box.width - width) / 2;
    const top = box.top + (box.height - height) / 2;
    const canvas = document.createElement("canvas");
    canvas.width = 64; canvas.height = 64;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return { failed: true, reason: "pre-error screen context unavailable" };
    const ratioX = image.naturalWidth / innerWidth, ratioY = image.naturalHeight / innerHeight;
    context.drawImage(image, left * ratioX, top * ratioY, width * ratioX, height * ratioY, 0, 0, 64, 64);
    const pixels = new Uint8ClampedArray(context.getImageData(0, 0, 64, 64).data);
    const chromeRows = [];
    if (Number.isFinite(controlsTop)) for (let y = 0; y < 64; y += 1) {
      if (top + height * (y + 0.5) / 64 >= controlsTop) chromeRows.push(y);
    }
    const signal = window.__qaSpatialFrameEvidence(pixels, pixels);
    window.__qaPreErrorScreen = { pixels, chromeRows };
    return { signal, chromeRows: chromeRows.length, seeking: video.seeking, alertShown: Boolean(alert),
      failed: Boolean(alert) || Boolean(video.error) || signal.sourceCells < 3 || signal.sourceEnergy < 500 || chromeRows.length > 24 };
  }, { selector: rootSelector, png: screenshot,
    controlsTop: Number.isFinite(chromeTop) ? chromeTop : null });
}

/** The retained page canvas must actually be the paused frame on screen. */
async function heldRenewalFramePixels(page, rootSelector,
  { videoHidden = true, heldFrame = null } = {}) {
  const screenshot = (await page.screenshot()).toString("base64");
  return await page.evaluate(async ({ selector, png, expectedHidden, heldMode }) => {
    const compareHeld = heldMode !== null;
    const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const pageNode = stage?.querySelector('[data-media-page="current"]');
    const canvas = pageNode?.querySelector("canvas");
    const video = stage?.querySelector(".story-media-pages__video video");
    const reference = window.__qaPausedFrameReference;
    const source = expectedHidden ? canvas : video;
    const sourceWidth = source instanceof HTMLVideoElement ? source.videoWidth : source?.width;
    const sourceHeight = source instanceof HTMLVideoElement ? source.videoHeight : source?.height;
    if (!(source instanceof HTMLCanvasElement || source instanceof HTMLVideoElement)
      || !sourceWidth || !sourceHeight || !(video instanceof HTMLVideoElement) || !reference?.pixels) {
      return { failed: true, reason: "renewal has no retained decoded frame" };
    }
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const box = source.getBoundingClientRect();
    const scale = Math.min(box.width / sourceWidth, box.height / sourceHeight);
    const width = sourceWidth * scale, height = sourceHeight * scale;
    const left = box.left + (box.width - width) / 2;
    const top = box.top + (box.height - height) / 2;
    const referenceCanvas = document.createElement("canvas");
    referenceCanvas.width = 64; referenceCanvas.height = 64;
    const visible = document.createElement("canvas");
    visible.width = 64; visible.height = 64;
    const sourceContext = referenceCanvas.getContext("2d", { willReadFrequently: true });
    const visibleContext = visible.getContext("2d", { willReadFrequently: true });
    if (!sourceContext || !visibleContext) return { failed: true, reason: "renewal pixel context unavailable" };
    sourceContext.drawImage(source, 0, 0, 64, 64);
    const heldPixels = sourceContext.getImageData(0, 0, 64, 64).data;
    const heldSignal = window.__qaSpatialFrameEvidence(heldPixels, heldPixels);
    const ratioX = image.naturalWidth / innerWidth, ratioY = image.naturalHeight / innerHeight;
    visibleContext.drawImage(image, left * ratioX, top * ratioY, width * ratioX, height * ratioY,
      0, 0, 64, 64);
    const frame = window.__qaSpatialFrameEvidence(reference.pixels,
      sourceContext.getImageData(0, 0, 64, 64).data);
    // A native drag can decode later cached frames before the expired Range
    // fails. In that case the last actually painted frame, rather than the
    // picture from before the drag, is the continuity reference: "match"
    // compares this screen with the screen captured before the Range 403.
    const preError = heldMode === "match" ? window.__qaPreErrorScreen : null;
    if (heldMode === "match" && !preError?.pixels) return { failed: true, reason: "no pre-error screen anchor" };
    const screenReference = new Uint8ClampedArray(compareHeld ? heldPixels : reference.pixels);
    const screenPixels = visibleContext.getImageData(0, 0, 64, 64).data;
    const notice = document.querySelector(`${selector} .journey-story__media-state.is-over-media[role="alert"]`);
    const noticeBox = notice?.getBoundingClientRect();
    let maskedRows = 0;
    if (noticeBox) for (let y = 0; y < 64; y += 1) {
      const sampleY = top + height * (y + 0.5) / 64;
      if (sampleY < noticeBox.top || sampleY > noticeBox.bottom) continue;
      maskedRows += 1;
      for (let x = 0; x < 64; x += 1) {
        const at = (y * 64 + x) * 4;
        for (const pixels of [screenReference, screenPixels]) {
          pixels[at] = 0; pixels[at + 1] = 0; pixels[at + 2] = 0;
        }
      }
    }
    // Floored light from a canvas bitmap (at most 960 px) is not comparable
    // with floored light from a screenshot: the same paused frame measures
    // about 2.4x brighter sampled from the held canvas than from its video.
    // Against a held bitmap, compare all light so sampling cannot hide or
    // invent the picture; the video reference keeps the floored comparison.
    const screen = window.__qaSpatialFrameEvidence(screenReference, screenPixels, compareHeld ? 0 : 12);
    // Both sides are screenshots sampled the same way, so the floored light
    // applies. Rows under the current notice or the pre-error native controls
    // are removed from both.
    let preErrorScreen = null;
    if (preError) {
      const before = new Uint8ClampedArray(preError.pixels), after = new Uint8ClampedArray(screenPixels);
      for (let y = 0; y < 64; y += 1) {
        const sampleY = top + height * (y + 0.5) / 64;
        const covered = (noticeBox && sampleY >= noticeBox.top && sampleY <= noticeBox.bottom)
          || preError.chromeRows.includes(y);
        if (!covered) continue;
        for (let x = 0; x < 64; x += 1) {
          const at = (y * 64 + x) * 4;
          for (const pixels of [before, after]) { pixels[at] = 0; pixels[at + 1] = 0; pixels[at + 2] = 0; }
        }
      }
      preErrorScreen = window.__qaSpatialFrameEvidence(before, after);
    }
    const hit = document.elementFromPoint(left + width / 2, top + height * 0.7);
    const wrong = (quality) => quality.aligned < 0.8 || quality.margin < 0.08
      || quality.visibleCells < Math.ceil(quality.sourceCells * 0.6)
      || quality.energyRatio < 0.5 || quality.energyRatio > 2;
    return {
      frame, screen, heldSignal, preErrorScreen, maskedRows, currentId: pageNode?.getAttribute("data-media-page-id") ?? null,
      currentReady: pageNode?.getAttribute("data-media-page-ready") ?? null,
      videoHidden: video.hidden, videoSrc: video.getAttribute("src"),
      hitIsSource: hit === source, hitTag: hit instanceof Element ? hit.tagName : null,
      // The canvas bitmap is diagnostic; CSS/compositor treatment determines
      // the frame the viewer actually sees. Keep the screenshot and hit tests
      // as the acceptance signal for a held renewal.
      failed: wrong(screen) || (compareHeld && (heldSignal.sourceCells < 3 || heldSignal.sourceEnergy < 500))
        || (preErrorScreen !== null && wrong(preErrorScreen))
        || maskedRows > 24 || hit !== source
        || pageNode?.getAttribute("data-media-page-ready") !== (expectedHidden ? "false" : "true")
        || video.hidden !== expectedHidden,
    };
  }, { selector: rootSelector, png: screenshot,
    expectedHidden: videoHidden, heldMode: heldFrame });
}

/** A stamped compositor frame must match the exact observed clone bitmap. */
async function activeCloneScreenPixels(page, assetId, {
  action, stationary = false, artifact, gradeAfterDetach = false,
} = {}) {
  const capture = await beginCloneScreenCapture(page, assetId, { stationary, artifact });
  try {
    await action();
    const evidence = await capture.frame();
    const { png, ...diagnostic } = evidence;
    if (evidence.failed) return { ...diagnostic, reason: "no unambiguous in-flight clone paint witness" };
    if (gradeAfterDetach) {
      // Regression for the original race: grade the retained frame only after
      // ordinary cleanup, without delaying or pausing the real animation.
      await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
        .waitFor({ state: "detached", timeout: 5_000 });
      diagnostic.gradedAfterDetach = await page.evaluate(() => !window.__qaCloneScreen.clone.isConnected);
      if (!diagnostic.gradedAfterDetach) return { ...diagnostic, failed: true };
    }
    const scoredPixels = await page.evaluate(async ({ screenshot, observation }) => {
      const clone = window.__qaCloneScreen.bitmap;
      const probe = { boxes: [observation.box] };
      const image = new Image();
      image.src = `data:image/png;base64,${screenshot}`;
      await image.decode();
      const screen = document.createElement("canvas");
      screen.width = 64; screen.height = 64;
      const screenContext = screen.getContext("2d", { willReadFrequently: true });
      const frame = document.createElement("canvas");
      frame.width = 64; frame.height = 64;
      const frameContext = frame.getContext("2d", { willReadFrequently: true });
      if (!screenContext || !frameContext) return { failed: true, reason: "canvas context unavailable" };
      frameContext.drawImage(clone, 0, 0, 64, 64);
      const pixels = frameContext.getImageData(0, 0, 64, 64).data;
      const bright = [];
      const spread = Array(16).fill(null);
      for (let y = 2; y < 62; y += 1) for (let x = 2; x < 62; x += 1) {
        const at = (y * 64 + x) * 4;
        const strength = Math.max(pixels[at], pixels[at + 1], pixels[at + 2]);
        if (strength <= 24) continue;
        const point = { x, y, strength };
        bright.push(point);
        const cell = Math.floor(y / 16) * 4 + Math.floor(x / 16);
        if (!spread[cell] || strength > spread[cell].strength) spread[cell] = point;
      }
      bright.sort((left, right) => right.strength - left.strength);
      const points = spread.filter(Boolean).sort((left, right) => right.strength - left.strength).slice(0, 12);
      if (points.length < 8) {
        for (const point of bright) {
          if (points.some((selected) => selected.x === point.x && selected.y === point.y)) continue;
          points.push(point);
          if (points.length === 12) break;
        }
      }
      const spreadCells = spread.filter(Boolean).length;
      if (bright.length < 16 || spreadCells < 3 || points.length < 8 || !probe.boxes.length) {
        return { failed: true, reason: "clone has too little visible image signal or no geometry samples",
          brightPixels: bright.length, spreadCells, boxes: probe.boxes.length };
      }
      const screenshotScaleX = image.naturalWidth / observation.viewport.width;
      const screenshotScaleY = image.naturalHeight / observation.viewport.height;
      const raster = document.createElement("canvas");
      const rasterContext = raster.getContext("2d");
      if (!rasterContext) return { failed: true, reason: "clone screen raster unavailable" };
      const candidate = (box, sourceImage = image) => {
        // Match the screenshot's sampling chain, including fractional device
        // placement. clone→64 skips the compositor's displayed-size raster and
        // can alias this sparse star field into a different spatial pattern.
        // Both references use this ONE stamped box, never a fitted candidate.
        raster.width = image.naturalWidth;
        raster.height = image.naturalHeight;
        rasterContext.drawImage(clone, box.x * screenshotScaleX, box.y * screenshotScaleY,
          box.width * screenshotScaleX, box.height * screenshotScaleY);
        frameContext.clearRect(0, 0, 64, 64);
        frameContext.drawImage(raster, box.x * screenshotScaleX, box.y * screenshotScaleY,
          box.width * screenshotScaleX, box.height * screenshotScaleY, 0, 0, 64, 64);
        const expectedPixels = frameContext.getImageData(0, 0, 64, 64).data;
        screenContext.clearRect(0, 0, 64, 64);
        screenContext.drawImage(sourceImage, box.x * screenshotScaleX, box.y * screenshotScaleY,
          box.width * screenshotScaleX, box.height * screenshotScaleY, 0, 0, 64, 64);
        const visiblePixels = screenContext.getImageData(0, 0, 64, 64).data;
        const spatialDirect = window.__qaSpatialFrameEvidence(pixels, visiblePixels);
        const spatialRaster = window.__qaSpatialFrameEvidence(expectedPixels, visiblePixels);
        const visibleCells = new Set();
        for (let y = 2; y < 62; y += 1) for (let x = 2; x < 62; x += 1) {
          const at = (y * 64 + x) * 4;
          if (Math.max(visiblePixels[at], visiblePixels[at + 1], visiblePixels[at + 2]) > 24) {
            visibleCells.add(Math.floor(y / 16) * 4 + Math.floor(x / 16));
          }
        }
        const samples = points.map(({ x, y, strength }) => {
          const sx = Math.round((box.x + box.width * (x + 0.5) / 64) * screenshotScaleX);
          const sy = Math.round((box.y + box.height * (y + 0.5) / 64) * screenshotScaleY);
          if (sx < 0 || sy < 0 || sx >= image.naturalWidth || sy >= image.naturalHeight) {
            return { x, y, strength, offscreen: true, delta: 255 };
          }
          const offset = (y * 64 + x) * 4;
          const expectedRgb = [expectedPixels[offset], expectedPixels[offset + 1], expectedPixels[offset + 2]];
          let visibleRgb = [0, 0, 0];
          let delta = expectedRgb.reduce((sum, channel) => sum + channel, 0) / 3;
          // The moving clone crosses fractional device pixels. Resample its
          // screenshot footprint before matching local bright texels instead
          // of comparing a raw screen pixel with a downsampled canvas texel.
          for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= 64 || ny >= 64) continue;
            const near = (ny * 64 + nx) * 4;
            const rgb = [visiblePixels[near], visiblePixels[near + 1], visiblePixels[near + 2]];
            if (Math.max(...rgb) <= 24) continue;
            const nearDelta = expectedRgb.reduce((sum, channel, index) =>
              sum + Math.abs(channel - rgb[index]), 0) / 3;
            if (nearDelta < delta) { delta = nearDelta; visibleRgb = rgb; }
          }
          return { x, y, strength, expectedRgb, visibleRgb,
            delta: Number(delta.toFixed(1)) };
        });
        const retainedCells = spread.reduce((count, entry, cell) =>
          count + Number(Boolean(entry) && visibleCells.has(cell)), 0);
        const visibleBright = samples.filter((sample) =>
          sample.visibleRgb && Math.max(...sample.visibleRgb) > 24).length;
        const meanDelta = samples.reduce((sum, sample) => sum + sample.delta, 0) / samples.length;
        const picture = spatialRaster;
        const visibleFrameWrong = picture.aligned < 0.8 || picture.margin < 0.08
          || picture.visibleCells < Math.ceil(picture.sourceCells * 0.6)
          || picture.energyRatio < 0.25 || picture.energyRatio > 2;
        return { box, samples, retainedCells, visibleBright, meanDelta,
          spatialDirect, spatialRaster, visibleFrameWrong,
          failed: samples.some((sample) => sample.offscreen)
            || retainedCells < Math.ceil(spreadCells * 0.6)
            || visibleBright < Math.ceil(samples.length * 0.6) || visibleFrameWrong };
      };
      // The image itself identifies this exact layout observation. Do not search
      // later geometry or a settled destination for a more flattering match.
      const candidateBoxes = [observation.box];
      const scored = candidateBoxes.map((box) => candidate(box)).sort((left, right) => left.meanDelta - right.meanDelta);
      const matching = scored[0];
      const expectedPng = frame.toDataURL("image/png").split(",")[1];
      const visiblePng = screen.toDataURL("image/png").split(",")[1];
      const spatialCandidates = [...scored].sort((left, right) =>
        right.spatialDirect.margin - left.spatialDirect.margin);
      // Negative controls use the very same scorer: a stamped blank or wrong
      // picture must not become acceptable merely because its witness is valid.
      const same = document.createElement("canvas");
      same.width = image.naturalWidth; same.height = image.naturalHeight;
      const sameContext = same.getContext("2d");
      if (!sameContext) return { failed: true, reason: "positive-control canvas unavailable" };
      sameContext.drawImage(clone, observation.box.x * screenshotScaleX, observation.box.y * screenshotScaleY,
        observation.box.width * screenshotScaleX, observation.box.height * screenshotScaleY);
      const positiveControl = candidate(observation.box, same);
      const blank = document.createElement("canvas");
      blank.width = image.naturalWidth; blank.height = image.naturalHeight;
      const wrong = document.createElement("canvas");
      wrong.width = blank.width; wrong.height = blank.height;
      const wrongContext = wrong.getContext("2d");
      if (!wrongContext) return { failed: true, reason: "negative-control canvas unavailable" };
      const box = observation.box;
      wrongContext.translate(box.x + box.width / 2, box.y + box.height / 2);
      wrongContext.rotate(Math.PI / 2);
      wrongContext.drawImage(clone, -box.height / 2, -box.width / 2, box.height, box.width);
      const negativeControls = { blankRejected: candidate(box, blank).failed,
        wrongFrameRejected: candidate(box, wrong).failed };
      return { candidateBoxes: candidateBoxes.length, brightPixels: bright.length,
        spreadCells, retainedCells: matching.retainedCells, visibleBright: matching.visibleBright,
        meanDelta: Number(matching.meanDelta.toFixed(1)), bestBox: matching.box,
        spatialDirect: matching.spatialDirect, spatialRaster: matching.spatialRaster,
        bestSpatial: spatialCandidates[0]
          ? { box: spatialCandidates[0].box, direct: spatialCandidates[0].spatialDirect,
            raster: spatialCandidates[0].spatialRaster } : null,
        samples: matching.samples,
        comparison: "same-displayed-raster-and-fractional-crop",
        positiveControl: { sameFrameAccepted: !positiveControl.failed,
          direct: positiveControl.spatialDirect, raster: positiveControl.spatialRaster },
        negativeControls, expectedPng, visiblePng,
        failed: matching.failed || positiveControl.failed
          || !negativeControls.blankRejected || !negativeControls.wrongFrameRejected };
    }, { screenshot: png, observation: evidence.observation });
    const { expectedPng, visiblePng, ...screenPixels } = scoredPixels;
    const result = { ...diagnostic, ...screenPixels, observedAt: evidence.observation.at,
      receivedAt: evidence.selected.receivedAt };
    if (artifact) {
      const path = `artifacts/story-media/${artifact}`;
      if (expectedPng) await writeFile(`${path}-expected-64.png`, Buffer.from(expectedPng, "base64"));
      if (visiblePng) await writeFile(`${path}-visible-64.png`, Buffer.from(visiblePng, "base64"));
      await writeFile(`${path}-clone-screen.json`, JSON.stringify(result, null, 2));
    }
    return result;
  } finally {
    await capture.dispose();
    await page.evaluate(() => { delete window.__qaCloneScreen; }).catch(() => {});
  }
}

/** A compositor callback after handoff proves the playing destination presented a real frame. */
async function awaitPresentedVideoFrame(page, rootSelector) {
  return await page.evaluate((selector) => new Promise((resolve) => {
    const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
    if (!(video instanceof HTMLVideoElement) || !video.requestVideoFrameCallback) {
      resolve({ failed: true, reason: "no video frame callback" }); return;
    }
    const timeout = window.setTimeout(() => resolve({ failed: true, reason: "no presented frame within 2s" }), 2_000);
    video.requestVideoFrameCallback((at, frame) => {
      window.clearTimeout(timeout);
      resolve({ at, mediaTime: frame.mediaTime, presentedFrames: frame.presentedFrames,
        currentTime: video.currentTime, paused: video.paused, readyState: video.readyState,
        failed: video.paused || frame.presentedFrames < 1 || Math.abs(video.currentTime - frame.mediaTime) > 0.25 });
    });
  }), rootSelector);
}

/** The return input must actually reach the video, not a stale fullscreen layer. */
async function clickReturnedVideo(page) {
  const point = await presentedVideoPoint(page, STAGE);
  const expectedPointerType = input(page).kind;
  await page.evaluate(() => {
    window.__qaReturnHit = [];
    document.addEventListener("pointerdown", (event) => {
      window.__qaReturnHit.push({ trusted: event.isTrusted, pointerType: event.pointerType,
        target: event.target instanceof HTMLVideoElement ? "video" : event.target?.tagName ?? null,
        asset: event.target instanceof HTMLVideoElement ? event.target.getAttribute("data-shared-media-id") : null });
    }, { capture: true, once: true });
  });
  await input(page).click(point.x, point.y);
  const events = await page.evaluate(() => window.__qaReturnHit);
  const after = await currentAsset(page, STAGE);
  return { point, events, after, expectedPointerType,
    failed: !point.hitIsVideo || events.length !== 1 || !events[0].trusted
      || events[0].pointerType !== expectedPointerType
      || events[0].target !== "video" || events[0].asset !== V1
      || after.id !== V1 || after.presentation !== "settled" };
}

try {
  // A held video's representative frame is a canvas. A DOM clone of that
  // canvas has an empty drawing buffer, so the shared-element handoff must
  // snapshot its pixels before hiding the source.
  {
    const session = await createStoryPage({ mobile: false });
    const name = "story-canvas-shared-element-snapshot";
    try {
      const evidence = await session.page.evaluate(async () => {
        const { runSharedElementMorph } = await import("/src/motion/primitives/sharedElement.ts");
        const source = document.createElement("canvas");
        source.width = 120;
        source.height = 80;
        Object.assign(source.style, {
          position: "fixed", left: "40px", top: "30px", width: "200px", height: "120px",
          objectFit: "contain", zIndex: "1000",
        });
        const context = source.getContext("2d");
        if (!context) return { failed: true, reason: "source context unavailable" };
        context.fillStyle = "rgb(230, 40, 20)";
        context.fillRect(0, 0, 60, 80);
        context.fillStyle = "rgb(20, 70, 220)";
        context.fillRect(60, 0, 60, 80);
        document.body.appendChild(source);
        const cancel = runSharedElementMorph({ source, resolveTarget: () => null,
          isTargetCurrent: () => true, update: () => undefined,
          name: "qa-canvas-bitmap", readinessTimeoutMs: 1_000 });
        try {
          const clone = document.querySelector('[data-shared-element-clone="qa-canvas-bitmap"]');
          const pixels = clone instanceof HTMLCanvasElement
            ? clone.getContext("2d")?.getImageData(0, 0, clone.width, clone.height) : null;
          const sample = (x) => pixels
            ? [...pixels.data.slice((40 * clone.width + x) * 4, (40 * clone.width + x) * 4 + 4)] : null;
          const bounds = clone?.getBoundingClientRect();
          return { cloneIsCanvas: clone instanceof HTMLCanvasElement,
            dimensions: clone instanceof HTMLCanvasElement ? [clone.width, clone.height] : null,
            left: sample(30), right: sample(90),
            bounds: bounds ? { x: bounds.x, width: bounds.width } : null };
        } finally {
          cancel();
          source.remove();
        }
      });
      record({ name, claim: "a canvas media source hands its painted bitmap and contained picture bounds to the shared-element clone",
        ...evidence, failed: !evidence.cloneIsCanvas
          || evidence.dimensions?.[0] !== 120 || evidence.dimensions?.[1] !== 80
          || evidence.left?.[0] !== 230 || evidence.left?.[1] !== 40
          || evidence.right?.[1] !== 70 || evidence.right?.[2] !== 220
          || Math.abs((evidence.bounds?.x ?? 0) - 50) > 1
          || Math.abs((evidence.bounds?.width ?? 0) - 180) > 1
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0 });
    } catch (error) {
      record({ name, error: error instanceof Error ? error.message : String(error), failed: true });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A. Real input on the presented video reaches its own transport.
  // ---------------------------------------------------------------------
  for (const surface of [
    { label: "inline", root: STAGE, enterFullscreen: false },
    { label: "immersive", root: FULLSCREEN, enterFullscreen: true },
  ]) {
    const session = await createStoryPage({ mobile: false });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      // Reach the video the way a viewer does: click the photograph's right
      // half. Photo click navigation is unchanged by this fix.
      await startSampler(page, STAGE);
      const photo = await photoClickPoint(page, STAGE, 1);
      await input(page).click(photo.x, photo.y);
      await waitForSettledAsset(page, V1);
      const toVideoFrames = await stopSamplerFrames(page);

      if (surface.enterFullscreen) {
        await page.getByRole("button", { name: "全屏查看媒体", exact: true }).click();
        await page.locator(FULLSCREEN).waitFor({ state: "visible", timeout: 10_000 });
        await waitForSettledAsset(page, V1, FULLSCREEN);
      }

      const before = await currentAsset(page, surface.root);
      const controls = await nativeControls(page, surface.root);
      const point = await presentedVideoPoint(page, surface.root, { controlsTop: controlChromeTop(controls) });
      const idle = await samplePlayback(page, surface.root, { samples: 2, everyMs: 120 });
      await input(page).click(point.x, point.y);
      const playback = await samplePlayback(page, surface.root);
      const after = await currentAsset(page, surface.root);

      const clickFailed = before.kind !== "video" || before.hitSurfaces !== 0
        || !point.hitIsVideo || !point.controls
        || after.id !== before.id || after.id !== V1 || after.presentation !== "settled"
        || idle.paused !== true
        || playback.paused !== false || !playback.advanced || !playback.monotonic
        || session.consoleErrors.length > 0 || session.pageErrors.length > 0;
      record({
        name: `story-${surface.label}-video-picture-click-plays`,
        claim: "a real mouse click on the presented video's contained picture starts its own transport and never navigates",
        before, after, point, idle, playback,
        handoffToVideo: gradeContinuity(toVideoFrames, { allowedAssets: [I1, V1] }),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: clickFailed,
      });

      // Acceptance 2: every control the transport actually provides -- each one
      // resolved from the browser by its own accessible name, not guessed from
      // a bottom inset -- is on screen and hit-tests to the transport, and a
      // real click on its play entry toggles that transport without navigating.
      const entry = playEntry(controls);
      const unreachable = unreachableControls(controls);
      const controlBefore = await samplePlayback(page, surface.root, { samples: 1, everyMs: 0 });
      if (entry) await input(page).click(entry.x, entry.y);
      const controlAfter = await samplePlayback(page, surface.root, { samples: 2, everyMs: 150 });
      const controlState = await currentAsset(page, surface.root);
      const stillPresented = await page.locator(surface.root).isVisible();
      record({
        name: `story-${surface.label}-video-native-controls-reachable`,
        claim: "every native control this transport provides is on screen and hit-tests to the video itself -- intercepted by no navigation surface -- and a real click on its own play entry toggles the transport without navigating or dismissing the surface",
        controls, panel: controls.panel, entry, unreachable,
        controlBefore, controlAfter, controlState, stillPresented,
        failed: !entry || unreachable.length > 0 || !stillPresented
          || controlAfter.paused === controlBefore.paused
          || controlState.id !== V1 || controlState.kind !== "video"
          || controlState.presentation !== "settled" || controlState.hitSurfaces !== 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A (continued). Video navigation uses the visible step controls; its
  // native picture and controls keep their own pointer input.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      const toVideo = await navigateByGesture(page, STAGE, 1, V1);
      const afterFirstSwipe = await currentAsset(page);

      await startSampler(page, STAGE);
      // V1 -> V2 is the video<->video class: one transport, two sources.
      const offVideo = await navigateByVideoButton(page, STAGE, 1, V2);
      const buttonFrames = await stopSamplerFrames(page);
      const afterVideoStep = await currentAsset(page);
      const playbackAfterStep = await samplePlayback(page, STAGE, { samples: 2, everyMs: 120 });

      // Back onto the first video, then advertise-driven keyboard navigation.
      const backToVideo = await navigateByVideoButton(page, STAGE, -1, V1);
      const stageRole = await page.evaluate((selector) => {
        const pages = document.querySelector(selector).querySelector("[data-story-media-pages]");
        pages.focus();
        return {
          tabIndex: pages.tabIndex,
          keyshortcuts: pages.getAttribute("aria-keyshortcuts"),
          focused: document.activeElement === pages,
        };
      }, STAGE);
      await page.keyboard.press("ArrowRight");
      const keyboardSettled = await waitForSettledAsset(page, V2).then(() => true, () => false);
      const afterKeyboard = keyboardSettled ? await currentAsset(page) : await stageDiagnostic(page, STAGE);

      record({
        name: "story-video-navigation-preserved",
        claim: "the visible video step button reaches the second, differently shaped video exactly once without starting playback, the previous button returns, and the stage's advertised arrow keys still navigate",
        toVideo, offVideo, backToVideo,
        afterFirstSwipe, afterVideoStep, playbackAfterStep, stageRole, keyboardSettled, afterKeyboard,
        handoff: gradeContinuity(buttonFrames, { allowedAssets: [V1, V2] }),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !toVideo.ok || !offVideo.ok || !backToVideo.ok || !keyboardSettled
          || afterFirstSwipe.id !== V1 || afterVideoStep.id !== V2
          || playbackAfterStep.paused !== true
          || stageRole.tabIndex !== 0 || !stageRole.focused
          || stageRole.keyshortcuts !== "ArrowLeft ArrowRight"
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A (continued). The photograph contract is unchanged: click halves still
  // navigate, and a click outside the contained picture still closes.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      const photoState = await currentAsset(page);
      const halves = await photoClickPoint(page, STAGE, 1);
      await input(page).click(halves.x, halves.y);
      await waitForSettledAsset(page, V1);
      const afterHalfClick = await currentAsset(page);
      record({
        name: "story-photo-click-navigation-preserved",
        claim: "the photograph's stationary click surface still exists and its halves still navigate",
        photoState, afterHalfClick,
        failed: photoState.kind !== "image" || photoState.hitSurfaces !== 1 || afterHalfClick.id !== V1
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A (engine). #530: a swipe released past the commit threshold has already
  // chosen its target. Interrupting its settle -- a real viewport resize, or a
  // window blur dispatched while the stage itself reports `settling` -- must
  // land on that target instead of springing back to the starting picture.
  // ---------------------------------------------------------------------
  for (const variant of ["resize", "blur"]) {
    const session = await createStoryPage({ mobile: false });
    const name = `story-interrupted-settle-commits-${variant}`;
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      await waitForReadablePage(page, STAGE, V1);
      const run = await swipeThenInterruptSettle(page, STAGE, 1, variant);
      const committed = await waitForSettledAsset(page, V1).then(() => true, () => false);
      const settled = committed ? await currentAsset(page) : await stageDiagnostic(page, STAGE);
      const cancels = (await gestureTraceSince(page, run.since)).filter((entry) => entry.type === "pointercancel");
      record({ name,
        claim: "a real swipe released past the commit threshold and interrupted by a window " + variant + " on a frame where the stage still reports settling with the starting picture current lands on the target the release chose, rather than discarding that navigation and springing back",
        run, committed, settled, cancels,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: run.interrupted?.presentation !== "settling" || run.interrupted?.current !== I1
          || !committed || settled.id !== V1 || cancels.length > 0
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A (engine). #522: neither Story media surface lets a prior selection turn
  // a real swipe into native drag-and-drop. The surface's computed refusal is
  // graded together with the stream itself: no dragstart, no pointercancel,
  // and the swipe still commits.
  // ---------------------------------------------------------------------
  for (const surface of [
    { label: "inline", root: STAGE, container: ".journey-story__media", fullscreen: false },
    { label: "immersive", root: FULLSCREEN, container: ".journey-story-fullscreen", fullscreen: true },
  ]) {
    const session = await createStoryPage({ mobile: false });
    const name = `story-${surface.label}-surface-refuses-native-drag`;
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      if (surface.fullscreen) {
        await page.getByRole("button", { name: "全屏查看媒体", exact: true }).click();
        await page.locator(FULLSCREEN).waitFor({ state: "visible", timeout: 10_000 });
        await waitForSettledAsset(page, I1, FULLSCREEN);
        await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
          .waitFor({ state: "detached", timeout: 5_000 });
      }
      await waitForReadablePage(page, surface.root, V1);
      const style = await coverSurfaceWithSelection(page, surface.container);
      const since = await pageClock(page);
      const step = await navigateByGesture(page, surface.root, 1, V1);
      const grade = gradeNativeDragRefusal(style, await gestureTraceSince(page, since));
      record({ name,
        claim: "with a prior selection covering the surface, a real mouse swipe on it is never promoted into native drag-and-drop or cancelled, and still commits; the surface itself computes user-select and -webkit-user-drag to none",
        step, ...grade, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: grade.failed || !step.ok || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }
  {
    const name = "atlas-time-scrubber-refuses-native-drag";
    try {
      record({ name,
        claim: "with a prior selection covering the time scrubber, a real mouse scrub across its track produces no selectstart, dragstart or pointercancel, follows the pointer and seeks to the release point; the track computes user-select and -webkit-user-drag to none",
        ...await scrubberDragRefusal() });
    } catch (error) {
      record({ name, error: error instanceof Error ? error.message : String(error), failed: true });
    }
  }

  // ---------------------------------------------------------------------
  // A (engine). Native control geometry is browser-owned. A swipe on the video
  // stays native even when it starts above the usual control strip; an edge
  // gesture owned by Story still navigates from the same presented video.
  // ---------------------------------------------------------------------
  for (const profile of [
    { label: "desktop", mobile: false },
    { label: "phone-portrait", mobile: true, viewport: { width: 390, height: 844 } },
  ]) {
    const session = await createStoryPage({ mobile: profile.mobile, viewport: profile.viewport });
    const name = `story-video-native-pointer-and-edge-swipe-${profile.label}`;
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      const toVideo = await navigateByGesture(page, STAGE, 1, V1);
      const live = await waitForPresentedLiveVideo(page, STAGE, V1);
      const chromeTop = controlChromeTop(await nativeControls(page, STAGE));
      const clickPoint = await presentedVideoPoint(page, STAGE, { fraction: 0.4, controlsTop: chromeTop });
      await input(page).click(clickPoint.x, clickPoint.y);
      await nextFrame(page);
      await nextFrame(page);
      const afterClick = await currentAsset(page);
      const requestedAfterClick = (await stageDiagnostic(page, STAGE)).requested;
      await waitForReadablePage(page, STAGE, V2);
      const pictureSwipePoint = await presentedVideoPoint(page, STAGE, { fraction: 0.4, controlsTop: chromeTop });
      const pictureSwipe = await swipeFromPoint(page, pictureSwipePoint.x, pictureSwipePoint.y,
        -Math.min(320, Math.max(120, pictureSwipePoint.width * 0.45)));
      await nextFrame(page);
      const afterPictureSwipe = await currentAsset(page);
      const requestedAfterPictureSwipe = (await stageDiagnostic(page, STAGE)).requested;
      const edgePoint = await videoStageEdgePoint(page, STAGE);
      const since = await pageClock(page);
      const edgeSwipe = await swipeFromPoint(page, edgePoint.x, edgePoint.y,
        -Math.min(320, Math.max(120, (edgePoint.videoBox.right - edgePoint.videoBox.left) * 0.45)));
      const navigated = await waitForSettledAsset(page, V2).then(() => true, () => false);
      const trace = await gestureTraceSince(page, since);
      const start = trace.find((entry) => entry.type === "pointerdown") ?? null;
      const settled = navigated ? await currentAsset(page) : await stageDiagnostic(page, STAGE);
      record({ name,
        claim: "real clicks and long swipes starting on the native video never request Story navigation; an edge swipe outside the video still reaches the next media",
        toVideo, live, clickPoint, afterClick, requestedAfterClick,
        pictureSwipePoint, pictureSwipe, afterPictureSwipe, requestedAfterPictureSwipe,
        edgePoint, edgeSwipe, start, navigated, settled,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !toVideo.ok || !live || !clickPoint.hitIsVideo
          || afterClick.id !== V1 || afterClick.presentation !== "settled" || requestedAfterClick !== null
          || !pictureSwipePoint.hitIsVideo || afterPictureSwipe.id !== V1
          || afterPictureSwipe.presentation !== "settled" || requestedAfterPictureSwipe !== null
          || !start || start.tag === "VIDEO" || !navigated || settled.id !== V2
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // A mouse release outside the stage cannot reach its pointerup handler
  // before horizontal lock. This still matters for a stage-owned edge swipe;
  // autoplay after that release must advance rather than keeping Story held.
  {
    const session = await createStoryPage({ mobile: false });
    const name = "story-video-edge-prelock-exit-releases-hold";
    const progress = {};
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.88 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      const edge = await videoStageEdgePoint(page, STAGE, { fraction: 0.005 });
      progress.edge = { ...edge, outsideY: edge.stageBox.top - 3,
        travel: edge.y - (edge.stageBox.top - 3) };
      if (progress.edge.travel >= 8) throw new Error(`no pre-lock edge exit point: ${JSON.stringify(progress.edge)}`);
      const since = await pageClock(page);
      await page.mouse.move(progress.edge.x, progress.edge.y);
      await page.mouse.down();
      await page.mouse.move(progress.edge.x, progress.edge.outsideY);
      await page.mouse.up();
      progress.trace = await gestureTraceSince(page, since);
      progress.afterLeave = await currentAsset(page);
      await page.locator(".journey-story").getByRole("button", { name: "自动浏览当前媒体", exact: true }).click();
      progress.advanced = await waitForSettledAsset(page, V2).then(() => true, () => false);
      progress.afterAutoplay = await currentAsset(page);
      const down = progress.trace.find((entry) => entry.type === "pointerdown");
      const up = progress.trace.find((entry) => entry.type === "pointerup");
      record({ name,
        claim: "a real mouse stream starting beside the native video and leaving before axis lock releases its Story hold, so autoplay advances after the native video ends",
        ...progress, down, up, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || !down || down.tag === "VIDEO" || down.pointerType !== "mouse" || !up || up.tag === "VIDEO"
          || progress.afterLeave.id !== V1 || progress.afterLeave.presentation !== "settled"
          || !progress.advanced || progress.afterAutoplay.id !== V2
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A (engine). On a phone a real touch swipe down from the stage edge, beyond
  // the native video, exits fullscreen without taking a control's touch stream.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: true, viewport: { width: 390, height: 844 } });
    const name = "story-video-edge-swipe-down-exits-fullscreen-phone-portrait";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      const toVideo = await navigateByGesture(page, STAGE, 1, V1);
      const inlineLive = await waitForPresentedLiveVideo(page, STAGE, V1);
      await revealStoryViewingOptions(page);
      const entry = page.locator(".journey-story__mobile-media-fullscreen");
      await entry.click();
      await page.locator(FULLSCREEN).waitFor({ state: "visible", timeout: 10_000 });
      await waitForSettledAsset(page, V1, FULLSCREEN);
      await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
        .waitFor({ state: "detached", timeout: 5_000 });
      const fullscreenLive = await waitForPresentedLiveVideo(page, FULLSCREEN, V1);
      const start = await videoStageEdgePoint(page, FULLSCREEN, { side: "left", fraction: 0.3 });
      const since = await pageClock(page);
      const pointer = input(page);
      await pointer.down(start.x, start.y);
      for (let step = 1; step <= 10; step += 1) {
        await pointer.move(start.x, start.y + 180 * (step / 10));
        await nextFrame(page);
      }
      await pointer.up();
      const exited = await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 5_000 })
        .then(() => true, () => false);
      const trace = await gestureTraceSince(page, since);
      const down = trace.find((entry) => entry.type === "pointerdown") ?? null;
      const returned = exited ? await waitForSettledAsset(page, V1).then(() => true, () => false) : false;
      const after = await currentAsset(page);
      record({ name,
        claim: "on a phone, a real touch swipe down from the stage edge outside the native video exits fullscreen and returns the same video, settled, to the inline stage",
        toVideo, inlineLive, fullscreenLive, start, down, exited, returned, after,
        cancels: trace.filter((entry) => entry.type === "pointercancel"),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !toVideo.ok || !inlineLive || !fullscreenLive
          || !down || down.tag === "VIDEO" || down.pointerType !== "touch" || !exited || !returned || after.id !== V1
          || trace.some((entry) => entry.type === "pointercancel")
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A (engine). A first frame is presentable, not playable. With V2's live
  // transport deliberately held back after its representative frame exists,
  // the settled V2 page keeps that frame, has no controls, and says so with
  // the non-covering preparing notice; once the transport is live the notice
  // is gone and the native controls are back. Nothing fakes playback.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false });
    const name = "story-video-transport-pending-notice";
    const gate = { holding: false, held: [] };
    try {
      const { page } = session;
      await page.route(`**${VERTICAL_CLIP}`, async (route) => {
        if (!gate.holding) return route.fallback();
        const release = deferred();
        gate.held.push({ range: route.request().headers().range ?? null, at: Date.now(), release });
        await release.promise;
        return route.fallback();
      });
      await waitForSettledAsset(page, I1);
      const toVideo = await navigateByGesture(page, STAGE, 1, V1);
      await waitForReadablePage(page, STAGE, V2);
      gate.holding = true;
      const toSecond = await navigateByVideoButton(page, STAGE, 1, V2);
      const deadline = Date.now() + 4_000;
      while (gate.held.length === 0 && Date.now() < deadline) await nextFrame(page);
      const noticeShown = await page.waitForFunction(({ selector, expected }) => {
        const notice = document.querySelector(selector)?.querySelector(`[data-story-transport-pending="${expected}"]`);
        return Boolean(notice) && Number(getComputedStyle(notice).opacity) >= 0.99;
      }, { selector: STAGE, expected: V2 }, { polling: "raf", timeout: 3_000 }).then(() => true, () => false);
      const pending = await transportState(page, STAGE);
      const pendingVideos = gradePageVideos(pending.pageVideos);
      const heldRequests = gate.held.map(({ range, at }) => ({ range, at }));
      gate.holding = false;
      for (const entry of gate.held) entry.release.resolve();
      const live = await waitForPresentedLiveVideo(page, STAGE, V2);
      const after = await transportState(page, STAGE);
      const afterVideos = gradePageVideos(after.pageVideos);
      record({ name,
        claim: "while the current video's representative frame is shown and its one transport is not live, the page keeps that frame, exposes no controls, and shows the role=status preparing notice rather than a waiting cover; the live transport then replaces both; across the whole page there is at most one persistent video per surface, at most one playing, and the inactive surface's node stays paused, hidden and metadata-only",
        toVideo, toSecond, heldRequests, noticeShown, pending, live, after, pendingVideos, afterVideos,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !toVideo.ok || !toSecond.ok || heldRequests.length === 0 || !noticeShown
          || pending.current !== V2 || !pending.currentReady || pending.presentation !== "settled"
          || !pending.frameShown || pending.videoHidden !== true || pending.videoControls !== false
          || pending.notice?.asset !== V2 || pending.notice.role !== "status"
          || !pending.notice.text.includes("正在准备画面") || pending.coveringWait
          || !live || after.notice !== null || after.videoHidden !== false || after.videoControls !== true
          || pendingVideos.failed || afterVideos.failed
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      gate.holding = false;
      for (const entry of gate.held) entry.release.resolve();
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A (engine). #489 ST-159 warm window over eight photographs. At rest the
  // window already holds reads three ahead and nothing beyond; every paced
  // step then lands on a read requested before its click; a two-click burst
  // warms beyond the latest request before that request lands; and no frame
  // shows a blank aperture, a waiting cover, or a page painting another
  // asset's pixels, while the stack stays three pages.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false });
    const name = "story-rapid-forward-browse-warm-window";
    const progress = {};
    let story = null;
    try {
      const { page } = session;
      // C is requested by the warm window but its read stays cold until the
      // sampler has observed B holding the front through the pending interval.
      story = await openManyMediaStory(session, { gates: [MANY_MEDIA[3]] });
      await waitForSettledAsset(page, MANY_MEDIA[0]);
      progress.initialWarm = await waitForReadRequests(page, story, MANY_MEDIA.slice(1, 4));
      progress.beyondWindowAtRest = story.reads.filter((entry) => entry.index >= 4).map((entry) => entry.index);
      await startPaintIdentityProbe(page, STAGE);
      const steps = [];
      const clickTo = async (index, settle = true) => {
        const id = MANY_MEDIA[index];
        const clickedAt = await clickNextPhoto(page);
        const read = story.reads.find((entry) => entry.id === id);
        const step = { index, readRequestedBeforeClick: Boolean(read && read.requestedAt <= clickedAt) };
        step.requested = await waitForRequestedMedia(page, id);
        if (settle) step.settled = await waitForSettledAsset(page, id).then(() => true, () => false);
        steps.push(step);
      };
      await startSampler(page, STAGE);
      await clickTo(1);
      const pacedStart = await stopSamplerFrames(page);
      await startSampler(page, STAGE);
      await clickTo(2, false);
      // Make the burst abandon a handoff that is really on screen: the second
      // photograph already paints the stage centre while the first is still
      // the committed page. Only then is the third one requested.
      progress.burstSecondPainted = await page.waitForFunction(({ selector, painted, committed }) => {
        const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
        const box = stage?.getBoundingClientRect();
        if (!box) return false;
        const hit = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          .find((node) => node instanceof HTMLImageElement && !node.hidden);
        const current = stage.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id");
        return hit?.closest("[data-media-page]")?.getAttribute("data-media-page-id") === painted
          && (current === committed || current === painted);
      }, { selector: STAGE, painted: MANY_MEDIA[2], committed: MANY_MEDIA[1] }, { polling: "raf", timeout: 3_000 })
        .then(() => true, () => false);
      const coldClickAt = await pageClock(page);
      await clickTo(3, false);
      progress.burstWarmedAhead = await waitForReadRequests(page, story, [MANY_MEDIA[6]], 2_000);
      progress.burstStateWhenWarmed = await currentAsset(page);
      for (let frame = 0; frame < 30; frame += 1) await nextFrame(page);
      progress.burstReadStillHeld = story.reads.some((entry) => entry.id === MANY_MEDIA[3] && entry.servedAt === null);
      const burstReleaseAt = await pageClock(page);
      story.release(MANY_MEDIA[3]);
      progress.burstSettled = await waitForSettledAsset(page, MANY_MEDIA[3]).then(() => true, () => false);
      const burst = await stopSamplerFrames(page);
      await startSampler(page, STAGE);
      for (const index of [4, 5, 6, 7]) await clickTo(index);
      const pacedEnd = await stopSamplerFrames(page);
      progress.paint = await stopPaintIdentityProbe(page);
      progress.steps = steps;
      progress.paced = gradeContinuity([...pacedStart, ...pacedEnd], { allowedAssets: MANY_MEDIA });
      // A burst abandons an in-flight handoff. The abandoned target keeps the
      // front until the newest one is presentable, so the committed picture
      // never returns: the foreground runs strictly 1 -> 2 -> 3.
      const burstGrade = gradeContinuity(burst, { allowedAssets: MANY_MEDIA });
      const burstOrder = MANY_MEDIA.slice(1, 4);
      const pendingPaintFrames = burst.filter((frame) => frame.at >= coldClickAt && frame.at < burstReleaseAt);
      progress.burstPendingPaint = {
        frames: pendingPaintFrames.length,
        foregrounds: [...new Set(pendingPaintFrames.map((frame) => frame.centre?.asset ?? null))],
        failed: pendingPaintFrames.length < 20
          || pendingPaintFrames.some((frame) => frame.centre?.asset !== MANY_MEDIA[2]),
      };
      progress.burst = { ...burstGrade, expectedSequence: burstOrder,
        failed: burstGrade.failed || burstGrade.foregroundReversals.length > 0
          || JSON.stringify(burstGrade.foregroundSequence) !== JSON.stringify(burstOrder) };
      const warmMisses = steps.filter((step) => !step.readRequestedBeforeClick);
      record({ name,
        claim: "browsing eight synthetic photographs forward, the warm window holds reads three ahead at rest and none beyond, every paced step starts on a read requested before its click, a two-click burst holds the third picture's read while the second stays painted in front, requests the read three beyond its latest intent, then moves the foreground strictly 1 -> 2 -> 3 with no return of the committed picture; no sampled frame shows a blank aperture, a waiting cover or a page painting another asset, with at most three pages",
        ...progress, warmMisses,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.initialWarm || progress.beyondWindowAtRest.length > 0
          || steps.some((step) => !step.requested || step.settled === false) || warmMisses.length > 0
          || !progress.burstWarmedAhead || !progress.burstSecondPainted
          || !progress.burstReadStillHeld || progress.burstPendingPaint.failed
          || (progress.burstStateWhenWarmed.id === MANY_MEDIA[3] && progress.burstStateWhenWarmed.presentation === "settled")
          || !progress.burstSettled || progress.paced.failed || progress.burst.failed
          || progress.paint.frames === 0 || progress.paint.mismatches.length > 0
          || progress.paint.maxPages > 3 || progress.paint.maxVideos > 1
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      story?.release(MANY_MEDIA[3]);
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // #489 R3: the owner recording advances through the real Story timer. A
  // manual burst cannot establish what owns the foreground after each timed
  // step, particularly while a prefetched read is still held back.
  // ---------------------------------------------------------------------
  for (const viewport of [{ width: 1280, height: 800 }, { width: 1084, height: 1222 }]) {
    const session = await createStoryPage({ mobile: false, viewport, videoEvidence: true });
    const name = `story-timer-autoplay-foreground-continuity-${viewport.width}x${viewport.height}`;
    const progress = { steps: [] };
    let story = null;
    try {
      const { page } = session;
      const delayedRead = MANY_MEDIA[3];
      const delayedBytes = MANY_MEDIA[4];
      story = await openManyMediaStory(session, {
        gates: [delayedRead], byteGates: [delayedBytes], photos: AUTOPLAY_MEDIA_PHOTOS,
      });
      await waitForSettledAsset(page, MANY_MEDIA[0]);
      progress.normalMotion = await page.evaluate(() =>
        !matchMedia("(prefers-reduced-motion: reduce)").matches);
      progress.initialWarm = await waitForReadRequests(page, story, MANY_MEDIA.slice(1, 4));
      await startPaintIdentityProbe(page, STAGE);
      await startSampler(page, STAGE, { autoplayDetails: true });
      // #570 relabels this same timer as secondary Story autoplay.
      await page.locator('.journey-story__media-nav button[aria-pressed="false"]').click();
      progress.playPressed = await page.locator('.journey-story__media-nav [aria-pressed="true"]')
        .count() > 0;
      for (let index = 1; index <= 6; index += 1) {
        const id = MANY_MEDIA[index];
        const previous = MANY_MEDIA[index - 1];
        const requested = await waitForRequestedMedia(page, id, 9_000);
        const gate = id === delayedRead ? "read" : id === delayedBytes ? "decode" : null;
        let hold = null;
        if (gate && requested) {
          if (gate === "decode") {
            const deadline = Date.now() + 5_000;
            while (!story.bytes.some((entry) => entry.id === id) && Date.now() < deadline) {
              await nextFrame(page);
            }
          }
          const from = await pageClock(page);
          for (let frame = 0; frame < 25; frame += 1) await nextFrame(page);
          const to = await pageClock(page);
          hold = { from, to, gate,
            responseHeld: (gate === "read" ? story.reads : story.bytes).some((entry) =>
              entry.id === id && entry.servedAt === null) };
          await page.screenshot({ path: `artifacts/story-media/${name}-held-${gate}.png` });
          if (gate === "read") story.release(id);
          else story.releaseBytes(id);
        }
        const settled = requested && await waitForSettledAsset(page, id).then(() => true, () => false);
        const frames = await stopSamplerFrames(page);
        const continuity = gradeContinuity(frames, { allowedAssets: MANY_MEDIA });
        const expected = [previous, id];
        const heldFrames = hold ? frames.filter((frame) => frame.at >= hold.from && frame.at <= hold.to) : [];
        const heldForegrounds = [...new Set(heldFrames.map((frame) => frame.centre?.asset ?? null))];
        const dimmedPrevious = frames.filter((frame) => frame.centre?.asset === previous
          && Number(frame.slots?.find((slot) => slot.id === previous)?.opacity) < 0.99);
        const dimmingMs = dimmedPrevious.length > 1
          ? dimmedPrevious.at(-1).at - dimmedPrevious[0].at : 0;
        progress.steps.push({
          index, requested, settled, expected, continuity,
          dimmingMs, dimmedPrevious: dimmedPrevious.slice(0, 4),
          requestTrace: frames.filter((frame) => frame.requestedId === id).slice(0, 2),
          ownerChanges: frames.filter((frame, at) => at === 0
            || frame.centre?.asset !== frames[at - 1].centre?.asset).slice(0, 5),
          hold: hold ? { gate, responseHeld: hold.responseHeld, frames: heldFrames.length,
            foregrounds: heldForegrounds,
            waiting: heldFrames.some((frame) => frame.waiting || frame.stageStatus),
            dimmed: heldFrames.some((frame) =>
              Number(frame.slots?.find((slot) => slot.id === previous)?.opacity) < 0.99),
          } : null,
          failed: !requested || !settled || continuity.failed
            || JSON.stringify(continuity.foregroundSequence) !== JSON.stringify(expected)
            || dimmedPrevious.length > 0
            || (hold && (!hold.responseHeld || heldFrames.length < 20
              || heldForegrounds.length !== 1 || heldForegrounds[0] !== previous
              || heldFrames.some((frame) => frame.waiting || frame.stageStatus
                || Number(frame.slots?.find((slot) => slot.id === previous)?.opacity) < 0.99))),
        });
        if (!settled) break;
        if (index < 6) await startSampler(page, STAGE, { autoplayDetails: true });
      }
      progress.paint = await stopPaintIdentityProbe(page);
      await page.screenshot({ path: `artifacts/story-media/${name}-settled.png` });
      record({ name,
        claim: "the real Story play button and timer carry six distinct mixed-aspect photographs across warm hits, a held read and held image bytes; every sampled step keeps a presentable foreground, moves only from its old owner to its target, never shows waiting over the old picture, and uses no more than three physical pages",
        ...progress, reads: story.reads, bytes: story.bytes,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.normalMotion || !progress.initialWarm || !progress.playPressed
          || progress.steps.length !== 6 || progress.steps.some((step) => step.failed)
          || !progress.paint?.frames || progress.paint.mismatches.length > 0
          || progress.paint.maxPages > 3 || progress.paint.maxVideos > 1
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await stageDiagnostic(session.page, STAGE).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      story?.release(MANY_MEDIA[3]);
      story?.releaseBytes(MANY_MEDIA[4]);
      const video = session.page.video();
      await session.page.close();
      if (video) await rename(await video.path(), `artifacts/story-media/${name}-continuous.webm`);
    }
  }

  // ---------------------------------------------------------------------
  // A painted handoff survives a cold next read across both Story surfaces.
  // The newly active stage must put the retained page at the front and expose
  // that same page to focus and assistive technology until the read lands.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false });
    const name = "story-held-page-fullscreen-semantics";
    const progress = {};
    let story = null;
    try {
      const { page } = session;
      const committed = MANY_MEDIA[1];
      const painted = MANY_MEDIA[2];
      const pending = MANY_MEDIA[3];
      story = await openManyMediaStory(session, { gates: [pending] });
      await waitForSettledAsset(page, MANY_MEDIA[0]);
      await clickNextPhoto(page);
      await waitForSettledAsset(page, committed);
      const nextPoint = await photoClickPoint(page, STAGE, 1);
      // Two trusted clicks in one browser burst request B and then cold C
      // before B's spring can commit. A wait between clicks let B settle and
      // never constructed the held-front state this case must grade.
      await page.mouse.dblclick(nextPoint.x, nextPoint.y, { delay: 0 });
      progress.requested = await waitForRequestedMedia(page, pending);
      progress.painted = await page.waitForFunction(({ selector, id, owner, pending }) => {
        const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
        const box = stage?.getBoundingClientRect();
        if (!box) return false;
        const front = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          .find((node) => node instanceof HTMLImageElement && !node.hidden);
        return front?.closest("[data-media-page]")?.getAttribute("data-media-page-id") === id
          && stage.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id") === owner
          && stage.querySelector('[data-media-presented="true"]')?.getAttribute("data-media-page-id") === id
          && [...stage.querySelectorAll("[data-media-page-id]")]
            .find((node) => node.getAttribute("data-media-page-id") === pending)
            ?.getAttribute("data-media-page-ready") === "false";
      }, { selector: STAGE, id: painted, owner: committed, pending }, { polling: "raf", timeout: 3_000 })
        .then(() => true, () => false);
      const heldState = async (selector) => page.evaluate(({ selector, committed, painted, pending }) => {
        const root = document.querySelector(selector);
        const stage = root?.querySelector("[data-story-media-pages]");
        const pages = [...(stage?.querySelectorAll("[data-media-page-id]") ?? [])];
        const pageFor = (id) => pages.find((node) => node.getAttribute("data-media-page-id") === id);
        const front = pageFor(painted);
        const old = pageFor(committed);
        const next = pageFor(pending);
        const image = front?.querySelector("img");
        const style = front ? getComputedStyle(front) : null;
        const matrix = style ? new DOMMatrixReadOnly(style.transform) : null;
        return {
          visible: Boolean(root && !root.hidden && getComputedStyle(root).display !== "none"),
          committed: stage?.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id"),
          presented: stage?.querySelector('[data-media-presented="true"]')?.getAttribute("data-media-page-id"),
          shared: front?.querySelector("[data-shared-media-id]")?.getAttribute("data-shared-media-id"),
          oldHidden: old?.getAttribute("aria-hidden"),
          frontHidden: front?.getAttribute("aria-hidden"),
          oldTabIndex: old?.querySelector("img")?.tabIndex,
          frontTabIndex: image?.tabIndex,
          frontFocus: document.activeElement === image,
          frontPointer: style?.pointerEvents,
          nextReady: next?.getAttribute("data-media-page-ready"),
          transform: style?.transform,
          opacity: style?.opacity,
          clipPath: front?.style.clipPath,
          poseRest: Boolean(matrix && Math.abs(matrix.m11 - 1) < 0.001
            && Math.abs(matrix.m22 - 1) < 0.001 && Math.abs(matrix.m33 - 1) < 0.001
            && Math.abs(matrix.m41) < 0.5 && Math.abs(matrix.m42) < 0.5
            && Math.abs(matrix.m43) < 0.5 && Number(style.opacity) > 0.999
            && ["inset(0%)", "inset(0% 0%)"].includes(front.style.clipPath)),
        };
      }, { selector, committed, painted, pending });
      progress.inline = await heldState(STAGE);
      await page.locator(".journey-story__fullscreen-entry").click();
      await page.locator(FULLSCREEN).waitFor({ state: "visible", timeout: 4_000 });
      await page.waitForFunction(() => !document.querySelector('[data-shared-element-clone^="story-fullscreen-"]'),
        null, { polling: "raf", timeout: 4_000 });
      progress.fullscreen = await heldState(FULLSCREEN);
      await page.locator(".journey-story-fullscreen__close").click();
      await page.waitForFunction(() => !document.querySelector('[data-shared-element-clone^="story-fullscreen-"]'),
        null, { polling: "raf", timeout: 4_000 });
      progress.returned = await heldState(STAGE);
      progress.readHeld = story.reads.some((entry) => entry.id === pending && entry.servedAt === null);
      await startSampler(page, STAGE);
      progress.swipe = await swipeStage(page, STAGE, 1);
      const swipeFrames = await stopSamplerFrames(page);
      progress.swipeContinuity = gradeContinuity(swipeFrames, { allowedAssets: [painted] });
      progress.afterSwipe = await heldState(STAGE);
      story.release(pending);
      await clickNextPhoto(page);
      progress.settled = await waitForSettledAsset(page, pending).then(() => true, () => false);
      const semantic = (state) => state.visible && state.committed === committed
        && state.presented === painted && state.shared === painted
        && state.oldHidden === "true" && state.frontHidden === "false"
        && state.oldTabIndex === -1 && state.frontTabIndex === 0
        && state.frontPointer === "auto" && state.nextReady === "false";
      record({ name,
        claim: "while C's signed read is withheld after B paints over committed A, B remains the visible, focusable, accessible page in both inline and fullscreen stages; each newly active stage gives B an unclipped front pose, and a swipe from B never returns to A before C can settle",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.painted || !progress.requested || !progress.readHeld || !progress.settled
          || !semantic(progress.inline) || !progress.inline.frontFocus
          || !semantic(progress.fullscreen) || !progress.fullscreen.poseRest
          || !semantic(progress.returned) || !progress.returned.poseRest
          || progress.swipeContinuity.failed || progress.afterSwipe.committed !== painted
          || progress.afterSwipe.presented !== painted
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      story?.release(MANY_MEDIA[3]);
      await session.page.close();
    }
  }

  // The held page is the last visible observation even while a newer read is
  // pending. Closing here must not hand Atlas the older committed asset.
  {
    const session = await createStoryPage({ mobile: false });
    const name = "story-held-page-close-observes-foreground";
    const progress = {};
    const committed = MANY_MEDIA[1];
    const painted = MANY_MEDIA[2];
    const pending = MANY_MEDIA[3];
    let story = null;
    try {
      const { page } = session;
      story = await openManyMediaStory(session, { gates: [pending] });
      await waitForSettledAsset(page, MANY_MEDIA[0]);
      await clickNextPhoto(page);
      await waitForSettledAsset(page, committed);
      const point = await photoClickPoint(page, STAGE, 1);
      await page.mouse.dblclick(point.x, point.y, { delay: 0 });
      progress.requested = await waitForRequestedMedia(page, pending);
      progress.held = await page.waitForFunction(({ selector, oldId, frontId }) => {
        const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
        return stage?.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id") === oldId
          && stage.querySelector('[data-media-presented="true"]')?.getAttribute("data-media-page-id") === frontId;
      }, { selector: STAGE, oldId: committed, frontId: painted }, { polling: "raf", timeout: 3_000 })
        .then(() => true, () => false);
      progress.beforeClose = await page.locator(".living-atlas").getAttribute("data-qa-story-observation-asset");
      progress.readHeld = story.reads.some((entry) => entry.id === pending && entry.servedAt === null);
      await page.getByRole("button", { name: "退出旅程故事" }).click();
      await page.locator(".journey-story").waitFor({ state: "detached", timeout: 3_000 });
      progress.afterClose = await page.locator(".living-atlas").getAttribute("data-qa-story-observation-asset");
      record({ name,
        claim: "Close during a B-front/C-pending handoff reports B, the painted foreground, rather than committed A",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.requested || !progress.held || !progress.readHeld
          || progress.beforeClose !== painted || progress.afterClose !== painted
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      story?.release(pending);
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A (engine). #489 ST-159 hold, not flash: the read of the requested
  // photograph is held back until this script releases it. The presented
  // picture stays the settled foreground for that whole window, the target
  // never paints before its read exists, and it commits once presentable.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false });
    const name = "story-slow-read-holds-presented-picture";
    const progress = {};
    const held = MANY_MEDIA[4];
    let story = null;
    try {
      const { page } = session;
      story = await openManyMediaStory(session, { gates: [held] });
      await waitForSettledAsset(page, MANY_MEDIA[0]);
      for (const index of [1, 2, 3]) {
        await clickNextPhoto(page);
        await waitForSettledAsset(page, MANY_MEDIA[index]);
      }
      await startSampler(page, STAGE);
      await startPaintIdentityProbe(page, STAGE);
      await clickNextPhoto(page);
      progress.pending = await page.waitForFunction(({ selector, expected, owner }) => {
        const requested = document.querySelector("[data-media-requested]")?.getAttribute("data-media-requested") ?? null;
        const stage = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
        const current = stage?.querySelector('[data-media-page="current"]');
        return requested === expected && current?.getAttribute("data-media-page-id") === owner
          && current.getAttribute("data-media-page-ready") === "true"
          ? { requested, heldBy: owner, presentation: stage.getAttribute("data-media-presentation") } : null;
      }, { selector: STAGE, expected: held, owner: MANY_MEDIA[3] }, { polling: "raf", timeout: 3_000 })
        .then((handle) => handle.jsonValue(), () => null);
      // Hold across a number of real frames, not a duration.
      for (let frame = 0; frame < 30; frame += 1) await nextFrame(page);
      progress.heldState = await currentAsset(page);
      progress.readStillHeld = story.reads.some((entry) => entry.id === held && entry.servedAt === null);
      const releasedAt = await pageClock(page);
      story.release(held);
      progress.committed = await waitForSettledAsset(page, held).then(() => true, () => false);
      const frames = await stopSamplerFrames(page);
      progress.paint = await stopPaintIdentityProbe(page);
      progress.continuity = gradeContinuity(frames, { allowedAssets: MANY_MEDIA });
      progress.earlyTarget = frames.filter((frame) => frame.centre?.asset === held && frame.at < releasedAt).slice(0, 4);
      record({ name,
        claim: "while the requested photograph's read is held back, the previous photograph stays the settled, readable foreground with no waiting cover and no foreign pixels, the target never reaches the foreground before its read is released, and it commits once presentable",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.pending || !progress.readStillHeld
          || progress.heldState.id !== MANY_MEDIA[3] || !progress.heldState.ready
          || progress.earlyTarget.length > 0 || !progress.committed || progress.continuity.failed
          || progress.paint.mismatches.length > 0
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      story?.release(held);
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // A (continued). The same input claim on compact mobile, reached by a real
  // browser touch stream in both representative orientations.
  //
  // #489 A asks for a real touch on "the play entry the viewer sees", and under
  // touch that entry is the transport's own play button: Chromium deliberately
  // does not treat a tap on the picture body as an activation the way a mouse
  // click is, and this product ships no play affordance of its own to put there
  // (#244 forbids a second media authority). So the picture-body tap is still
  // driven and graded for what it owns -- it must reach the transport and must
  // not navigate -- while playback is graded from a real touch tap on the play
  // button the browser itself exposes, resolved by its accessible name and
  // required to be on screen first. Every control that transport provides is
  // graded reachable on both orientations, which is acceptance item 2.
  // ---------------------------------------------------------------------
  for (const profile of [
    { label: "phone-portrait", viewport: { width: 390, height: 844 } },
    { label: "phone-landscape", viewport: { width: 844, height: 390 } },
  ]) {
    const session = await createStoryPage({ mobile: true, viewport: profile.viewport });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      await startSampler(page, STAGE);
      // Reach the video by the gesture compact mobile actually offers, so the
      // touch swipe is proved before anything is claimed about the tap.
      const toVideo = await navigateByGesture(page, STAGE, 1, V1);
      const toVideoFrames = await stopSamplerFrames(page);

      const before = await currentAsset(page, STAGE);
      const geometry = await presentedVideoBox(page, STAGE);
      const controls = await nativeControls(page, STAGE);
      let point = { hitIsVideo: false, controls: false };
      let pointError = null;
      try {
        point = await presentedVideoPoint(page, STAGE, { controlsTop: controlChromeTop(controls) });
      } catch (error) {
        pointError = error instanceof Error ? error.message : String(error);
      }
      const idle = await samplePlayback(page, STAGE, { samples: 2, everyMs: 120 });
      if (!pointError) await input(page).click(point.x, point.y);
      const playback = await samplePlayback(page, STAGE);
      const after = await currentAsset(page, STAGE);
      const transports = await liveTransports(page, STAGE);

      // The play entry under touch. It is the transport's own control, so the
      // tap must start the real clock and must still not navigate.
      const entry = playEntry(controls);
      const unreachable = unreachableControls(controls);
      const beforePlayTap = await samplePlayback(page, STAGE, { samples: 2, everyMs: 120 });
      // The picture tap above is the other real touch in this scenario. If a
      // future Chromium ever treats it as an activation, that already satisfies
      // the criterion and tapping play again would only stop the clock, so the
      // graded outcome is the running transport rather than which tap started it.
      const playStartedBy = beforePlayTap.paused ? "native play entry" : "picture tap";
      if (entry?.reachable && beforePlayTap.paused) await input(page).click(entry.x, entry.y);
      const controlPlayback = await samplePlayback(page, STAGE);
      const controlState = await currentAsset(page, STAGE);
      const stillPresented = await page.locator(STAGE).isVisible();
      const pointerTypes = await observedPointerTypes(page);

      record({
        name: `story-mobile-touch-video-tap-${profile.label}`,
        claim: "on a compact-mobile viewport driven by real browser touch, a swipe commits the step onto the video, a tap inside the presented video's contained picture reaches the transport itself without navigating and with no navigation surface over it, every native control that transport provides is on screen and hit-tests to it, and a real touch tap on its own play entry starts the actual clock -- currentTime advancing across repeated samples -- while the stage keeps exactly one live transport and does not navigate",
        viewport: profile.viewport, pointerTypes, toVideo,
        before, geometry, point, pointError, idle, playback, after, transports,
        controls, panel: controls.panel, entry, unreachable,
        beforePlayTap, playStartedBy, controlPlayback, controlState, stillPresented,
        handoffToVideo: gradeContinuity(toVideoFrames, { allowedAssets: [I1, V1] }),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: Boolean(pointError)
          || !pointerTypes.includes("touch") || pointerTypes.includes("mouse")
          || !toVideo.ok || toVideo.gesture.input !== "touch"
          || before.kind !== "video" || before.id !== V1 || before.hitSurfaces !== 0
          || !point.hitIsVideo || !point.controls
          || after.id !== V1 || after.presentation !== "settled" || after.hitSurfaces !== 0
          || transports.presented !== 1 || transports.total !== 1
          || idle.paused !== true
          || !entry || !entry.reachable || unreachable.length > 0
          || controlPlayback.paused !== false || !controlPlayback.advanced || !controlPlayback.monotonic
          || !stillPresented || controlState.id !== V1 || controlState.kind !== "video"
          || controlState.presentation !== "settled" || controlState.hitSurfaces !== 0
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // Chromium's native timeline owns horizontal pointer input on the video.
  // Its seek must move the real playback clock without claiming a Story drag
  // or changing the presented media, in both mouse and touch modalities.
  for (const profile of [
    { label: "desktop-inline", mobile: false, fullscreen: false },
    { label: "desktop-fullscreen", mobile: false, fullscreen: true },
    { label: "phone-portrait-inline", mobile: true, fullscreen: false },
  ]) {
    const session = await createStoryPage({ mobile: profile.mobile });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      const toVideo = await navigateByGesture(page, STAGE, 1, V1);
      if (profile.fullscreen) {
        await page.getByRole("button", { name: "全屏查看媒体", exact: true }).click();
        await page.locator(FULLSCREEN).waitFor({ state: "visible", timeout: 10_000 });
        await waitForSettledAsset(page, V1, FULLSCREEN);
        // Presentation can be settled while the clone still owns the picture
        // and intentionally locks the destination's native input.
        await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
          .waitFor({ state: "detached", timeout: 5_000 });
        await page.waitForFunction((selector) => {
          const video = document.querySelector(selector)?.querySelector(".story-media-pages__video video");
          return video instanceof HTMLVideoElement
            && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
            && getComputedStyle(video).pointerEvents !== "none";
        }, FULLSCREEN, { polling: "raf", timeout: 5_000 });
      }
      const root = profile.fullscreen ? FULLSCREEN : STAGE;
      const seek = await seekNativeTimeline(page, root);
      record({
        name: `story-native-video-timeline-seek-${profile.label}`,
        claim: "a real browser mouse or touch drag of Chromium's own visible timeline seeks the transport while its asset, stage presentation and request owner stay fixed; no Story media drag claims the pointer",
        toVideo, seek, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !toVideo.ok || seek.failed || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // B. Handoff continuity across the whole mixed sequence, both motion modes
  // and the viewports the report covers. The compact-mobile rows are driven by
  // a real touch stream, the desktop rows by a real mouse -- modality is added
  // to the matrix, not substituted into it.
  // ---------------------------------------------------------------------
  for (const profile of [
    { label: "desktop", mobile: false, viewport: { width: 1280, height: 800 }, reducedMotion: "no-preference" },
    { label: "desktop-reduced", mobile: false, viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" },
    { label: "phone-portrait", mobile: true, viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" },
    { label: "phone-portrait-reduced", mobile: true, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" },
    { label: "phone-landscape", mobile: true, viewport: { width: 844, height: 390 }, reducedMotion: "no-preference" },
    { label: "phone-landscape-reduced", mobile: true, viewport: { width: 844, height: 390 }, reducedMotion: "reduce" },
  ]) {
    const session = await createStoryPage(profile);
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      await startSampler(page, STAGE);
      const visited = [I1];
      const steps = [];
      // Forward through every adjacent pair -- image->video, video->video,
      // video->image, image->image -- and back again, so each class is graded
      // in both directions on this viewport and motion mode.
      const route = [[V1, 1], [V2, 1], [I2, 1], [I3, 1], [I2, -1], [V2, -1], [V1, -1], [I1, -1]];
      for (const [target, direction] of route) {
        const step = await navigateByPresentedInput(page, STAGE, direction, target);
        steps.push(step);
        if (!step.ok) break;
        visited.push(target);
      }
      const frames = await stopSamplerFrames(page);
      const continuity = gradeContinuity(frames, { allowedAssets: SEQUENCE });
      const stuck = steps.filter((step) => !step.ok);
      // The modality is graded from the trusted events the page received, so a
      // row can never silently fall back to the weaker mouse configuration.
      const expectedInput = profile.mobile ? "touch" : "mouse";
      const pointerTypes = await observedPointerTypes(page);
      const wrongModality = pointerTypes.some((type) => type !== expectedInput)
        || !pointerTypes.includes(expectedInput)
        || steps.some((step) => step.input !== expectedInput);
      record({
        name: `story-handoff-continuity-${profile.label}`,
        claim: "sampled on every DOM mutation and on every animation frame the chain delivers, image swipes and visible video step buttons keep an owned picture inside the aperture, never an uncovered aperture, never the waiting indicator, and never a second live transport -- with real browser touch on compact mobile and real mouse input on desktop",
        viewport: profile.viewport, reducedMotion: profile.reducedMotion, visited, stuck,
        expectedInput, pointerTypes, wrongModality,
        ...continuity,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: continuity.failed || stuck.length > 0 || wrongModality
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // B (continued). Readiness under latency. Served off a local preview server
  // every asset is ready almost immediately, which never asks currentReady /
  // targetReady / the retained frame to do their job. These two windows hold
  // the read URL and the media bytes back so the handoff has to wait, and the
  // continuity assertions are exactly the ones above -- unchanged.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({
      mobile: false,
      byteDelays: { [I2]: 1_200, [V2]: 900 },
      readDelays: { [I3]: 900 },
    });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      await startSampler(page, STAGE);
      const steps = [];
      const resisted = [];
      for (const [target, direction] of [[V1, 1], [V2, 1], [I2, 1], [I3, 1]]) {
        let step = await navigateByPresentedInput(page, STAGE, direction, target);
        if (!step.ok && step.method === "image swipe" && step.atRelease?.ready?.[target] === false) {
          // The stack's own contract for direct manipulation: "a cold neighbor
          // resists and returns to rest; its eventual decode never navigates by
          // itself" (StoryMediaPages.settleGesture). Under held-back bytes that
          // resistance is the expected outcome, not a stuck navigation -- so it
          // is graded as such: the page the stack already owned must still be
          // settled and readable, nothing may be left requested, and the SAME
          // gesture must commit once the neighbour is readable. A step that
          // fails while its target WAS readable stays stuck.
          const held = await currentAsset(page, STAGE);
          const requested = await stageDiagnostic(page, STAGE);
          await waitForReadablePage(page, STAGE, target);
          const retry = await navigateByPresentedInput(page, STAGE, direction, target);
          resisted.push({
            target, atRelease: step.atRelease, held, requested: requested.requested,
            keptItsPage: held.id !== target && held.ready && held.presentation === "settled",
            committedOnRetry: retry.ok,
          });
          step = retry;
        }
        steps.push(step);
        if (!step.ok) break;
      }
      const frames = await stopSamplerFrames(page);
      const continuity = gradeContinuity(frames, { allowedAssets: SEQUENCE });
      const stuck = steps.filter((step) => !step.ok);
      const mishandledResistance = resisted.filter((entry) =>
        !entry.keptItsPage || !entry.committedOnRetry || entry.requested !== null);
      record({
        name: "story-handoff-continuity-delayed-readiness",
        claim: "with media bytes and one read URL deliberately held back, image swipes and video step buttons keep a legitimate drawable inside the aperture, never show the waiting indicator while a page owns the stage, and never spawn a second transport; an image swipe toward a cold neighbour resists and commits on retry once readable",
        delays: { bytes: { [I2]: 1_200, [V2]: 900 }, read: { [I3]: 900 } },
        stuck, resisted, mishandledResistance, ...continuity,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: continuity.failed || stuck.length > 0 || mishandledResistance.length > 0
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // B (continued). The counter-example for acceptance item 3's stage cue.
  // A gesture toward a cold neighbour resists and leaves nothing requested,
  // so it never reaches JourneyStory's cold-request branch. The advertised
  // arrow-key step does: it asks for the neighbour whatever its read state,
  // which is the one input that can hold a pending target while a ready page
  // still owns the stage. That is the exact window in which a stage-level
  // waiting cue would be the forbidden loading flash over the hidden handoff.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false, readDelays: { [V1]: 5_000 } });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      // The presented photograph carries the stage's advertised arrow
      // navigation on its own focusable picture (StoryMediaPages, role=button
      // + aria-keyshortcuts), so the step is driven through the input the
      // product advertises rather than through a navigation setter.
      const focused = await page.evaluate((selector) => {
        const current = document.querySelector(selector)
          ?.querySelector('[data-media-page="current"]')?.querySelector("img");
        current?.focus();
        return {
          keyshortcuts: current?.getAttribute("aria-keyshortcuts") ?? null,
          focused: document.activeElement === current,
        };
      }, STAGE);
      await startSampler(page, STAGE);
      await page.keyboard.press("ArrowRight");
      // The window is only discriminating while the request is actually
      // pending against a ready owner. Observing it is part of the claim: if
      // the neighbour were already readable there would be no cold request to
      // grade, and a silent pass would mean nothing.
      const pending = await page.waitForFunction(({ selector, expected }) => {
        const root = document.querySelector(selector);
        const requested = document.querySelector("[data-media-requested]")
          ?.getAttribute("data-media-requested") ?? null;
        const current = root?.querySelector("[data-story-media-pages]")
          ?.querySelector('[data-media-page="current"]');
        return requested === expected
          && current?.getAttribute("data-media-page-ready") === "true"
          ? { requested, heldBy: current.getAttribute("data-media-page-id") }
          : null;
      }, { selector: STAGE, expected: V1 }, { polling: "raf", timeout: 2_000 })
        .then((handle) => handle.jsonValue(), () => null);
      // The cold request must still commit once its read lands; suppressing a
      // cue may not turn into a navigation that never arrives.
      const committed = await waitForSettledAsset(page, V1, STAGE).then(() => true, () => false);
      const frames = await stopSamplerFrames(page);
      const settled = await currentAsset(page);
      const continuity = gradeContinuity(frames, { allowedAssets: SEQUENCE });
      record({
        name: "story-cold-step-keeps-the-hidden-handoff-hidden",
        claim: "an arrow-key step toward a neighbour whose read is deliberately held back really does hold a pending request while the previous page is still the settled, readable owner, and through that whole window the stage shows no waiting indicator over it -- then commits to the requested asset once the read lands",
        readDelays: { [V1]: 5_000 }, focused, pending, committed, settled, ...continuity,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: continuity.failed || !focused.focused || !pending || !committed
          || settled.id !== V1
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  {
    // The reversal happens while the abandoned target is still unreadable, so
    // its read resolves after the user has already committed elsewhere. The
    // stale result must not take the stage back.
    const releaseV2Read = deferred();
    const session = await createStoryPage({ mobile: false, readHolds: { [V2]: releaseV2Read.promise } });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      // V2 is prefetched as soon as V1 becomes current. Hold it until the
      // reversal settles, and still observe any premature response as a failure.
      let v2ResponseReceived = false;
      page.on("response", (response) => {
        if (response.url().includes(`/api/uploads/assets/${V2}/read-url`)) v2ResponseReceived = true;
      });
      await navigateByGesture(page, STAGE, 1, V1);
      // Root cause of a claim that used to pass without ever being exercised:
      // this window was driven by two swipes, but a gesture toward a neighbour
      // that is not readable at release RESISTS and requests nothing (the
      // `story-handoff-continuity-delayed-readiness` claim above,
      // whose `heldBy`/`requested` record states it outright). So whenever V2 really was
      // still cold there was no abandoned request at all -- the second swipe
      // was an ordinary step back to I1, whose release springs land about a
      // second later, and the check failed; and whenever V2 happened to be warm
      // by then there was no late read to grade either. The claim only ever
      // passed in the case it is not about.
      //
      // The advertised arrow-key step is the one input that holds a pending
      // target while a ready page still owns the stage (JourneyStory
      // `navigateToMedia`, cold disposition), and `navigateMediaStep` anchors
      // the next step on that pending target, so the opposite key is the
      // reverse input whose neighbour IS the visible page -- the
      // `index === assetIndex` cancel-and-stay branch. That is the situation
      // this scenario claims, so it is now the situation it drives.
      const stageRole = await page.evaluate((selector) => {
        const pages = document.querySelector(selector).querySelector("[data-story-media-pages]");
        pages.focus();
        return {
          tabIndex: pages.tabIndex,
          keyshortcuts: pages.getAttribute("aria-keyshortcuts"),
          focused: document.activeElement === pages,
        };
      }, STAGE);
      await startSampler(page, STAGE);
      await page.keyboard.press("ArrowRight");
      // Observing the abandoned request is part of the claim: with nothing
      // pending against a ready owner there is no stale read to grade, and a
      // silent pass would mean nothing.
      const pending = await page.waitForFunction(({ selector, expected, owner }) => {
        const requested = document.querySelector("[data-media-requested]")
          ?.getAttribute("data-media-requested") ?? null;
        const current = document.querySelector(selector)?.querySelector("[data-story-media-pages]")
          ?.querySelector('[data-media-page="current"]');
        const target = [...(document.querySelector(selector)
          ?.querySelectorAll("[data-media-page-id]") ?? [])]
          .find((node) => node.getAttribute("data-media-page-id") === expected);
        return requested === expected
          && current?.getAttribute("data-media-page-id") === owner
          && current?.getAttribute("data-media-page-ready") === "true"
          && target && target.getAttribute("data-media-page-ready") !== "true"
          ? { requested, heldBy: current.getAttribute("data-media-page-id"), targetReady: false }
          : null;
      }, { selector: STAGE, expected: V2, owner: V1 }, { polling: "raf", timeout: 2_000 })
        .then((handle) => handle.jsonValue(), () => null);
      await page.keyboard.press("ArrowLeft");
      const responseBeforeReversal = v2ResponseReceived;
      await waitForSettledAsset(page, V1);
      const afterReversal = await currentAsset(page);
      // The response timeout starts at release, so time spent exercising the
      // held-read input path cannot consume the post-response evidence window.
      const v2ReadResponse = page.waitForResponse((response) =>
        response.url().includes(`/api/uploads/assets/${V2}/read-url`), { timeout: 8_000 })
        .then(async (response) => ({ status: response.status(), body: await response.json() }))
        .catch((error) => ({ error: String(error) }));
      releaseV2Read.resolve();
      // The route response, then the neighbour's ready page, prove that the
      // delayed signed read finished and React consumed it. Keep the sampler
      // running through both and for eight subsequent browser frames.
      const readResponse = await v2ReadResponse;
      const readProcessed = readResponse.status === 200 && readResponse.body?.url === VERTICAL_CLIP
        ? await page.waitForFunction(({ selector, assetId }) => {
          const page = [...document.querySelectorAll(`${selector} [data-media-page-id]`)]
            .find((node) => node.getAttribute("data-media-page-id") === assetId);
          return page?.getAttribute("data-media-page-ready") === "true"
            ? { id: assetId, layer: page.getAttribute("data-media-layer") } : null;
        }, { selector: STAGE, assetId: V2 }, { polling: "raf", timeout: 5_000 })
          .then((handle) => handle.jsonValue(), () => null) : null;
      const postReadStart = await page.evaluate(() => window.__qaStage?.ticks ?? null);
      const postReadObserved = await page.waitForFunction((start) =>
        start !== null && window.__qaStage?.running
          && window.__qaStage.ticks - start >= 8,
      postReadStart, { polling: "raf", timeout: 5_000 }).then(() => true, () => false);
      const frames = await stopSamplerFrames(page);
      const afterLateRead = await currentAsset(page);
      const transports = await page.evaluate((selector) =>
        document.querySelector(selector).querySelectorAll("video").length, STAGE);
      const continuity = gradeContinuity(frames, { allowedAssets: [V1] });
      const wrongOwnerFrames = frames.filter((frame) => frame.currentId !== V1);
      record({
        name: "story-late-read-never-takes-the-stage",
        claim: "an arrow-key step really does leave a request for a cold neighbour pending while the readable previous page still owns the stage, the opposite key cancels that request and keeps the visible page, and the read URL that resolves afterwards neither moves the committed owner at any point across the window nor leaves the aperture uncovered",
        abandonedIntent: V2, expectedOwner: V1,
        readRelease: "after-reversal-settled", stageRole, pending,
        readResponse, readProcessed, postReadObserved, responseBeforeReversal,
        postReadTicks: frames.ticks - postReadStart,
        wrongOwnerFrames: wrongOwnerFrames.slice(0, 3),
        afterReversal, afterLateRead, transports, ...continuity,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: continuity.failed
          || !stageRole.focused || !pending
          || responseBeforeReversal
          || readResponse.status !== 200 || readResponse.body?.url !== VERTICAL_CLIP
          || !readProcessed || !postReadObserved || frames.unmeasurable > 0
          || wrongOwnerFrames.length > 0
          || afterReversal.id !== V1 || afterLateRead.id !== V1
          || afterLateRead.presentation !== "settled" || transports !== 1
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      releaseV2Read.resolve();
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // B (continued). A reversal fired before the spring settles commits only
  // the latest intent, and no stale completion writes back.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      // Start from the middle photograph so both directions address a real,
      // different asset. Video pointer input belongs to native controls.
      await navigateByGesture(page, STAGE, 1, V1);
      await navigateByVideoButton(page, STAGE, 1, V2);
      await navigateByVideoButton(page, STAGE, 1, I2);
      const startedFrom = await currentAsset(page);
      const abandonedIntent = I3;
      const latestIntent = V2;
      await startSampler(page, STAGE);
      // One stream: past the threshold toward I3, then back past it toward V2
      // without lifting, so the reversal really is pre-commit.
      const gesture = await reverseSwipeStage(page, STAGE, 1);
      // Wait on the committed ID, not on `data-media-presentation`. A drag
      // commit never routes through `incomingAssetId`, so the presentation
      // attribute reads "settled" for the whole gesture and that wait returns
      // on its first frame -- while the release springs, seeded with the
      // gesture's own velocity, take most of a second to converge and only
      // then run `landMediaDrag`. Reading the owner in that gap reports the
      // page the gesture started from and calls a late commit a lost one.
      const committed = await waitForSettledAsset(page, latestIntent, STAGE)
        .then(() => null, async () => await stageDiagnostic(page, STAGE));
      // Keep sampling after commit. A one-time owner read misses a transient
      // flash back to the abandoned page or an uncovered video aperture.
      const postCommitStart = await page.evaluate(() => ({
        at: Math.ceil(performance.now()), ticks: window.__qaStage?.ticks ?? null,
        unmeasurable: window.__qaStage?.unmeasurable ?? null,
      }));
      const settled = await currentAsset(page);
      const transports = await page.evaluate((selector) =>
        document.querySelector(selector).querySelectorAll("video").length, STAGE);
      // Thirty delivered browser frames preserve the old post-commit visual
      // observation window without treating elapsed wall time as evidence.
      const postCommitObserved = await page.waitForFunction((start) =>
        start !== null && window.__qaStage?.running
          && window.__qaStage.ticks - start >= 30,
      postCommitStart.ticks, { polling: "raf", timeout: 10_000 }).then(() => true, () => false);
      const stable = { first: settled.id, second: (await currentAsset(page)).id };
      const frames = await stopSamplerFrames(page);
      const postCommitFrames = frames.filter((frame) => frame.at > postCommitStart.at);
      const postCommitContinuity = gradeContinuity(postCommitFrames, { allowedAssets: [latestIntent] });
      const postCommitWrongOwner = postCommitFrames.filter((frame) => frame.currentId !== latestIntent);
      const postCommitUnmeasurable = frames.unmeasurable - postCommitStart.unmeasurable;
      // Read which decoded neighbour the stage ordered above the current
      // page at each end of the same pointer stream. This is page ordering;
      // the frame sampler below separately checks what the viewport shows.
      const orderedNeighbors = gesture.orderedNeighbors.map((entry) => entry?.id);
      const trace = await page.evaluate(() => (window.__qaStage?.gestures ?? []).slice(-80));
      const continuity = gradeContinuity(frames, { allowedAssets: [I2, I3, V2] });
      record({
        name: "story-reversal-commits-latest-intent",
        claim: "a reversal fired before the first navigation settles retargets within the same gesture and commits the reversal's own target, never the abandoned one, and leaves exactly one settled owner, one live transport and no late write-back",
        startedFrom, abandonedIntent, latestIntent, settled, transports, stable,
        gesture, orderedNeighbors, trace, committed, continuity,
        postCommitObserved, postCommitTicks: frames.ticks - postCommitStart.ticks,
        postCommitContinuity, postCommitWrongOwner: postCommitWrongOwner.slice(0, 3),
        postCommitUnmeasurable,
        sampledFrames: frames.length,
        concurrentLiveVideos: frames.filter((frame) => frame.videoCount > 1).slice(0, 2),
        failed: settled.presentation !== "settled" || !settled.ready
          || settled.id !== latestIntent
          || orderedNeighbors[0] !== abandonedIntent || orderedNeighbors[1] !== latestIntent
          || transports !== 1 || stable.first !== stable.second
          || !postCommitObserved || postCommitContinuity.failed || postCommitWrongOwner.length > 0
          || postCommitStart.unmeasurable === null || postCommitUnmeasurable !== 0
          || continuity.failed || frames.some((frame) => frame.videoCount > 1)
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // B (continued). An abandoned handoff hands the stack's presentation back.
  // A navigation's springs are running when the pointer takes the stack and
  // cancels them mid-flight. The presented identity may remain unchanged, so
  // the canceled target's aperture must be reclaimed explicitly.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      // Land on the portrait photograph, whose neighbour is a wide one. The
      // residue is only visible when the abandoned target's aperture differs
      // from the presented one's, which is the mixed-aspect-ratio case the
      // recording shows.
      const steps = [];
      for (const expected of [V1, V2, I2]) {
        steps.push(await navigateByPresentedInput(page, STAGE, 1, expected));
      }
      // The abandoned handoff only exists when the request really becomes an
      // in-flight one: a cold target stays a pending request, the stack never
      // starts a spring, and there is nothing to abandon. Wait for the wide
      // neighbour to be readable so the arrow key commits a real handoff.
      await waitForReadablePage(page, STAGE, I3);
      const beforeGrab = await stackRestState(page, STAGE);
      await startSampler(page, STAGE);
      const gesture = await grabDuringNavigation(page, STAGE);
      // The abandoned navigation must not commit, and the drag was far short
      // of its own threshold, so the presented page is still the portrait one.
      const stillPresented = await page.waitForFunction(() => {
        const pages = document.querySelector(".journey-story__media [data-story-media-pages]");
        return pages?.getAttribute("data-media-presentation") === "settled";
      }, undefined, { polling: "raf", timeout: 10_000 }).then(() => true, () => false);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      const frames = await stopSamplerFrames(page);
      const afterGrab = await stackRestState(page, STAGE);
      const settled = await currentAsset(page);
      const rest = gradeRestState(afterGrab, I2);
      // The recorded phenomenon itself: the presented page carrying an aperture
      // it was written into for a target that never arrived, while the stack
      // declares nothing in flight. Graded per frame, not read from the end
      // state -- the residue clears itself once something else happens to
      // re-derive the aperture, which is exactly why a screenshot shows
      // nothing wrong.
      const clippedWhileSettled = frames.filter((frame) =>
        frame.presentation === "settled" && frame.currentClip
        && frame.currentClip !== "none" && !/^inset\(0%\)$/.test(frame.currentClip));
      const continuity = gradeContinuity(frames, { allowedAssets: [I2, I3] });
      record({
        name: "story-abandoned-handoff-reclaims-presentation",
        claim: "a navigation abandoned by the finger that grabs the stack leaves the presented page unclipped and painted above every retained page, with the retained pages back inside the presented picture's aperture, and never leaves a residual aperture cutting the presented photograph away",
        presented: I2, steps, gesture,
        // Proof the replay exercised an in-flight handoff rather than a cold
        // pending request: the stack must have declared the target readable
        // before the arrow key, and must have moved the presented page's
        // aperture away from rest at least once during the window.
        targetReadableBeforeRequest: beforeGrab.pages
          .some((slot) => slot.id === I3 && slot.ready === "true"),
        apertureMoved: frames.some((frame) => frame.currentClip
          && frame.currentClip !== "none" && frame.currentClip !== "inset(0%)"),
        beforeGrab, afterGrab, rest, settled, stillPresented,
        sampledFrames: frames.length,
        clippedWhileSettled: { frames: clippedWhileSettled.length, first: clippedWhileSettled.slice(0, 3) },
        continuity,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: steps.some((step) => !step.ok) || !stillPresented
          || !beforeGrab.pages.some((slot) => slot.id === I3 && slot.ready === "true")
          || settled.id !== I2 || rest.failed || continuity.failed
          || clippedWhileSettled.length > 0
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------------
  // C. Entering and leaving immersive viewing stays on the same object.
  // ---------------------------------------------------------------------
  {
    const session = await createStoryPage({ mobile: false });
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      const half = await photoClickPoint(page, STAGE, 1);
      await input(page).click(half.x, half.y);
      await waitForSettledAsset(page, V1);
      const toSecondVideo = await navigateByVideoButton(page, STAGE, 1, V2);
      const toLastVisible = await navigateByVideoButton(page, STAGE, 1, I2);
      const lastVisible = await currentAsset(page);

      // Both windows observe the immersive surface, opened and closed. It
      // exists in the tree while closed, so its unmeasurable frames are counted
      // separately rather than graded as an uncovered stage -- and the window
      // has to open BEFORE the entry gesture, or the reveal it exists to watch
      // has already happened by the time recording starts.
      // Both stages are observed on the same frames, and a morph snapshot is
      // now attributable, so coverage across the surface change is graded
      // rather than excused.
      await startSampler(page, [STAGE, FULLSCREEN]);
      await page.getByRole("button", { name: "全屏查看媒体", exact: true }).click();
      await page.locator(FULLSCREEN).waitFor({ state: "visible", timeout: 10_000 });
      await waitForSettledAsset(page, I2, FULLSCREEN);
      const entryFrames = await stopSamplerFrames(page);
      const entered = await currentAsset(page, FULLSCREEN);

      await startSampler(page, [STAGE, FULLSCREEN]);
      await page.keyboard.press("Escape");
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 10_000 });
      await waitForSettledAsset(page, I2);
      const exitFrames = await stopSamplerFrames(page);
      const exited = await currentAsset(page);

      // The reveal is carried by the shared-element morph, whose snapshots are
      // View Transitions pseudo-elements rather than nodes. The sampler now
      // records which view-transition groups animate on each frame, so an
      // uncovered aperture is either owned by a running morph -- reported as
      // morphCoveredFrames -- or is a genuinely bare stage, which fails.
      const entry = gradeContinuity(entryFrames, { allowedAssets: [I2] });
      const exit = gradeContinuity(exitFrames, { allowedAssets: [I2] });
      // #489 C/V6: the destination must never draw its own picture while the
      // shared-element clone is still flying. A frame with both is the recorded
      // reveal-then-hide-then-smaller-reopen, and the coverage grade above
      // cannot see it -- a destination painted at full size reads as covered.
      const morphExposure = (frames) => frames.filter((frame) => frame.frontDrawn
        && frame.kind === "image"
        && (frame.morphs ?? []).some((name) => !String(name).startsWith("::view-transition")));
      const entryExposure = morphExposure(entryFrames);
      const exitExposure = morphExposure(exitFrames);
      record({
        name: "story-entry-exit-object-continuity",
        claim: "entering immersive viewing presents only the targeted asset and leaving restores the same last-visible asset, with no other asset owning the foreground, no second transport, no frame in which neither stage draws the picture while no shared-element morph owns it, and no frame in which the destination draws its own picture while that morph is still flying",
        entryFrames: entryFrames.length, exitFrames: exitFrames.length,
        toSecondVideo, toLastVisible, lastVisible, entered, exited, entry, exit,
        entryExposure: { frames: entryExposure.length, first: entryExposure.slice(0, 2) },
        exitExposure: { frames: exitExposure.length, first: exitExposure.slice(0, 2) },
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !toSecondVideo.ok || !toLastVisible.ok || lastVisible.id !== I2 || entered.id !== I2 || exited.id !== I2
          || entry.failed || exit.failed
          || entryExposure.length > 0 || exitExposure.length > 0
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } finally {
      await session.page.close();
    }
  }

  // #489 video fullscreen handoff: the same seeked frame and transport intent
  // survive both directions. Resize interrupts the entry morph while the
  // snapshot owns the paused picture; real Close returns to the inline video.
  {
    const session = await createStoryPage({ mobile: false });
    const progress = {};
    const name = "story-video-fullscreen-paused-rotation-roundtrip";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.inlineBefore = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.inlinePixels = await pausedVideoScreenPixels(page, STAGE);

      await startSampler(page, [STAGE, FULLSCREEN]);
      await page.locator(".journey-story__fullscreen-entry").click();
      await page.waitForFunction((asset) => {
        const clone = document.querySelector(`[data-shared-element-clone="story-fullscreen-${asset}"]`);
        const target = document.querySelector('.journey-story-fullscreen .story-media-pages__video video');
        return clone && target?.getAttribute('data-video-handoff-ready') === asset;
      }, V1, { polling: "raf", timeout: 3_000 });
      progress.readyBeforeResize = await page.evaluate(() => ({
        width: innerWidth, height: innerHeight,
        clone: document.querySelector('[data-shared-element-clone]')?.getAttribute('data-shared-element-clone') ?? null,
        targetReady: document.querySelector('.journey-story-fullscreen .story-media-pages__video video')
          ?.getAttribute('data-video-handoff-ready') ?? null,
      }));
      await page.setViewportSize({ width: 800, height: 1280 });
      progress.resizeDuringMorph = await page.evaluate(() => ({
        width: innerWidth, height: innerHeight,
      }));
      await page.locator(FULLSCREEN).waitFor({ state: "visible", timeout: 10_000 });
      await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
      await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
        .waitFor({ state: "detached", timeout: 5_000 });
      progress.entry = gradeVideoFullscreenFrames(await stopSamplerFrames(page), V1);
      progress.fullscreen = await videoHandoffState(page, FULLSCREEN);
      progress.fullscreenPixels = await pausedVideoScreenPixels(page, FULLSCREEN,
        "paused-rotation-fullscreen");

      await startSampler(page, [STAGE, FULLSCREEN]);
      progress.exitScreen = await activeCloneScreenPixels(page, V1, {
        action: async () => { progress.close = await clickFullscreenClose(page); },
        artifact: `${name}-exit`, gradeAfterDetach: true,
      });
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 10_000 });
      await waitForVideoHandoffState(page, STAGE, V1, true);
      await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
        .waitFor({ state: "detached", timeout: 5_000 });
      progress.exit = gradeVideoFullscreenFrames(await stopSamplerFrames(page), V1);
      progress.inlineAfter = await videoHandoffState(page, STAGE);
      progress.returnPixels = await pausedVideoScreenPixels(page, STAGE);
      progress.entryFrameIdentity = gradePausedFrameIdentity(progress.inlinePixels, progress.fullscreenPixels);
      progress.exitFrameIdentity = gradePausedFrameIdentity(progress.fullscreenPixels, progress.returnPixels);
      progress.entryClock = gradeVideoClock(progress.inlineBefore, progress.fullscreen, true);
      progress.exitClock = gradeVideoClock(progress.fullscreen, progress.inlineAfter, true);
      progress.returnHit = await clickReturnedVideo(page);
      record({
        name,
        claim: "a real 43% native seek and paused desktop video retain asset, time, intent and visible decoded pixels through fullscreen entry interrupted by resize and real Close; the sampled entry and exit frames keep one picture owner and the returned video receives a real click",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.readyBeforeResize.clone !== `story-fullscreen-${V1}`
          || progress.readyBeforeResize.targetReady !== V1
          || progress.readyBeforeResize.width <= progress.readyBeforeResize.height
          || progress.resizeDuringMorph.width >= progress.resizeDuringMorph.height
          || progress.inlinePixels.failed || progress.fullscreenPixels.failed || progress.returnPixels.failed
          || progress.entryFrameIdentity.failed || progress.exitFrameIdentity.failed
          || progress.exitScreen.failed
          || progress.entry.failed || progress.exit.failed || progress.entryClock.failed || progress.exitClock.failed
          || progress.returnHit.failed || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress,
        error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // Reduced motion skips travel, but a slow decoder still needs a visible
  // snapshot until the sought fullscreen frame is genuinely ready.
  {
    const session = await createStoryPage({ mobile: false, reducedMotion: "reduce" });
    const progress = {};
    const name = "story-video-fullscreen-paused-reduced-motion-roundtrip";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.before = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.beforePixels = await pausedVideoScreenPixels(page, STAGE);
      progress.delayedTarget = await prepareDelayedFullscreenTarget(page, session, 3_000);
      await startSampler(page, [STAGE, FULLSCREEN]);
      progress.entryScreen = await activeCloneScreenPixels(page, V1, {
        stationary: true, artifact: `${name}-entry`, action: async () => {
          progress.fullscreenActivation = await clickHandoffButton(page, ".journey-story__fullscreen-entry");
          await page.waitForFunction(() => {
            const clone = document.querySelector('[data-shared-element-clone^="story-fullscreen-"]');
            const target = document.querySelector('.journey-story-fullscreen .story-media-pages__video video');
            return clone && target instanceof HTMLVideoElement
              && target.readyState < HTMLMediaElement.HAVE_CURRENT_DATA;
          }, undefined, { polling: "raf", timeout: 3_000 });
          progress.delayedRequest = session.mediaDelays.find((request) =>
            request.startedAt >= progress.delayedTarget.initiatedAt) ?? null;
          progress.waiting = await page.evaluate(() => ({
            clone: document.querySelector('[data-shared-element-clone]')?.getAttribute('data-shared-element-clone') ?? null,
            targetReadyState: document.querySelector('.journey-story-fullscreen .story-media-pages__video video')?.readyState ?? null,
          }));
          progress.waiting.requestReleasedAt = progress.delayedRequest?.releasedAt ?? null;
        },
      });
      await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
      await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
        .waitFor({ state: "detached", timeout: 5_000 });
      progress.entry = gradeVideoFullscreenFrames(await stopSamplerFrames(page), V1);
      progress.fullscreen = await videoHandoffState(page, FULLSCREEN);
      progress.fullscreenPixels = await pausedVideoScreenPixels(page, FULLSCREEN);
      progress.entryFrameIdentity = gradePausedFrameIdentity(progress.beforePixels, progress.fullscreenPixels);
      progress.entryClock = gradeVideoClock(progress.before, progress.fullscreen, true);
      progress.fullscreenPoint = await presentedVideoPoint(page, FULLSCREEN);
      await startSampler(page, [STAGE, FULLSCREEN]);
      progress.close = await clickFullscreenClose(page);
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 10_000 });
      progress.after = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.exit = gradeVideoFullscreenFrames(await stopSamplerFrames(page), V1, { requireClone: false });
      progress.afterPixels = await pausedVideoScreenPixels(page, STAGE);
      progress.exitFrameIdentity = gradePausedFrameIdentity(progress.fullscreenPixels, progress.afterPixels);
      progress.exitClock = gradeVideoClock(progress.fullscreen, progress.after, true);
      progress.returnHit = await clickReturnedVideo(page);
      record({ name,
        claim: "with reduced motion, a real nonzero native seek keeps its paused V1 frame visibly composited by the sole snapshot while fullscreen decoding waits, then preserves that frame, clock and native video hit target through fullscreen and Close",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.beforePixels.failed || progress.delayedTarget.failed
          || progress.waiting.clone !== `story-fullscreen-${V1}`
          || progress.waiting.targetReadyState === null || progress.waiting.targetReadyState >= 2
          || progress.waiting.requestReleasedAt !== null
          || !progress.delayedRequest || progress.delayedRequest.outcome !== "continued"
          || progress.delayedRequest.releasedAt === null
          || progress.entryScreen.receivedAt >= progress.delayedRequest.releasedAt
          || progress.entryScreen.failed || progress.entry.failed
          || progress.fullscreenPixels.failed || progress.entryFrameIdentity.failed
          || progress.entryClock.failed || !progress.fullscreenPoint.hitIsVideo
          || progress.exit.failed || progress.afterPixels.failed || progress.exitFrameIdentity.failed
          || progress.exitClock.failed || progress.returnHit.failed
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // Resize while the hidden fullscreen decoder is genuinely stalled. The
  // snapshot may be discarded by the resize handler, so its already decoded
  // inline source must own the picture before delayed bytes can arrive.
  {
    const session = await createStoryPage({ mobile: false });
    const progress = {};
    const name = "story-video-fullscreen-paused-rotation-slow-decode";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.before = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.beforePixels = await pausedVideoScreenPixels(page, STAGE);
      progress.delayedTarget = await prepareDelayedFullscreenTarget(page, session, 2_500);
      await startSampler(page, [STAGE, FULLSCREEN]);
      progress.fullscreenActivation = await clickHandoffButton(page, ".journey-story__fullscreen-entry");
      await page.waitForFunction(() => {
        const clone = document.querySelector('[data-shared-element-clone^="story-fullscreen-"]');
        const target = document.querySelector('.journey-story-fullscreen .story-media-pages__video video');
        return clone && target instanceof HTMLVideoElement
          && target.readyState < HTMLMediaElement.HAVE_CURRENT_DATA;
      }, undefined, { polling: "raf", timeout: 3_000 });
      progress.delayedRequest = session.mediaDelays.find((request) =>
        request.startedAt >= progress.delayedTarget.initiatedAt) ?? null;
      await page.evaluate(() => {
        window.__qaVideoResize = null;
        window.addEventListener("resize", () => {
          window.__qaVideoResize = {
            wallAt: Date.now(),
            clone: document.querySelector('[data-shared-element-clone]')?.getAttribute('data-shared-element-clone') ?? null,
            targetReadyState: document.querySelector('.journey-story-fullscreen .story-media-pages__video video')?.readyState ?? null,
          };
        }, { capture: true, once: true });
      });
      progress.atResize = await page.evaluate(() => ({
        width: innerWidth, height: innerHeight,
        clone: document.querySelector('[data-shared-element-clone]')?.getAttribute('data-shared-element-clone') ?? null,
        targetReadyState: document.querySelector('.journey-story-fullscreen .story-media-pages__video video')?.readyState ?? null,
      }));
      await page.setViewportSize({ width: 800, height: 1280 });
      progress.afterResizeViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      await page.waitForFunction(() => window.__qaVideoResize !== null,
        undefined, { polling: "raf", timeout: 3_000 });
      progress.resizeEvent = await page.evaluate(() => window.__qaVideoResize);
      await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
        .waitFor({ state: "detached", timeout: 5_000 });
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 5_000 });
      progress.after = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.coverage = gradeVideoFullscreenFrames(await stopSamplerFrames(page), V1);
      progress.afterPixels = await pausedVideoScreenPixels(page, STAGE);
      progress.frameIdentity = gradePausedFrameIdentity(progress.beforePixels, progress.afterPixels);
      progress.clock = gradeVideoClock(progress.before, progress.after, true);
      progress.returnPoint = await presentedVideoPoint(page, STAGE);
      const deadline = Date.now() + 3_000;
      while (!progress.delayedRequest?.outcome && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      progress.afterLateRelease = await videoHandoffState(page, STAGE);
      progress.afterLatePixels = await pausedVideoScreenPixels(page, STAGE);
      progress.lateFrameIdentity = gradePausedFrameIdentity(progress.beforePixels, progress.afterLatePixels);
      progress.lateClock = gradeVideoClock(progress.before, progress.afterLateRelease, true);
      progress.fullscreenHiddenAfterLateRelease = await page.locator(FULLSCREEN).isHidden();
      progress.returnHit = await clickReturnedVideo(page);
      record({ name,
        claim: "rotating while the fullscreen target is still undecoded returns to the same paused seeked V1 frame with continuous coverage and native hit target; late decoder bytes do not reopen or replace it",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.beforePixels.failed || progress.delayedTarget.failed
          || progress.atResize.width <= progress.atResize.height
          || progress.atResize.clone !== `story-fullscreen-${V1}`
          || progress.atResize.targetReadyState === null || progress.atResize.targetReadyState >= 2
          || progress.resizeEvent?.targetReadyState === null || progress.resizeEvent?.targetReadyState >= 2
          || progress.afterResizeViewport.width >= progress.afterResizeViewport.height
          || progress.coverage.failed || progress.afterPixels.failed || progress.frameIdentity.failed
          || progress.clock.failed || !progress.returnPoint.hitIsVideo || !progress.returnPoint.controls
          || !progress.delayedRequest || progress.delayedRequest.releasedAt === null
          || progress.delayedRequest.startedAt > progress.resizeEvent?.wallAt
          || progress.delayedRequest.releasedAt <= progress.resizeEvent?.wallAt
          || progress.delayedRequest.outcome !== "continued"
          || progress.afterLateRelease.id !== V1 || progress.afterLateRelease.asset !== V1
          || progress.afterLateRelease.src !== progress.before.src
          || progress.afterLatePixels.failed || progress.lateFrameIdentity.failed || progress.lateClock.failed
          || !progress.fullscreenHiddenAfterLateRelease || progress.returnHit.failed
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // Normal playing handoff and a delayed destination reversed while it still
  // lacks a decoded frame. Both use actual mobile touch and Browser Back.
  for (const rapidReverse of [false, true]) {
    const session = await createStoryPage({ mobile: true });
    const progress = { rapidReverse };
    const name = rapidReverse
      ? "story-video-fullscreen-playing-slow-decode-rapid-back"
      : "story-video-fullscreen-playing-roundtrip-back";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.08 });
      progress.remainingAfterSeek = progress.seek.after?.duration - progress.seek.after?.time;
      if (progress.seek.failed || !Number.isFinite(progress.remainingAfterSeek)
        || progress.remainingAfterSeek < 4) {
        throw new Error(`playing handoff needs a real early seek with four seconds left: ${JSON.stringify({
          failed: progress.seek.failed, remaining: progress.remainingAfterSeek,
          time: progress.seek.after?.time, duration: progress.seek.after?.duration,
        })}`);
      }
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.play = await startStoryVideoPlayback(page, true);
      if (progress.play.failed) throw new Error(`source playback did not start: ${progress.play.reason}`);
      progress.inlineBefore = await videoHandoffState(page, STAGE);
      progress.remainingAtHandoff = progress.inlineBefore.duration - progress.inlineBefore.time;
      if (!Number.isFinite(progress.remainingAtHandoff) || progress.remainingAtHandoff < 3.5) {
        throw new Error(`playing source lacks time for fullscreen roundtrip: ${progress.remainingAtHandoff}`);
      }
      if (rapidReverse) progress.delayedTarget = await prepareDelayedFullscreenTarget(page, session, 650);
      await revealStoryViewingOptions(page);
      await startSampler(page, [STAGE, FULLSCREEN]);
      const enterFullscreen = async () => {
        progress.fullscreenActivation = await clickHandoffButton(page, ".journey-story__mobile-media-fullscreen");
        progress.handoffClickedAt = await page.evaluate(() => window.__qaStage?.handoffSource?.wallAt ?? null);
        await page.waitForFunction(() => {
          const stack = window.history.state?.__startripsMobileSurfaceStack;
          return Array.isArray(stack) && stack.at(-1)?.startsWith("story-media-surface:");
        }, undefined, { polling: "raf", timeout: 3_000 });
      };
      if (rapidReverse) await enterFullscreen();
      else progress.entryScreen = await activeCloneScreenPixels(page, V1, {
        action: enterFullscreen, artifact: `${name}-entry`,
      });
      if (rapidReverse) {
        await page.waitForFunction(() => Boolean(document.querySelector(
          '[data-shared-element-clone^="story-fullscreen-"]'))
          && (document.querySelector('.journey-story-fullscreen .story-media-pages__video video')?.readyState ?? 4) < 2,
        undefined, { polling: "raf", timeout: 3_000 });
        progress.entryCloneObserved = true;
      } else {
        await page.locator(FULLSCREEN).waitFor({ state: "visible", timeout: 10_000 });
        await waitForVideoHandoffState(page, FULLSCREEN, V1, false);
        await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
          .waitFor({ state: "detached", timeout: 5_000 });
        const entryFrames = await stopSamplerFrames(page);
        progress.entry = gradeVideoFullscreenFrames(entryFrames, V1);
        progress.fullscreen = await videoHandoffState(page, FULLSCREEN);
        progress.entryClock = gradeVideoClock(progress.inlineBefore, progress.fullscreen, false);
        progress.fullscreenPoint = await presentedVideoPoint(page, FULLSCREEN);
        progress.fullscreenFrame = await awaitPresentedVideoFrame(page, FULLSCREEN);
        progress.fullscreenPlayback = await samplePlayback(page, FULLSCREEN, { samples: 2, everyMs: 180 });
        await startSampler(page, [STAGE, FULLSCREEN]);
      }
      // Same-document browser history traversal exercises the real mobile Back
      // contract; dispatching a popstate event would bypass that ownership.
      const goBack = async () => {
        progress.back = await page.evaluate((mustStillBeUnready) => {
          const cloneAtBack = Boolean(document.querySelector('[data-shared-element-clone^="story-fullscreen-"]'));
          const targetReadyState = document.querySelector('.journey-story-fullscreen .story-media-pages__video video')?.readyState ?? null;
          const stack = window.history.state?.__startripsMobileSurfaceStack ?? null;
          const at = Date.now();
          if (mustStillBeUnready && (!cloneAtBack || targetReadyState === null || targetReadyState >= 2)) {
            return { triggered: false, cloneAtBack, targetReadyState, stack, at };
          }
          window.history.back();
          return { triggered: true, cloneAtBack, targetReadyState, stack, at };
        }, rapidReverse);
        if (!progress.back.triggered) throw new Error(`Back missed the unready clone: ${JSON.stringify(progress.back)}`);
      };
      if (rapidReverse) await goBack();
      else progress.exitScreen = await activeCloneScreenPixels(page, V1, {
        action: goBack, artifact: `${name}-exit`,
      });
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 10_000 });
      await waitForVideoHandoffState(page, STAGE, V1, false);
      await page.locator('[data-shared-element-clone^="story-fullscreen-"]')
        .waitFor({ state: "detached", timeout: 5_000 });
      const exitFrames = await stopSamplerFrames(page);
      progress.exit = gradeVideoFullscreenFrames(exitFrames, V1);
      if (rapidReverse) {
        progress.targetUnreadyWithClone = exitFrames.filter((frame) => frame.videoClone?.painted
          && frame.surfaces?.some((surface) => surface.root === FULLSCREEN
            && !surface.videoVisuals?.video?.ready)).length;
        const deadline = Date.now() + 2_000;
        let delayed = session.mediaDelays.find((request) => request.startedAt >= progress.delayedTarget.initiatedAt);
        while (delayed && delayed.releasedAt === null && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        progress.delayedRequest = delayed ?? null;
      }
      progress.inlineAfter = await videoHandoffState(page, STAGE);
      progress.exitClock = gradeVideoClock(rapidReverse ? progress.inlineBefore : progress.fullscreen,
        progress.inlineAfter, false);
      progress.inlineFrame = await awaitPresentedVideoFrame(page, STAGE);
      progress.inlinePlayback = await samplePlayback(page, STAGE, { samples: 2, everyMs: 180 });
      progress.returnHit = await clickReturnedVideo(page);
      record({
        name,
        claim: rapidReverse
          ? "a held fullscreen decoder is still unready under the active clone when real Browser Back fires; the original seeked video, native settings and playing clock recover with no stale paint"
          : "a real early native seek with four seconds remaining retains the same playing video, native settings and clock through mobile fullscreen and Browser Back; clone pixels match the composited picture and the returned transport receives a real touch",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.remainingAfterSeek < 4 || progress.remainingAtHandoff < 3.5 || progress.play.failed
          || progress.play.pressed !== "true" || progress.inlineBefore.paused
          || progress.entry?.failed || progress.entryClock?.failed || progress.fullscreenFrame?.failed
          || (rapidReverse && (progress.delayedTarget.failed || progress.handoffClickedAt === null
            || !progress.delayedRequest || progress.delayedRequest.startedAt > progress.back.at
            || progress.delayedRequest.releasedAt <= progress.handoffClickedAt
            || progress.delayedRequest.releasedAt <= progress.back.at
            || progress.targetUnreadyWithClone === 0))
          || progress.entryScreen?.failed || progress.exitScreen?.failed
          || (progress.fullscreenPoint && !progress.fullscreenPoint.hitIsVideo)
          || (rapidReverse && !progress.back.cloneAtBack)
          || (progress.fullscreenPlayback && (!progress.fullscreenPlayback.advanced || !progress.fullscreenPlayback.monotonic))
          || progress.exit.failed || progress.exitClock.failed || progress.inlineFrame.failed
          || !progress.inlinePlayback.advanced || !progress.inlinePlayback.monotonic
          || progress.returnHit.failed || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // A target that remains unready past the handoff deadline must not poison
  // the already readable paused frame. Observe recovery before the held bytes arrive.
  {
    const session = await createStoryPage({ mobile: true });
    const progress = {};
    const name = "story-video-fullscreen-decode-timeout-preserves-source";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.before = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.beforeControls = await readNativeControls(page, STAGE);
      progress.beforePixels = await pausedVideoScreenPixels(page, STAGE, "decode-timeout-before");
      progress.delayedTarget = await prepareDelayedFullscreenTarget(page, session, 9_500);
      await revealStoryViewingOptions(page);
      await startSampler(page, [STAGE, FULLSCREEN]);
      progress.fullscreenActivation = await clickHandoffButton(page, ".journey-story__mobile-media-fullscreen");
      progress.clickedAt = await page.evaluate(() => window.__qaStage?.handoffSource?.wallAt ?? null);
      await page.waitForFunction((clickedAt) => {
        if (!clickedAt || Date.now() - clickedAt < 8_000) return false;
        return !document.querySelector('[data-shared-element-clone^="story-fullscreen-"]');
      }, progress.clickedAt, { polling: "raf", timeout: 11_000 });
      progress.recoveredAt = Date.now();
      const frames = await stopSamplerFrames(page);
      progress.continuity = gradeVideoFullscreenFrames(frames, V1);
      progress.delayedRequest = session.mediaDelays.find((request) =>
        request.startedAt >= progress.delayedTarget.initiatedAt) ?? null;
      progress.resource = await page.evaluate(({ inline, fullscreen }) => {
        const inlineRoot = document.querySelector(inline);
        const fullRoot = document.querySelector(fullscreen);
        const source = inlineRoot?.querySelector(".story-media-pages__video video");
        const sourcePage = inlineRoot?.querySelector('[data-media-page="current"]');
        const activeRoot = fullRoot && !fullRoot.hidden && getComputedStyle(fullRoot).display !== "none"
          ? fullRoot : inlineRoot;
        const activeVideo = activeRoot?.querySelector(".story-media-pages__video video");
        return {
          inlineVisible: Boolean(inlineRoot && getComputedStyle(inlineRoot).display !== "none"),
          fullscreenVisible: activeRoot === fullRoot,
          sourceSrc: source?.getAttribute("src") ?? null,
          sourceCurrentSrc: source instanceof HTMLVideoElement ? source.currentSrc : null,
          sourceReady: source instanceof HTMLVideoElement && source.readyState >= 2,
          sourcePageReady: sourcePage?.getAttribute("data-media-page-ready") === "true",
          sourceId: sourcePage?.getAttribute("data-media-page-id") ?? null,
          activeReady: activeVideo instanceof HTMLVideoElement && activeVideo.readyState >= 2,
          activeControls: activeVideo instanceof HTMLVideoElement && activeVideo.controls,
          errorText: [...document.querySelectorAll(".journey-story__media-state.is-error")]
            .map((node) => node.textContent?.trim().slice(0, 160)),
          cloneCount: document.querySelectorAll("[data-shared-element-clone]").length,
          targetReadProbe: window.__qaTargetReadProbe ?? null,
        };
      }, { inline: STAGE, fullscreen: FULLSCREEN });
      const activeRoot = progress.resource.fullscreenVisible ? FULLSCREEN : STAGE;
      progress.recovered = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.recoveredControls = await readNativeControls(page, STAGE);
      progress.recoveredPixels = await pausedVideoScreenPixels(page, STAGE, "decode-timeout-recovered");
      progress.recoveredFrame = gradePausedFrameIdentity(progress.beforePixels, progress.recoveredPixels);
      progress.recoveryClock = gradeVideoClock(progress.before, progress.recovered, true);
      progress.activePoint = await presentedVideoPoint(page, activeRoot).catch((error) => ({
        error: error instanceof Error ? error.message : String(error), hitIsVideo: false,
      }));
      if (progress.activePoint.hitIsVideo && progress.resource.activeReady) {
        // The recovery path must offer a usable transport. A first touch may
        // reveal Chromium controls or start playback; otherwise tap Play.
        await input(page).click(progress.activePoint.x, progress.activePoint.y);
        let state = await videoHandoffState(page, activeRoot);
        if (state.paused) {
          const controls = await nativeControls(page, activeRoot);
          const play = playEntry(controls);
          progress.playControl = play ?? { error: "native Play unavailable", panel: controls.panel };
          if (play?.reachable && play.name.toLowerCase() === "play") {
            await input(page).click(play.x, play.y);
            state = await videoHandoffState(page, activeRoot);
          }
        }
        progress.afterActivation = state;
        progress.resumedFromSeek = state.time >= progress.recovered.time - 0.18;
        progress.playback = await samplePlayback(page, activeRoot, { samples: 2, everyMs: 180 });
        progress.assetAfterActivation = await currentAsset(page, activeRoot);
      }
      const deadline = Date.now() + 2_000;
      while (!progress.delayedRequest?.outcome && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      progress.afterLateRelease = await page.evaluate(async ({ inline, fullscreen }) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const sourceRoot = document.querySelector(inline);
        const fullRoot = document.querySelector(fullscreen);
        return {
          sourceSrc: sourceRoot?.querySelector(".story-media-pages__video video")?.getAttribute("src") ?? null,
          sourceAsset: sourceRoot?.querySelector(".story-media-pages__video video")?.getAttribute("data-shared-media-id") ?? null,
          sourceId: sourceRoot?.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id") ?? null,
          fullscreenVisible: Boolean(fullRoot && !fullRoot.hidden && getComputedStyle(fullRoot).display !== "none"),
          errorCount: document.querySelectorAll(".journey-story__media-state.is-error").length,
        };
      }, { inline: STAGE, fullscreen: FULLSCREEN });
      record({ name,
        claim: "when the hidden destination remains undecoded past eight seconds, the same paused seeked V1 frame, URL and native controls recover on the inline stage before delayed bytes arrive; Play then advances from that frame without an error state",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.beforePixels.failed || progress.recoveredPixels.failed
          || progress.recoveredFrame.failed || progress.recoveryClock.failed
          || progress.delayedTarget.failed || !progress.clickedAt
          || progress.recoveredAt - progress.clickedAt < 8_000
          || !progress.delayedRequest || progress.delayedRequest.releasedAt <= progress.recoveredAt
          || !progress.resource.targetReadProbe
          || (progress.resource.targetReadProbe.readyAt !== null
            && progress.resource.targetReadProbe?.readyAt <= progress.clickedAt + 8_000)
          || progress.continuity.failed || progress.resource.cloneCount !== 0
          || progress.resource.sourceId !== V1 || !progress.resource.sourcePageReady
          || !progress.resource.sourceSrc?.endsWith(CLIP)
          || progress.resource.errorText.length > 0
          || progress.resource.fullscreenVisible
          || !progress.activePoint.hitIsVideo || !progress.resource.activeReady
          || !progress.resource.activeControls
          || progress.afterActivation?.paused !== false
          || !progress.resumedFromSeek
          || !progress.playback?.advanced || !progress.playback?.monotonic
          || progress.assetAfterActivation?.id !== V1
          || progress.afterLateRelease.sourceId !== V1
          || progress.afterLateRelease.sourceAsset !== V1
          || progress.afterLateRelease.sourceSrc !== progress.resource.sourceSrc
          || progress.delayedRequest.outcome !== "continued"
          || progress.afterLateRelease.fullscreenVisible !== progress.resource.fullscreenVisible
          || progress.afterLateRelease.errorCount !== 0
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // A short signed read expires while the viewer is paused at a real native
  // seek. Hold both the renewal response and its video bytes so the old frame
  // has to remain on screen until the new source reaches the same media time.
  {
    const session = await createStoryPage({ mobile: false, renewPausedVideo: true });
    const progress = {};
    const name = "story-paused-video-signed-read-renewal";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.before = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.beforePixels = await pausedVideoScreenPixels(page, STAGE);
      progress.renewalRead = await waitForFixture(session.renewal.readStarted, 28_000, "signed-read renewal");
      progress.duringRead = await videoHandoffState(page, STAGE);
      await startSampler(page, STAGE);
      session.renewal.releaseRead();
      progress.renewalBytes = await waitForFixture(session.renewal.byteStarted, 5_000, "renewed video bytes");
      await page.waitForFunction(() => {
        const stage = document.querySelector('.journey-story__media [data-story-media-pages]');
        const video = stage?.querySelector('.story-media-pages__video video');
        const frame = stage?.querySelector('[data-media-page="current"] canvas');
        return video instanceof HTMLVideoElement && video.hidden
          && video.getAttribute('src')?.includes('storyRenewal=2')
          && frame instanceof HTMLCanvasElement && frame.width > 0 && frame.height > 0;
      }, undefined, { polling: "raf", timeout: 4_000 });
      progress.held = await heldRenewalFramePixels(page, STAGE);
      progress.fullscreenDisabledWhileHeld = await page.locator('.journey-story__fullscreen-entry').isDisabled();
      session.renewal.releaseBytes();
      progress.after = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.continuity = gradeContinuity(await stopSamplerFrames(page), { allowedAssets: [V1] });
      progress.afterPixels = await pausedVideoScreenPixels(page, STAGE);
      progress.renewedFrame = gradePausedFrameIdentity(progress.beforePixels, progress.afterPixels);
      progress.afterPoint = await presentedVideoPoint(page, STAGE);
      progress.fullscreenActivation = await clickHandoffButton(page, '.journey-story__fullscreen-entry');
      progress.fullscreen = await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
      await waitForPresentedVideoHit(page, FULLSCREEN, V1);
      progress.fullscreenPixels = await pausedVideoScreenPixels(page, FULLSCREEN);
      progress.fullscreenFrame = gradePausedFrameIdentity(progress.afterPixels, progress.fullscreenPixels);
      progress.close = await clickFullscreenClose(page);
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 10_000 });
      progress.returned = await waitForVideoHandoffState(page, STAGE, V1, true);
      await waitForPresentedVideoHit(page, STAGE, V1);
      progress.returnedPixels = await pausedVideoScreenPixels(page, STAGE);
      progress.returnedFrame = gradePausedFrameIdentity(progress.fullscreenPixels, progress.returnedPixels);
      progress.returnHit = await clickReturnedVideo(page);
      const near = (left, right) => Number.isFinite(left) && Number.isFinite(right)
        && Math.abs(left - right) <= 0.18;
      record({ name,
        claim: "a short signed read renews after real native seek and pause; a delayed URL and delayed bytes retain the old composited frame, then the single video seeks to the same time before fullscreen and Close return the same hit target",
        ...progress, renewalReads: session.renewal.reads, renewalBytes: session.renewal.bytes,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.beforePixels.failed || progress.held.failed || progress.continuity.failed
          || progress.renewedFrame.failed || progress.fullscreenFrame.failed || progress.returnedFrame.failed
          || progress.renewalRead.count !== 2 || progress.renewalRead.releasedAt === null
          || progress.renewalBytes.releasedAt === null
          || progress.duringRead.src !== progress.before.src
          || !near(progress.duringRead.time, progress.before.time) || !progress.duringRead.paused
          || progress.held.currentId !== V1 || !progress.held.videoSrc?.includes('storyRenewal=2')
          || !progress.fullscreenDisabledWhileHeld
          || progress.after.src === progress.before.src || !progress.after.src?.includes('storyRenewal=2')
          || !near(progress.after.time, progress.before.time) || !progress.after.paused
          || progress.after.muted !== progress.before.muted
          || Math.abs(progress.after.volume - progress.before.volume) > 0.001
          || Math.abs(progress.after.playbackRate - progress.before.playbackRate) > 0.001
          || !progress.afterPoint.hitIsVideo || !progress.afterPoint.controls
          || progress.fullscreen.src !== progress.after.src
          || !near(progress.fullscreen.time, progress.after.time) || !progress.fullscreen.paused
          || progress.returned.src !== progress.after.src
          || !near(progress.returned.time, progress.after.time) || !progress.returned.paused
          || progress.returnHit.failed
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      session.renewal.releaseRead();
      session.renewal.releaseBytes();
      await session.page.close();
    }
  }

  for (const { failure, sameUrl } of [
    { failure: "read", sameUrl: false },
    { failure: "bytes", sameUrl: false },
    { failure: "bytes", sameUrl: true },
  ]) {
    const session = await createStoryPage({ mobile: false, renewPausedVideo: true,
      renewalReadFailure: failure === "read", renewalByteFailure: failure === "bytes",
      renewalSameUrlRetry: sameUrl });
    const progress = { failure, sameUrl };
    const name = `story-paused-video-renewal-${failure}-${sameUrl ? "same-url-" : ""}failure-retry`;
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.before = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.beforePixels = await pausedVideoScreenPixels(page, STAGE);
      progress.renewalRead = await waitForFixture(session.renewal.readStarted, 28_000, "failing signed-read renewal");
      session.renewal.releaseRead();
      if (failure === "bytes") {
        progress.renewalBytes = await waitForFixture(session.renewal.byteStarted, 5_000, "failing video bytes");
        session.renewal.releaseBytes();
      }
      const notice = page.locator(`${STAGE} .journey-story__media-state.is-over-media[role="alert"]`);
      await notice.waitFor({ state: "visible", timeout: 8_000 });
      progress.errorFrame = await heldRenewalFramePixels(page, STAGE,
        { videoHidden: failure === "bytes" });
      progress.noWaitingCoverAtError = await page.locator(`${STAGE} .starlight-media-state.is-waiting`).count() === 0;
      if (sameUrl) await page.evaluate(() => {
        const video = document.querySelector('.journey-story__media .story-media-pages__video video');
        if (!(video instanceof HTMLVideoElement)) throw new Error("no persistent video before same-URL Retry");
        window.__qaSameUrlRetryVideo = video;
        window.__qaSameUrlRetryLoadStarts = 0;
        video.addEventListener("loadstart", () => { window.__qaSameUrlRetryLoadStarts += 1; });
      });
      progress.retryClick = await clickHandoffButton(page,
        `${STAGE} .journey-story__media-state.is-over-media[role="alert"] button`);
      progress.retryRead = await waitForFixture(session.renewal.retryReadStarted, 5_000, "retry signed read");
      progress.retryingLabel = await notice.locator("button").textContent();
      progress.retryReadFrame = await heldRenewalFramePixels(page, STAGE,
        { videoHidden: failure === "bytes" });
      progress.noWaitingCoverDuringRetry = await page.locator(`${STAGE} .starlight-media-state.is-waiting`).count() === 0;
      session.renewal.releaseRetryRead();
      progress.retryBytes = await waitForFixture(session.renewal.retryByteStarted, 5_000, "retry video bytes");
      if (sameUrl) {
        await page.waitForFunction(() => window.__qaSameUrlRetryLoadStarts > 0,
          undefined, { polling: "raf", timeout: 4_000 });
        progress.sameUrlTransport = await page.evaluate(() => ({
          sameNode: document.querySelector('.journey-story__media .story-media-pages__video video')
            === window.__qaSameUrlRetryVideo,
          loadStarts: window.__qaSameUrlRetryLoadStarts,
        }));
      }
      await page.waitForFunction((expectedToken) => {
        const stage = document.querySelector('.journey-story__media [data-story-media-pages]');
        const video = stage?.querySelector('.story-media-pages__video video');
        return video instanceof HTMLVideoElement && video.hidden
          && video.getAttribute('src')?.includes(`storyRenewal=${expectedToken}`);
      }, sameUrl ? 2 : 3, { polling: "raf", timeout: 4_000 });
      progress.retryByteFrame = await heldRenewalFramePixels(page, STAGE);
      session.renewal.releaseRetryBytes();
      progress.after = await waitForVideoHandoffState(page, STAGE, V1, true);
      await notice.waitFor({ state: "hidden", timeout: 4_000 });
      progress.noticeCleared = await notice.count() === 0;
      progress.afterPixels = await pausedVideoScreenPixels(page, STAGE);
      progress.frameIdentity = gradePausedFrameIdentity(progress.beforePixels, progress.afterPixels);
      progress.afterPoint = await presentedVideoPoint(page, STAGE);
      if (sameUrl) progress.returnHit = await clickReturnedVideo(page);
      progress.unexpectedConsoleErrors = session.consoleErrors.filter((message) => !message.includes("503"));
      record({ name,
        claim: sameUrl
          ? "a failed renewed video byte request survives a trusted Retry that receives the same signed URL; the same transport reloads real bytes, holds the old frame and time, clears the notice, and receives a real click"
          : "a real expired paused video survives either a failed signed-read request or failed renewed bytes; a trusted Retry click leaves its original frame visible through the delayed retry request and bytes, then restores the same native time and hit target",
        ...progress, renewalReads: session.renewal.reads, renewalBytes: session.renewal.bytes,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.beforePixels.failed || progress.errorFrame.failed
          || progress.retryReadFrame.failed || progress.retryByteFrame.failed
          || progress.frameIdentity.failed || !progress.noWaitingCoverAtError
          || !progress.noWaitingCoverDuringRetry || !progress.retryClick.hit.hitButton
          || progress.retryingLabel?.trim() !== "正在重试…"
          || progress.renewalRead.outcome !== (failure === "read" ? "failed" : "ready")
          || (failure === "bytes" && progress.renewalBytes?.outcome !== "failed")
          || progress.retryRead.count !== 3 || progress.retryRead.outcome !== "ready"
          || progress.retryBytes.outcome !== "continued"
          || !progress.noticeCleared
          || (sameUrl
            ? progress.retryRead.url !== progress.renewalRead.url
              || progress.retryBytes.url !== progress.renewalBytes.url
              || progress.after.src !== progress.retryBytes.url
              || !progress.sameUrlTransport?.sameNode || progress.sameUrlTransport?.loadStarts < 1
              || progress.returnHit?.failed
            : !progress.after.src?.includes("storyRenewal=3"))
          || !progress.after.paused
          || Math.abs(progress.after.time - progress.before.time) > 0.18
          || !progress.afterPoint.hitIsVideo || !progress.afterPoint.controls
          || progress.unexpectedConsoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      session.renewal.releaseRead();
      session.renewal.releaseBytes();
      session.renewal.releaseRetryRead();
      session.renewal.releaseRetryBytes();
      await session.page.close();
    }
  }

  // The visible fullscreen stage must renew its own paused transport. Holding
  // both the signature and the bytes proves that the old video remains the
  // native target during the request and its decoded frame covers the decode.
  {
    const session = await createStoryPage({ mobile: false, renewPausedVideo: true });
    const progress = {};
    const name = "story-paused-video-fullscreen-live-renewal";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.before = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.beforePixels = await pausedVideoScreenPixels(page, STAGE);
      progress.fullscreenActivation = await clickHandoffButton(page, ".journey-story__fullscreen-entry");
      progress.fullscreen = await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
      await waitForPresentedVideoHit(page, FULLSCREEN, V1);
      progress.fullscreenPixels = await pausedVideoScreenPixels(page, FULLSCREEN);
      progress.fullscreenFrame = gradePausedFrameIdentity(progress.beforePixels, progress.fullscreenPixels);
      progress.renewalRead = await waitForFixture(session.renewal.readStarted, 28_000,
        "fullscreen signed-read renewal");
      progress.duringRead = await videoHandoffState(page, FULLSCREEN);
      progress.duringReadPoint = await presentedVideoPoint(page, FULLSCREEN);
      await startSampler(page, FULLSCREEN);
      session.renewal.releaseRead();
      progress.renewalBytes = await waitForFixture(session.renewal.byteStarted, 5_000,
        "fullscreen renewed video bytes");
      await page.waitForFunction(() => {
        const stage = document.querySelector('.journey-story-fullscreen [data-story-media-pages]');
        const video = stage?.querySelector('.story-media-pages__video video');
        const frame = stage?.querySelector('[data-media-page="current"] canvas');
        return video instanceof HTMLVideoElement && video.hidden
          && video.getAttribute('src')?.includes('storyRenewal=2')
          && frame instanceof HTMLCanvasElement && frame.width > 0 && frame.height > 0;
      }, undefined, { polling: "raf", timeout: 4_000 });
      progress.held = await heldRenewalFramePixels(page, FULLSCREEN);
      session.renewal.releaseBytes();
      progress.after = await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
      progress.continuity = gradeContinuity(await stopSamplerFrames(page), { allowedAssets: [V1] });
      progress.afterPixels = await pausedVideoScreenPixels(page, FULLSCREEN);
      progress.renewedFrame = gradePausedFrameIdentity(progress.fullscreenPixels, progress.afterPixels);
      progress.afterPoint = await presentedVideoPoint(page, FULLSCREEN);
      progress.close = await clickFullscreenClose(page);
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 10_000 });
      progress.returned = await waitForVideoHandoffState(page, STAGE, V1, true);
      await waitForPresentedVideoHit(page, STAGE, V1);
      progress.returnedPixels = await pausedVideoScreenPixels(page, STAGE);
      progress.returnedFrame = gradePausedFrameIdentity(progress.afterPixels, progress.returnedPixels);
      progress.returnHit = await clickReturnedVideo(page);
      const near = (left, right) => Number.isFinite(left) && Number.isFinite(right)
        && Math.abs(left - right) <= 0.18;
      record({ name,
        claim: "an expired paused fullscreen video renews in the visible stage: signed request keeps the old native target, byte decode keeps its frame painted, and completion plus Close retain time, settings and native hit ownership",
        ...progress, renewalReads: session.renewal.reads, renewalBytes: session.renewal.bytes,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.beforePixels.failed || progress.fullscreenFrame.failed
          || progress.returnedFrame.failed || progress.held.failed || progress.renewedFrame.failed
          || progress.continuity.failed || !progress.duringReadPoint.hitIsVideo
          || progress.renewalRead.count !== 2 || progress.renewalRead.releasedAt === null
          || progress.renewalBytes.releasedAt === null
          || progress.duringRead.src !== progress.fullscreen.src
          || !near(progress.duringRead.time, progress.fullscreen.time) || !progress.duringRead.paused
          || !progress.held.videoSrc?.includes("storyRenewal=2")
          || !progress.after.src?.includes("storyRenewal=2")
          || !near(progress.after.time, progress.fullscreen.time) || !progress.after.paused
          || progress.after.muted !== progress.before.muted
          || Math.abs(progress.after.volume - progress.before.volume) > 0.001
          || Math.abs(progress.after.playbackRate - progress.before.playbackRate) > 0.001
          || !progress.afterPoint.hitIsVideo || !progress.afterPoint.controls
          || progress.returned.src !== progress.after.src
          || !near(progress.returned.time, progress.after.time) || !progress.returned.paused
          || progress.returnHit.failed
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      session.renewal.releaseRead();
      session.renewal.releaseBytes();
      await session.page.close();
    }
  }

  // Close while the refreshed fullscreen bytes are still pending. Inline must
  // receive the visible retained bitmap and the intended native time before
  // fullscreen disappears; the delayed bytes may complete afterward.
  {
    const session = await createStoryPage({ mobile: false, renewPausedVideo: true });
    const progress = {};
    const name = "story-fullscreen-close-during-renewal-bytes";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.enter = await clickHandoffButton(page, ".journey-story__fullscreen-entry");
      progress.before = await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
      await waitForPresentedVideoHit(page, FULLSCREEN, V1);
      progress.beforePixels = await pausedVideoScreenPixels(page, FULLSCREEN);
      progress.renewalRead = await waitForFixture(session.renewal.readStarted, 28_000,
        "fullscreen renewal before Close");
      session.renewal.releaseRead();
      progress.renewalBytes = await waitForFixture(session.renewal.byteStarted, 5_000,
        "fullscreen renewed bytes before Close");
      await page.waitForFunction(() => {
        const stage = document.querySelector('.journey-story-fullscreen [data-story-media-pages]');
        const video = stage?.querySelector('.story-media-pages__video video');
        return video instanceof HTMLVideoElement && video.hidden
          && stage?.querySelector('[data-media-page="current"] canvas:not([hidden])');
      }, undefined, { polling: "raf", timeout: 4_000 });
      progress.fullscreenHeld = await heldRenewalFramePixels(page, FULLSCREEN);
      progress.close = await clickFullscreenClose(page);
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 4_000 });
      progress.inlineHeld = await heldRenewalFramePixels(page, STAGE);
      session.renewal.releaseBytes();
      progress.returned = await waitForVideoHandoffState(page, STAGE, V1, true);
      await waitForPresentedVideoHit(page, STAGE, V1);
      progress.returnedPixels = await pausedVideoScreenPixels(page, STAGE);
      progress.returnedFrame = gradePausedFrameIdentity(progress.beforePixels, progress.returnedPixels);
      progress.returnedPoint = await presentedVideoPoint(page, STAGE);
      const near = (left, right) => Number.isFinite(left) && Number.isFinite(right)
        && Math.abs(left - right) <= 0.18;
      record({ name,
        claim: "Close during delayed fullscreen renewal bytes immediately returns the same painted frame to Story, then the single inline video restores its paused time and native click target",
        ...progress, renewalReads: session.renewal.reads, renewalBytes: session.renewal.bytes,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.beforePixels.failed || progress.fullscreenHeld.failed
          || progress.inlineHeld.failed || progress.returnedFrame.failed
          || progress.renewalRead.count !== 2 || progress.renewalBytes.releasedAt === null
          || !progress.returned.src?.includes("storyRenewal=2")
          || !near(progress.returned.time, progress.before.time) || !progress.returned.paused
          || !progress.returnedPoint.hitIsVideo || !progress.returnedPoint.controls
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      session.renewal.releaseRead();
      session.renewal.releaseBytes();
      await session.page.close();
    }
  }

  for (const failure of ["read", "bytes"]) {
    const session = await createStoryPage({ mobile: false, renewPausedVideo: true,
      renewalReadFailure: failure === "read", renewalByteFailure: failure === "bytes",
      renewalSameUrlRetry: failure === "bytes" });
    const progress = { failure };
    const name = `story-fullscreen-renewal-${failure}-failure-retry-close`;
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.seek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.before = await waitForVideoHandoffState(page, STAGE, V1, true);
      progress.beforePixels = await pausedVideoScreenPixels(page, STAGE);
      if (failure === "bytes") {
        progress.enter = await clickHandoffButton(page, ".journey-story__fullscreen-entry");
        progress.entered = await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
        await waitForPresentedVideoHit(page, FULLSCREEN, V1);
      }
      progress.renewalRead = await waitForFixture(session.renewal.readStarted, 28_000,
        `fullscreen ${failure} failing signed renewal`);
      if (failure === "bytes") progress.beforeRelease = await videoHandoffFailureDiagnostic(page);
      session.renewal.releaseRead();
      if (failure === "bytes") {
        progress.renewalBytes = await waitForFixture(session.renewal.byteStarted, 5_000,
          "failing fullscreen renewed bytes");
        session.renewal.releaseBytes();
      }
      const errorRoot = failure === "read" ? STAGE : FULLSCREEN;
      await page.locator(`${errorRoot} .journey-story__media-state.is-over-media[role="alert"]`)
        .waitFor({ state: "visible", timeout: 8_000 });
      if (failure === "read") {
        progress.inlineAlertFrame = await heldRenewalFramePixels(page, STAGE, { videoHidden: false });
        progress.enter = await clickHandoffButton(page, ".journey-story__fullscreen-entry");
        progress.entered = await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
        await waitForPresentedVideoHit(page, FULLSCREEN, V1);
      }
      const notice = page.locator(`${FULLSCREEN} .journey-story__media-state.is-over-media[role="alert"]`);
      await notice.waitFor({ state: "visible", timeout: 4_000 });
      progress.errorFrame = await heldRenewalFramePixels(page, FULLSCREEN,
        { videoHidden: failure === "bytes" });
      progress.noWaiting = await page.locator(`${FULLSCREEN} .starlight-media-state.is-waiting`).count() === 0;
      if (failure === "bytes") await page.evaluate(() => {
        const video = document.querySelector('.journey-story-fullscreen .story-media-pages__video video');
        window.__qaFullscreenRetryVideo = video;
        window.__qaFullscreenRetryLoads = 0;
        video.addEventListener("loadstart", () => { window.__qaFullscreenRetryLoads += 1; });
      });
      progress.retryClick = await clickHandoffButton(page,
        `${FULLSCREEN} .journey-story__media-state.is-over-media[role="alert"] button`);
      progress.retryRead = await waitForFixture(session.renewal.retryReadStarted, 5_000,
        "fullscreen retry signed read");
      progress.retryReadFrame = await heldRenewalFramePixels(page, FULLSCREEN,
        { videoHidden: failure === "bytes" });
      session.renewal.releaseRetryRead();
      progress.retryBytes = await waitForFixture(session.renewal.retryByteStarted, 5_000,
        "fullscreen retry video bytes");
      if (failure === "bytes") {
        await page.waitForFunction(() => window.__qaFullscreenRetryLoads > 0,
          undefined, { polling: "raf", timeout: 4_000 });
        progress.sameUrlTransport = await page.evaluate(() => ({
          sameNode: document.querySelector('.journey-story-fullscreen .story-media-pages__video video')
            === window.__qaFullscreenRetryVideo,
          loadStarts: window.__qaFullscreenRetryLoads,
        }));
      }
      progress.retryByteFrame = await heldRenewalFramePixels(page, FULLSCREEN);
      session.renewal.releaseRetryBytes();
      progress.after = await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
      await notice.waitFor({ state: "hidden", timeout: 4_000 });
      progress.noticeCleared = await notice.count() === 0;
      progress.afterPixels = await pausedVideoScreenPixels(page, FULLSCREEN);
      progress.frameIdentity = gradePausedFrameIdentity(progress.beforePixels, progress.afterPixels);
      progress.afterPoint = await presentedVideoPoint(page, FULLSCREEN);
      progress.close = await clickFullscreenClose(page);
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 10_000 });
      progress.returned = await waitForVideoHandoffState(page, STAGE, V1, true);
      await waitForPresentedVideoHit(page, STAGE, V1);
      progress.returnedPoint = await presentedVideoPoint(page, STAGE);
      progress.unexpectedConsoleErrors = session.consoleErrors.filter((message) => !message.includes("503"));
      const near = (left, right) => Number.isFinite(left) && Number.isFinite(right)
        && Math.abs(left - right) <= 0.18;
      record({ name,
        claim: failure === "read"
          ? "a retained renewal alert does not interrupt Story-to-fullscreen handoff; fullscreen Retry restores the paused frame and Close returns its time"
          : "fullscreen byte failure leaves a visible frame and Retry; even a repeated signed URL reloads real bytes on the same video node before Close",
        ...progress, renewalReads: session.renewal.reads, renewalBytes: session.renewal.bytes,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.seek.failed || progress.pause.failed
          || progress.inlineAlertFrame?.failed || progress.errorFrame.failed
          || progress.retryReadFrame.failed || progress.retryByteFrame.failed
          || progress.frameIdentity.failed || !progress.noWaiting || !progress.retryClick.hit.hitButton
          || progress.renewalRead.outcome !== (failure === "read" ? "failed" : "ready")
          || (failure === "bytes" && progress.renewalBytes?.outcome !== "failed")
          || progress.retryRead.count !== 3 || progress.retryRead.outcome !== "ready"
          || progress.retryBytes.outcome !== "continued" || !progress.noticeCleared
          || (failure === "bytes" && (progress.retryRead.url !== progress.renewalRead.url
            || progress.retryBytes.url !== progress.renewalBytes.url
            || !progress.sameUrlTransport?.sameNode || progress.sameUrlTransport.loadStarts < 1))
          || !progress.afterPoint.hitIsVideo || !progress.afterPoint.controls
          || !near(progress.after.time, progress.before.time) || !progress.after.paused
          || !near(progress.returned.time, progress.after.time) || !progress.returned.paused
          || !progress.returnedPoint.hitIsVideo || progress.returned.src !== progress.after.src
          || progress.unexpectedConsoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      session.renewal.releaseRead();
      session.renewal.releaseBytes();
      session.renewal.releaseRetryRead();
      session.renewal.releaseRetryBytes();
      await session.page.close();
    }
  }

  // The old capability can be rejected between expiry sweeps when a viewer
  // seeks into bytes the browser has never fetched. A real native timeline
  // gesture must receive Range 403, then Retry obtains new bytes and seeks to
  // that requested time rather than returning to the retained picture's time.
  {
    const session = await createStoryPage({ mobile: false, renewPausedVideo: true,
      expiredRangeFailure: true });
    const progress = {};
    const name = "story-fullscreen-expired-range-seek-retry";
    try {
      const { page } = session;
      await waitForSettledAsset(page, I1);
      progress.toVideo = await navigateByGesture(page, STAGE, 1, V1);
      progress.initialSeek = await seekNativeTimeline(page, STAGE, { targetFraction: 0.43 });
      progress.pause = await pauseNativeVideoIfNeeded(page, STAGE);
      progress.enter = await clickHandoffButton(page, ".journey-story__fullscreen-entry");
      progress.before = await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
      await waitForPresentedVideoHit(page, FULLSCREEN, V1);
      progress.beforePoint = await presentedVideoPoint(page, FULLSCREEN);
      progress.beforePixels = await pausedVideoScreenPixels(page, FULLSCREEN);
      await page.waitForFunction((expiresAt) => Date.now() >= expiresAt + 100,
        session.renewal.initialRead.expiresAt, { polling: "raf", timeout: 9_000 });
      progress.seek = await seekExpiredNativeTimeline(page, FULLSCREEN, session.renewal.armExpiredSeek, 0.97);
      progress.preErrorScreen = await capturePreErrorScreen(page, FULLSCREEN);
      session.renewal.releaseExpiredRanges(progress.seek.seekStartedAt ?? Number.POSITIVE_INFINITY);
      progress.oldRange = await waitForFixture(session.renewal.expiredRangeDenied, 8_000,
        "expired old URL Range 403 after native seek");
      const notice = page.locator(`${FULLSCREEN} .journey-story__media-state.is-over-media[role="alert"]`);
      await notice.waitFor({ state: "visible", timeout: 8_000 });
      progress.errorFrame = await heldRenewalFramePixels(page, FULLSCREEN,
        { heldFrame: "match" });
      progress.noWaiting = await page.locator(`${FULLSCREEN} .starlight-media-state.is-waiting`).count() === 0;
      progress.retryClick = await clickHandoffButton(page,
        `${FULLSCREEN} .journey-story__media-state.is-over-media[role="alert"] button`);
      progress.retryRead = await waitForFixture(session.renewal.readStarted, 5_000,
        "expired range retry signed read");
      progress.retryReadFrame = await heldRenewalFramePixels(page, FULLSCREEN,
        { heldFrame: "match" });
      session.renewal.releaseRead();
      progress.retryBytes = await waitForFixture(session.renewal.byteStarted, 5_000,
        "expired range retry video bytes");
      progress.retryByteFrame = await heldRenewalFramePixels(page, FULLSCREEN,
        { heldFrame: "match" });
      session.renewal.releaseBytes();
      progress.after = await waitForVideoHandoffState(page, FULLSCREEN, V1, true);
      await notice.waitFor({ state: "hidden", timeout: 4_000 });
      await waitForPresentedVideoHit(page, FULLSCREEN, V1);
      // Retry has reached the originally requested later time. Compare its
      // own decoded picture with the screen, then compare Close with that same
      // new picture; the pre-seek frame has a different timeline position.
      await page.evaluate(() => { window.__qaPausedFrameReference = null; });
      progress.afterPixels = await pausedVideoScreenPixels(page, FULLSCREEN);
      progress.afterPoint = await presentedVideoPoint(page, FULLSCREEN);
      progress.close = await clickFullscreenClose(page);
      await page.locator(FULLSCREEN).waitFor({ state: "hidden", timeout: 10_000 });
      progress.returned = await waitForVideoHandoffState(page, STAGE, V1, true);
      await waitForPresentedVideoHit(page, STAGE, V1);
      progress.returnedPixels = await pausedVideoScreenPixels(page, STAGE);
      progress.returnedFrame = gradePausedFrameIdentity(progress.afterPixels, progress.returnedPixels);
      progress.returnedPoint = await presentedVideoPoint(page, STAGE);
      progress.intendedTime = progress.seek.probe?.events.filter((event) => event.type === "seeking"
        && event.trusted && event.at >= progress.seek.probe.startedAt).at(-1)?.time ?? null;
      progress.unexpectedConsoleErrors = session.consoleErrors.filter((message) => !message.includes("403"));
      const near = (left, right) => Number.isFinite(left) && Number.isFinite(right)
        && Math.abs(left - right) <= 0.3;
      record({ name,
        claim: "a real native seek into uncached bytes receives old-URL Range 403 after TTL; fullscreen keeps its last painted frame and Retry uses a new signed URL to restore the requested time, native target, and Close position",
        ...progress, preSeekRanges: session.renewal.preSeekRanges,
        oldRanges: session.renewal.expiredRanges,
        renewalReads: session.renewal.reads, renewalBytes: session.renewal.bytes,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !progress.toVideo.ok || progress.initialSeek.failed || progress.pause.failed || progress.seek.failed
          || progress.beforePixels.failed || progress.preErrorScreen.failed
          || progress.errorFrame.failed
          || progress.retryReadFrame.failed || progress.retryByteFrame.failed
          || progress.afterPixels.failed || progress.returnedFrame.failed
          || !progress.beforePoint.hitIsVideo || !progress.noWaiting
          || !progress.retryClick.hit.hitButton || progress.oldRange.status !== 403
          || !progress.oldRange.range?.startsWith("bytes=")
          || !progress.oldRange.url.includes("storyRenewal=1")
          || progress.oldRange.requestedAt < progress.seek.seekStartedAt
          || progress.oldRange.at < session.renewal.initialRead.expiresAt
          || progress.retryRead.count !== 2 || progress.retryRead.outcome !== "ready"
          || progress.retryBytes.outcome !== "continued"
          || !progress.retryBytes.url.includes("storyRenewal=2")
          || !progress.after.src?.includes("storyRenewal=2")
          || !near(progress.after.time, progress.intendedTime) || !progress.after.paused
          || !(progress.before.time < progress.intendedTime - 1)
          || !progress.afterPoint.hitIsVideo || !progress.afterPoint.controls
          || !near(progress.returned.time, progress.after.time) || !progress.returned.paused
          || !progress.returnedPoint.hitIsVideo || progress.returned.src !== progress.after.src
          || progress.unexpectedConsoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, preSeekRanges: session.renewal.preSeekRanges,
        error: error instanceof Error ? error.message : String(error),
        diagnostic: await videoHandoffFailureDiagnostic(session.page).catch(() => null),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      session.renewal.releaseExpiredRanges();
      session.renewal.releaseRead();
      session.renewal.releaseBytes();
      await session.page.close();
    }
  }
  {
    const name = "story-desktop-chapter-rail-media-first";
    const session = await createStoryPage({
      viewport: { width: 1920, height: 1080 },
      path: "/?qaState=journey-story&qaMode=desktop-chapter-rail",
    });
    const progress = {};
    try {
      const { page } = session;
      await waitForSettledAsset(page, I2);
      await page.locator(":is(.journey-story__point-note, .story-point-note__text)").waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const copy = document.querySelector('.journey-story__copy');
        return copy && copy.getAnimations().every((animation) => animation.playState === 'finished');
      }, null, { polling: 'raf', timeout: 3_000 });
      progress.initial = await page.evaluate(() => {
        const story = document.querySelector('.journey-story[data-story-layout="desktop"]');
        const rail = story?.querySelector('header .journey-story__route-points');
        const copy = story?.querySelector('.journey-story__copy');
        const stage = story?.querySelector('.journey-story__media');
        const pages = stage?.querySelector('.story-media-pages');
        const current = stage?.querySelector('.story-media-pages__page[data-media-page="current"]');
        const neighbor = stage?.querySelector('.story-media-pages__page:not([data-media-page="current"])[data-media-page-id]');
        const picture = current?.querySelector('img');
        const note = story?.querySelector(':is(.journey-story__point-note, .story-point-note__text)');
        const noteOwners = story?.querySelectorAll(':is(.journey-story__point-note, .story-point-note__text)').length ?? 0;
        const active = rail?.querySelector('button.is-active[data-route-point-id]');
        if (!story || !rail || !copy || !stage || !pages || !current || !neighbor || !picture || !note || !active) {
          throw new Error("desktop chapter fixture did not render its presented Story");
        }
        const buttons = [...rail.querySelectorAll('button')];
        const railRect = rail.getBoundingClientRect();
        const activeRect = active.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        const pagesRect = pages.getBoundingClientRect();
        const pageRect = current.getBoundingClientRect();
        const neighborRect = neighbor.getBoundingClientRect();
        const pictureRect = picture.getBoundingClientRect();
        const noteRect = note.getBoundingClientRect();
        const priorInsetX = Math.min(56, Math.max(20, pagesRect.width * .04));
        const priorInsetY = Math.min(60, Math.max(52, pagesRect.height * .06));
        const priorPageWidth = pagesRect.width - priorInsetX * 2;
        const priorPageHeight = pagesRect.height - priorInsetY * 2;
        return {
          viewport: { width: innerWidth, height: innerHeight },
          routePointCount: buttons.length - 1,
          railInHeader: rail.parentElement?.tagName === 'HEADER',
          copyContainsRail: copy.contains(rail),
          railOverflows: rail.scrollWidth > rail.clientWidth + 16,
          railWidth: rail.clientWidth,
          railScrollLeft: rail.scrollLeft,
          railReveal: {
            railWidth: railRect.width, scrollLeft: rail.scrollLeft,
            activeLeft: activeRect.left - railRect.left, activeRight: activeRect.right - railRect.left,
          },
          railRowSpread: Math.max(...buttons.map((button) => button.getBoundingClientRect().top))
            - Math.min(...buttons.map((button) => button.getBoundingClientRect().top)),
          activeRoutePointId: active.dataset.routePointId,
          activeVisible: activeRect.left >= railRect.left - 2 && activeRect.right <= railRect.right + 2,
          noteText: note.textContent,
          noteTop: noteRect.top,
          copyScrollTop: copy.scrollTop,
          noteVisible: noteRect.top >= 0 && noteRect.bottom <= innerHeight,
          noteOwners,
          // #595: the block sits in a slot above the pages, never over them.
          noteAbovePages: noteRect.bottom <= pagesRect.top + 1,
          noteSlot: pagesRect.top - stageRect.top,
          currentPointLabel: copy.querySelector('.journey-story__current-point')?.textContent ?? null,
          pageTopInset: pageRect.top - pagesRect.top,
          pageLeftInset: pageRect.left - stageRect.left,
          pageBottomSpace: stageRect.bottom - pageRect.bottom,
          currentPageSize: { width: current.offsetWidth, height: current.offsetHeight },
          decorativePageSize: { width: neighbor.offsetWidth, height: neighbor.offsetHeight },
          currentPaintedSize: { width: pageRect.width, height: pageRect.height },
          decorativePaintedSize: { width: neighborRect.width, height: neighborRect.height },
          priorPageSize: { width: priorPageWidth, height: priorPageHeight },
          paintedHeight: Math.min(pictureRect.height,
            pictureRect.width * picture.naturalHeight / picture.naturalWidth),
          priorPaintedHeight: Math.min(priorPageHeight,
            priorPageWidth * picture.naturalHeight / picture.naturalWidth),
          naturalSize: { width: picture.naturalWidth, height: picture.naturalHeight },
          pictureFit: getComputedStyle(picture).objectFit,
        };
      });
      await mkdir("artifacts/story-media", { recursive: true });
      await page.screenshot({ path: "artifacts/story-media/desktop-chapter-rail.png" });
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.waitForFunction(() => {
        const rail = document.querySelector('header .journey-story__route-points');
        const active = rail?.querySelector('button.is-active[data-route-point-id]');
        if (!rail || !active) return false;
        const railBounds = rail.getBoundingClientRect();
        const activeBounds = active.getBoundingClientRect();
        return activeBounds.left >= railBounds.left - 2 && activeBounds.right <= railBounds.right + 2;
      }, null, { polling: 'raf', timeout: 3_000 });
      progress.resized = await page.evaluate(() => {
        const rail = document.querySelector('header .journey-story__route-points');
        const active = rail?.querySelector('button.is-active[data-route-point-id]');
        if (!rail || !active) throw new Error("resized chapter rail lost its active chapter");
        const railRect = rail.getBoundingClientRect();
        const activeRect = active.getBoundingClientRect();
        return {
          width: innerWidth, railWidth: rail.clientWidth,
          railReveal: {
            railWidth: railRect.width, scrollLeft: rail.scrollLeft,
            activeLeft: activeRect.left - railRect.left, activeRight: activeRect.right - railRect.left,
          },
        };
      });
      // A wide rail may already contain chapter 17 at scrollLeft=0. The real
      // resize must force automatic reveal; no fixture CSS/scroll writes or
      // click/focus assistance is used to make the selected chapter visible.
      progress.initialReveal = gradeChapterRailReveal(progress.initial.railReveal);
      progress.resizedReveal = gradeChapterRailReveal(progress.resized.railReveal);
      await page.setViewportSize({ width: 1920, height: 1080 });
      const rail = page.locator("header .journey-story__route-points");
      const railBox = await rail.boundingBox();
      if (!railBox) throw new Error("desktop chapter rail lost its hit box");
      progress.beforeWheelScrollLeft = await rail.evaluate((element) => element.scrollLeft);
      await page.mouse.move(railBox.x + railBox.width / 2, railBox.y + railBox.height / 2);
      await page.mouse.wheel(0, -240);
      await page.waitForFunction((before) => {
        const rail = document.querySelector('header .journey-story__route-points');
        return rail && rail.scrollLeft < before - 5;
      }, progress.beforeWheelScrollLeft, { polling: "raf", timeout: 3_000 });
      progress.wheelScrollLeft = await rail.evaluate((element) => element.scrollLeft);
      await rail.locator("button").first().focus();
      await page.keyboard.press("End");
      progress.end = await page.evaluate(() => {
        const rail = document.querySelector('header .journey-story__route-points');
        const focused = document.activeElement;
        const railRect = rail?.getBoundingClientRect();
        const focusedRect = focused?.getBoundingClientRect();
        return {
          id: focused?.getAttribute('data-route-point-id'),
          visible: Boolean(railRect && focusedRect && focusedRect.left >= railRect.left - 2
            && focusedRect.right <= railRect.right + 2),
          scrollLeft: rail?.scrollLeft ?? 0,
        };
      });
      await page.keyboard.press("Home");
      progress.home = await page.evaluate(() => ({
        focusedAll: document.activeElement === document.querySelector('header .journey-story__route-points button'),
        scrollLeft: document.querySelector('header .journey-story__route-points')?.scrollLeft ?? null,
      }));
      await rail.locator('[data-route-point-id="00000000-0000-4000-8000-000000000303"]').click();
      await waitForSettledAsset(page, I1);
      await page.locator(":is(.journey-story__point-note, .story-point-note__text)").filter({ hasText: "海风转凉" })
        .waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const copy = document.querySelector('.journey-story__copy');
        return copy && copy.getAnimations().every((animation) => animation.playState === 'finished');
      }, null, { polling: 'raf', timeout: 3_000 });
      progress.switched = await page.evaluate(() => {
        const rail = document.querySelector('header .journey-story__route-points');
        const active = rail?.querySelector('button.is-active[data-route-point-id]');
        const railRect = rail?.getBoundingClientRect();
        const activeRect = active?.getBoundingClientRect();
        const copy = document.querySelector('.journey-story__copy');
        const note = document.querySelector('.journey-story :is(.journey-story__point-note, .story-point-note__text)');
        const noteRect = note?.getBoundingClientRect();
        return {
          activeRoutePointId: active?.getAttribute('data-route-point-id') ?? null,
          activeVisible: Boolean(railRect && activeRect && activeRect.left >= railRect.left - 2
            && activeRect.right <= railRect.right + 2),
          currentPointLabel: document.querySelector('.journey-story__current-point')?.textContent ?? null,
          noteText: note?.textContent ?? null,
          noteTop: noteRect?.top ?? null,
          noteVisible: Boolean(noteRect && noteRect.top >= 0 && noteRect.bottom <= innerHeight),
          copyScrollTop: copy?.scrollTop ?? null,
        };
      });
      progress.tabEnter = { visited: [], activated: 0 };
      const chapterButtons = rail.locator('button');
      const chapterButtonCount = await chapterButtons.count();
      await chapterButtons.first().focus();
      for (let index = 0; index < chapterButtonCount; index += 1) {
        const button = chapterButtons.nth(index);
        await page.waitForFunction((buttonIndex) => {
          const rail = document.querySelector('header .journey-story__route-points');
          const focused = rail?.querySelectorAll('button')[buttonIndex];
          if (!rail || !focused || document.activeElement !== focused) return false;
          const railBounds = rail.getBoundingClientRect();
          const bounds = focused.getBoundingClientRect();
          return bounds.left >= railBounds.left - 2 && bounds.right <= railBounds.right + 2;
        }, index, { polling: 'raf', timeout: 3_000 });
        progress.tabEnter.visited.push(await button.getAttribute('data-route-point-id') ?? 'all');
        // #76: the rail names the CURRENT chapter, which follows the media on
        // screen. In this fixture only Route Points 04 (303) and 17 (316) own
        // media. Activating either makes it current; activating a media-free,
        // note-free Route Point lands on the nearest media along the route, and
        // the whole-Journey chip lands on the first media of the Journey (303,
        // there is no Journey-level media). Expected chapters are spelled out
        // rather than derived, so drift in the nearest-media rule is caught.
        const expectedChapterId = index <= 10
          ? "00000000-0000-4000-8000-000000000303"
          : "00000000-0000-4000-8000-000000000316";
        await page.keyboard.press('Enter');
        try {
          await page.waitForFunction((expectedId) => {
            const railElement = document.querySelector('header .journey-story__route-points');
            const pressed = railElement?.querySelectorAll('button[aria-pressed="true"]') ?? [];
            // Exactly one chapter is current at any time.
            return pressed.length === 1 && pressed[0].getAttribute('data-route-point-id') === expectedId;
          }, expectedChapterId, { polling: 'raf', timeout: 3_000 });
        } catch (error) {
          progress.tabEnter.mismatch = {
            index,
            expectedChapterId,
            pressed: await rail.evaluate((element) => [...element.querySelectorAll('button[aria-pressed="true"]')]
              .map((pressed) => pressed.getAttribute('data-route-point-id') ?? 'all')),
          };
          throw error;
        }
        progress.tabEnter.activated += 1;
        if (index + 1 < chapterButtonCount) await page.keyboard.press('Tab');
      }
      // #76: the loop ends with Route Point 20 selected and the cursor on 17's
      // media. Stepping back crosses into Route Point 04's media while 20 stays
      // selected; the rail must scroll the current chapter into view, not keep
      // the selected entry point there.
      await page.evaluate((selector) => (
        document.querySelector(selector)?.querySelector('[data-story-media-pages]')?.focus()
      ), STAGE);
      await page.keyboard.press('ArrowLeft');
      await waitForSettledAsset(page, I1);
      await page.waitForFunction(() => {
        const railElement = document.querySelector('header .journey-story__route-points');
        const active = railElement?.querySelector('button[aria-pressed="true"]');
        if (!railElement || !active) return false;
        const railBounds = railElement.getBoundingClientRect();
        const bounds = active.getBoundingClientRect();
        return bounds.left >= railBounds.left - 2 && bounds.right <= railBounds.right + 2;
      }, null, { polling: 'raf', timeout: 3_000 }).catch(() => null);
      progress.crossed = await rail.evaluate((element) => {
        const active = element.querySelector('button[aria-pressed="true"]');
        const railBounds = element.getBoundingClientRect();
        const bounds = active?.getBoundingClientRect();
        return {
          activeRoutePointId: active?.getAttribute('data-route-point-id') ?? null,
          activeVisible: Boolean(bounds && bounds.left >= railBounds.left - 2
            && bounds.right <= railBounds.right + 2),
          scrollLeft: element.scrollLeft,
        };
      });
      record({ name,
        claim: "at 1920x1080 twenty Route Points stay on one bounded keyboard-reachable rail above a materially larger uncropped portrait, while the current note remains in the initial viewport and changing chapter updates context without a layout jump",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: progress.initial.viewport.width !== 1920 || progress.initial.viewport.height !== 1080
          || progress.initial.routePointCount !== 20 || !progress.initial.railInHeader
          || progress.initial.copyContainsRail || !progress.initial.railOverflows
          || progress.initial.railRowSpread > 2 || !progress.initial.activeVisible
          || progress.initialReveal.failed || progress.resizedReveal.failed
          || !progress.resizedReveal.requiresScroll
          || progress.initial.activeRoutePointId !== "00000000-0000-4000-8000-000000000316"
          || !progress.initial.noteText?.includes("从港湾") || !progress.initial.noteVisible
          || progress.initial.noteOwners !== 1 || !progress.initial.noteAbovePages
          || progress.initial.noteSlot < 40 || progress.initial.noteSlot > 140
          || !progress.initial.currentPointLabel?.includes("17")
          || progress.initial.pageTopInset > 4 || progress.initial.pageLeftInset > 4
          || progress.initial.pageBottomSpace < 44 || progress.initial.pageBottomSpace > 56
          || progress.initial.currentPaintedSize.width < progress.initial.decorativePaintedSize.width + 40
          || progress.initial.currentPaintedSize.height <= progress.initial.decorativePaintedSize.height
          || progress.initial.currentPageSize.height < progress.initial.priorPageSize.height + 40
          || progress.initial.naturalSize.width <= 0 || progress.initial.naturalSize.height <= 0
          || !Number.isFinite(progress.initial.paintedHeight)
          || progress.initial.paintedHeight < 875 - progress.initial.noteSlot
          || progress.initial.paintedHeight < progress.initial.priorPaintedHeight + 40
          || progress.initial.pictureFit !== "contain"
          || progress.resized.width !== 1280
          || progress.resized.railWidth >= progress.initial.railWidth - 200
          || progress.end.id !== "00000000-0000-4000-8000-000000000319"
          || progress.wheelScrollLeft >= progress.beforeWheelScrollLeft - 5
          || !progress.end.visible || progress.end.scrollLeft <= 0
          || !progress.home.focusedAll || progress.home.scrollLeft > 2
          || progress.tabEnter.visited.length !== 21 || progress.tabEnter.activated !== 21
          || new Set(progress.tabEnter.visited).size !== 21
          || progress.crossed.activeRoutePointId !== "00000000-0000-4000-8000-000000000303"
          || !progress.crossed.activeVisible
          || progress.switched.activeRoutePointId !== "00000000-0000-4000-8000-000000000303"
          || !progress.switched.activeVisible || !progress.switched.currentPointLabel?.includes("04")
          || !progress.switched.noteText?.includes("海风转凉") || !progress.switched.noteVisible
          || !Number.isFinite(progress.switched.noteTop)
          || Math.abs(progress.switched.noteTop - progress.initial.noteTop) > 16
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }
  {
    const name = "story-desktop-chapter-rail-no-media-fallback";
    const session = await createStoryPage({
      viewport: { width: 1920, height: 1080 },
      path: "/?qaState=journey-story&qaMode=desktop-chapter-rail-no-media",
    });
    const progress = {};
    try {
      const { page } = session;
      const rail = page.locator('.journey-story__copy .journey-story__route-points');
      await rail.waitFor({ state: 'visible' });
      progress.initial = await rail.evaluate((element) => ({
        routePointCount: element.querySelectorAll('button').length - 1,
        headerHasRail: Boolean(document.querySelector('header .journey-story__route-points')),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        overflowX: getComputedStyle(element).overflowX,
        scrollbarWidth: getComputedStyle(element).scrollbarWidth,
      }));
      await mkdir("artifacts/story-media", { recursive: true });
      await page.screenshot({ path: "artifacts/story-media/desktop-chapter-rail-no-media.png" });
      const railBox = await rail.boundingBox();
      if (!railBox) throw new Error('no-media chapter rail lost its hit box');
      await page.mouse.move(railBox.x + railBox.width / 2, railBox.y + railBox.height / 2);
      await page.mouse.wheel(0, 240);
      await page.waitForFunction(() => (
        (document.querySelector('.journey-story__copy .journey-story__route-points')?.scrollLeft ?? 0) > 5
      ), null, { polling: 'raf', timeout: 3_000 });
      progress.wheelScrollLeft = await rail.evaluate((element) => element.scrollLeft);
      await rail.locator('button').last().focus();
      await page.waitForFunction(() => {
        const rail = document.querySelector('.journey-story__copy .journey-story__route-points');
        const last = rail?.querySelector('button:last-child');
        if (!rail || !last || document.activeElement !== last) return false;
        const railBounds = rail.getBoundingClientRect();
        const lastBounds = last.getBoundingClientRect();
        return lastBounds.left >= railBounds.left - 2 && lastBounds.right <= railBounds.right + 2;
      }, null, { polling: 'raf', timeout: 3_000 });
      progress.lastVisible = await rail.evaluate((element) => {
        const last = element.querySelector('button:last-child');
        const railBounds = element.getBoundingClientRect();
        const lastBounds = last?.getBoundingClientRect();
        return Boolean(lastBounds && lastBounds.left >= railBounds.left - 2
          && lastBounds.right <= railBounds.right + 2);
      });
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => (
        document.querySelector('.journey-story__copy .journey-story__route-points button:last-child')
          ?.getAttribute('aria-pressed') === 'true'
      ), null, { polling: 'raf', timeout: 3_000 });
      progress.lastActivated = await rail.locator('button').last().getAttribute('aria-pressed') === 'true';
      record({ name,
        claim: "a desktop Journey with no visual media keeps its Route Points in a scrollable copy-column fallback with visible scrollbar, wheel access and keyboard activation",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: progress.initial.routePointCount !== 20 || progress.initial.headerHasRail
          || progress.initial.scrollWidth <= progress.initial.clientWidth + 16
          || progress.initial.overflowX !== 'auto' || progress.initial.scrollbarWidth === 'none'
          || progress.wheelScrollLeft <= 5 || !progress.lastVisible || !progress.lastActivated
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }
  {
    // #555: the Journey cover opening. The fixture's explicit cover (103) is
    // the last media of Route Point 0005, so the cursor entries are
    // [103 opening, 100, 101, 102, 103]: the opening, canonical entry 0 and the
    // cover's own canonical entry are three different positions and contexts.
    const name = "story-journey-cover-opening";
    const POINT_A = "00000000-0000-4000-8000-000000000004";
    const POINT_B = "00000000-0000-4000-8000-000000000005";
    const SECOND = "00000000-0000-4000-8000-000000000101";
    const JOURNEY_NOTE = "灯光沿着海岸";
    const POINT_A_NOTE = "美术馆台阶上的第一站";
    const POINT_B_NOTE = "福康宁山的树影里";
    const session = await createStoryPage({
      viewport: { width: 1280, height: 800 },
      path: "/?qaState=journey-story&qaMode=journey-cover-opening",
    });
    const progress = {};
    try {
      const { page } = session;
      const readContext = () => page.evaluate(({ selector, notes }) => {
        const story = document.querySelector(".journey-story");
        const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
        const current = pages?.querySelector('[data-media-page="current"]');
        const pressed = [...(story?.querySelectorAll('.journey-story__route-points button[aria-pressed="true"]') ?? [])];
        const visibleText = (text) => [...(story?.querySelectorAll("p, blockquote, span, div") ?? [])]
          .some((element) => element.children.length === 0 && element.textContent?.includes(text)
            && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden");
        const main = document.querySelector("main.living-atlas");
        return {
          assetId: current?.getAttribute("data-media-page-id") ?? null,
          pressed: pressed.map((button) => button.getAttribute("data-route-point-id") ?? "all"),
          pointNote: story?.querySelector(":is(.journey-story__point-note, .story-point-note__text)")?.textContent ?? null,
          journeyNoteVisible: visibleText(notes.journey),
          pointANoteVisible: visibleText(notes.pointA),
          pointBNoteVisible: visibleText(notes.pointB),
          observationAsset: main?.getAttribute("data-qa-story-observation-asset") ?? null,
          observationRoutePoint: main?.getAttribute("data-qa-story-observation-route-point") ?? null,
        };
      }, { selector: STAGE, notes: { journey: JOURNEY_NOTE, pointA: POINT_A_NOTE, pointB: POINT_B_NOTE } });
      const waitForChapter = (assetId, chapter) => page.waitForFunction(({ selector, expectedAsset, expectedChapter }) => {
        const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
        const current = pages?.querySelector('[data-media-page="current"]');
        const pressed = [...document.querySelectorAll('.journey-story .journey-story__route-points button[aria-pressed="true"]')];
        return current?.getAttribute("data-media-page-id") === expectedAsset
          && current?.getAttribute("data-media-page-ready") === "true"
          && pages?.getAttribute("data-media-presentation") === "settled"
          && pressed.length === 1
          && (pressed[0].getAttribute("data-route-point-id") ?? "all") === expectedChapter;
      }, { selector: STAGE, expectedAsset: assetId, expectedChapter: chapter }, { polling: "raf", timeout: 10_000 });
      const press = async (key) => {
        await page.evaluate((selector) => (
          document.querySelector(selector)?.querySelector("[data-story-media-pages]")?.focus()
        ), STAGE);
        await page.keyboard.press(key);
      };

      // 1. A whole-Journey open starts on the opening: the cover, with the
      // whole Journey as the chapter and nothing published for the map.
      await waitForChapter(I3, "all");
      progress.opening = await readContext();
      await mkdir("artifacts/story-media", { recursive: true });
      await page.screenshot({ path: "artifacts/story-media/journey-cover-opening.png" });

      // 2. Previous does nothing on the opening: no wrap to the end.
      await press("ArrowLeft");
      await page.waitForTimeout(700);
      progress.afterPrevious = await readContext();

      // 3. Next enters canonical entry 0 with its own Route Point context.
      await press("ArrowRight");
      await waitForChapter(I1, POINT_A);
      progress.entryZero = await readContext();

      // 4. The cover appears again later, inside its own Route Point.
      await press("ArrowRight");
      await waitForChapter(SECOND, POINT_A);
      await press("ArrowRight");
      await waitForChapter(I2, POINT_B);
      await press("ArrowRight");
      await waitForChapter(I3, POINT_B);
      progress.coverInPoint = await readContext();

      // 5. The Journey boundary wraps onto canonical entry 0, never the
      // opening. On the inline stage the arrows answer "is there content after
      // this one" and stop at the last media; the cursor's wrap is reached by
      // autoplay, whose timer step here crosses the Journey boundary. (Previous
      // from canonical entry 0 wrapping to the end is a unit-test case.)
      await page.locator('.journey-story__media-nav button[aria-pressed="false"]').click();
      await waitForChapter(I1, POINT_A);
      progress.wrapped = await readContext();
      await page.locator('.journey-story__media-nav button[aria-pressed="true"]').click();

      // 6. The whole-Journey chip after leaving the opening goes to canonical
      // entry 0, not back to the opening.
      await page.locator(".journey-story .journey-story__route-points button:not([data-route-point-id])").first().click();
      await waitForChapter(I1, POINT_A);
      progress.allChip = await readContext();

      const opening = progress.opening;
      record({ name,
        claim: "a whole-Journey open starts on a Journey-level cover opening (whole-Journey chip pressed, Journey note, no Point note, no map observation); Previous does nothing there; Next enters canonical entry 0 with its own Route Point; the cover reappears in its own Route Point; the Journey boundary wrap and the whole-Journey chip land on canonical entry 0, never the opening",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: opening.assetId !== I3 || opening.pressed.join() !== "all"
          || opening.pointNote !== null || !opening.journeyNoteVisible
          || opening.pointANoteVisible || opening.pointBNoteVisible
          || opening.observationAsset !== null || opening.observationRoutePoint !== null
          || progress.afterPrevious.assetId !== I3 || progress.afterPrevious.pressed.join() !== "all"
          || progress.afterPrevious.observationAsset !== null
          || progress.entryZero.assetId !== I1 || !progress.entryZero.pointANoteVisible
          || progress.entryZero.observationAsset !== I1 || progress.entryZero.observationRoutePoint !== POINT_A
          || progress.coverInPoint.assetId !== I3 || !progress.coverInPoint.pointBNoteVisible
          || progress.coverInPoint.observationAsset !== I3 || progress.coverInPoint.observationRoutePoint !== POINT_B
          || progress.wrapped.assetId !== I1 || progress.wrapped.pressed.join() !== POINT_A
          || progress.wrapped.observationAsset !== I1
          || progress.allChip.assetId !== I1 || progress.allChip.pressed.join() !== POINT_A
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }
  {
    // #555: the cover IS canonical entry 0 (asset 100, first media of Route
    // Point 0004), so the opening and canonical entry 0 are two pages of one
    // asset. Stepping off the opening must still be a real page change into
    // entry 0's Route Point, by swipe, by the picture's Next activation and on
    // compact mobile, where the "i / n" counter only appears off the opening.
    const name = "story-journey-cover-opening-leading";
    const POINT_A = "00000000-0000-4000-8000-000000000004";
    const OPENING = "journey-cover:00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000100";
    const POINT_A_NOTE = "美术馆台阶上的第一站";
    const path = "/?qaState=journey-story&qaMode=journey-cover-opening-leading";
    const progress = {};
    const sessions = [];
    const readPage = (page) => page.evaluate(({ selector, note }) => {
      const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
      const current = pages?.querySelector('[data-media-page="current"]');
      const pressed = [...document.querySelectorAll('.journey-story .journey-story__route-points button[aria-pressed="true"]')];
      return {
        presentationId: current?.getAttribute("data-media-presentation-id") ?? null,
        assetId: current?.getAttribute("data-media-page-id") ?? null,
        pressed: pressed.map((button) => button.getAttribute("data-route-point-id") ?? "all"),
        pointNote: document.querySelector(".journey-story :is(.journey-story__point-note, .story-point-note__text)")?.textContent?.includes(note) ?? false,
        counter: document.querySelector("[data-story-media-counter]")?.textContent?.trim() ?? null,
        observationAsset: document.querySelector("main.living-atlas")?.getAttribute("data-qa-story-observation-asset") ?? null,
      };
    }, { selector: STAGE, note: POINT_A_NOTE });
    const waitForPage = (page, presentationId, chapter) => page.waitForFunction(({ selector, expected, expectedChapter }) => {
      const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
      const current = pages?.querySelector('[data-media-page="current"]');
      const pressed = [...document.querySelectorAll('.journey-story .journey-story__route-points button[aria-pressed="true"]')];
      return current?.getAttribute("data-media-presentation-id") === expected
        && current?.getAttribute("data-media-page-ready") === "true"
        && pages?.getAttribute("data-media-presentation") === "settled"
        && pressed.length === 1
        && (pressed[0].getAttribute("data-route-point-id") ?? "all") === expectedChapter;
    }, { selector: STAGE, expected: presentationId, expectedChapter: chapter }, { polling: "raf", timeout: 10_000 });
    try {
      // Desktop: the picture's Next activation (its right half) steps off the opening.
      const desktop = await createStoryPage({ viewport: { width: 1280, height: 800 }, path });
      sessions.push(desktop);
      await waitForPage(desktop.page, OPENING, "all");
      progress.desktopOpening = await readPage(desktop.page);
      const nextPoint = await photoClickPoint(desktop.page, STAGE, 1);
      await desktop.page.mouse.click(nextPoint.x, nextPoint.y);
      await waitForPage(desktop.page, I1, POINT_A);
      progress.desktopNext = await readPage(desktop.page);

      // Desktop: a swipe from the opening lands on canonical entry 0 too.
      const swiped = await createStoryPage({ viewport: { width: 1280, height: 800 }, path });
      sessions.push(swiped);
      await waitForPage(swiped.page, OPENING, "all");
      progress.desktopSwipeInput = await swipeStage(swiped.page, STAGE, 1);
      await waitForPage(swiped.page, I1, POINT_A);
      progress.desktopSwipe = await readPage(swiped.page);

      // Compact mobile: touch swipe, and the counter starts at 1 off the opening.
      const mobile = await createStoryPage({ mobile: true, path });
      sessions.push(mobile);
      await waitForPage(mobile.page, OPENING, "all");
      progress.mobileOpening = await readPage(mobile.page);
      progress.mobileSwipeInput = await swipeStage(mobile.page, STAGE, 1);
      await waitForPage(mobile.page, I1, POINT_A);
      progress.mobileSwipe = await readPage(mobile.page);

      const errors = sessions.flatMap((session) => [...session.consoleErrors, ...session.pageErrors]);
      record({ name,
        claim: "with the cover as canonical entry 0, the opening and entry 0 are two pages of one asset: the picture's Next, a desktop swipe and a mobile touch swipe each change the current page from the opening to entry 0 with its Route Point context, and the i / n counter is absent on the opening and reads 1 / 4 on entry 0",
        ...progress, errors,
        failed: progress.desktopOpening.presentationId !== OPENING || progress.desktopOpening.assetId !== I1
          || progress.desktopOpening.pressed.join() !== "all" || progress.desktopOpening.pointNote
          || progress.desktopOpening.observationAsset !== null
          || progress.desktopNext.presentationId !== I1 || progress.desktopNext.assetId !== I1
          || progress.desktopNext.pressed.join() !== POINT_A || !progress.desktopNext.pointNote
          || progress.desktopNext.observationAsset !== I1
          || progress.desktopSwipe.presentationId !== I1 || progress.desktopSwipe.pressed.join() !== POINT_A
          || !progress.desktopSwipe.pointNote
          || progress.mobileOpening.presentationId !== OPENING || progress.mobileOpening.counter !== null
          || progress.mobileSwipe.presentationId !== I1 || progress.mobileSwipe.pressed.join() !== POINT_A
          || progress.mobileSwipe.counter !== "1 / 4"
          || errors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        errors: sessions.flatMap((session) => [...session.consoleErrors, ...session.pageErrors]), failed: true });
    } finally {
      for (const session of sessions) await session.page.close();
    }
  }
  {
    // #555: the cover is Journey-level media (routePointId null), so it is also
    // canonical entry 0, in its intro role. Entries are [104 opening, 104, 100,
    // 101, 102, 103]. Neither the opening nor entry 0 names a Route Point, so the
    // whole-Journey chip stays pressed and the Journey note shows on both; what
    // changes is the page, the map observation (none -> the intro asset) and the
    // counter (absent -> "1 / 5").
    const name = "story-journey-cover-opening-journey-level";
    const POINT_A = "00000000-0000-4000-8000-000000000004";
    const INTRO = "00000000-0000-4000-8000-000000000104";
    const OPENING = `journey-cover:00000000-0000-4000-8000-000000000001:${INTRO}`;
    const JOURNEY_NOTE = "灯光沿着海岸";
    const POINT_A_NOTE = "美术馆台阶上的第一站";
    const path = "/?qaState=journey-story&qaMode=journey-cover-opening-intro";
    const progress = {};
    const sessions = [];
    const readPage = (page) => page.evaluate(({ selector, notes }) => {
      const story = document.querySelector(".journey-story");
      const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
      const current = pages?.querySelector('[data-media-page="current"]');
      const pressed = [...(story?.querySelectorAll('.journey-story__route-points button[aria-pressed="true"]') ?? [])];
      const visibleText = (text) => [...(story?.querySelectorAll("p, blockquote, span, div") ?? [])]
        .some((element) => element.children.length === 0 && element.textContent?.includes(text)
          && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden");
      const main = document.querySelector("main.living-atlas");
      return {
        presentationId: current?.getAttribute("data-media-presentation-id") ?? null,
        assetId: current?.getAttribute("data-media-page-id") ?? null,
        pressed: pressed.map((button) => button.getAttribute("data-route-point-id") ?? "all"),
        pointNote: story?.querySelector(".journey-story__point-note")?.textContent ?? null,
        journeyNoteVisible: visibleText(notes.journey),
        pointANoteVisible: visibleText(notes.pointA),
        counter: document.querySelector("[data-story-media-counter]")?.textContent?.trim() ?? null,
        observationAsset: main?.getAttribute("data-qa-story-observation-asset") ?? null,
        observationRoutePoint: main?.getAttribute("data-qa-story-observation-route-point") ?? null,
      };
    }, { selector: STAGE, notes: { journey: JOURNEY_NOTE, pointA: POINT_A_NOTE } });
    const waitForPage = (page, presentationId, chapter) => page.waitForFunction(({ selector, expected, expectedChapter }) => {
      const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
      const current = pages?.querySelector('[data-media-page="current"]');
      const pressed = [...document.querySelectorAll('.journey-story .journey-story__route-points button[aria-pressed="true"]')];
      return current?.getAttribute("data-media-presentation-id") === expected
        && current?.getAttribute("data-media-page-ready") === "true"
        && pages?.getAttribute("data-media-presentation") === "settled"
        && pressed.length === 1
        && (pressed[0].getAttribute("data-route-point-id") ?? "all") === expectedChapter;
    }, { selector: STAGE, expected: presentationId, expectedChapter: chapter }, { polling: "raf", timeout: 10_000 });
    const press = async (page, key) => {
      await page.evaluate((selector) => (
        document.querySelector(selector)?.querySelector("[data-story-media-pages]")?.focus()
      ), STAGE);
      await page.keyboard.press(key);
    };
    try {
      const desktop = await createStoryPage({ viewport: { width: 1280, height: 800 }, path });
      sessions.push(desktop);
      await waitForPage(desktop.page, OPENING, "all");
      progress.opening = await readPage(desktop.page);
      await press(desktop.page, "ArrowLeft");
      await desktop.page.waitForTimeout(700);
      progress.afterPrevious = await readPage(desktop.page);
      await press(desktop.page, "ArrowRight");
      await waitForPage(desktop.page, INTRO, "all");
      progress.entryZero = await readPage(desktop.page);
      await press(desktop.page, "ArrowRight");
      await waitForPage(desktop.page, I1, POINT_A);
      progress.pointA = await readPage(desktop.page);

      const mobile = await createStoryPage({ mobile: true, path });
      sessions.push(mobile);
      await waitForPage(mobile.page, OPENING, "all");
      progress.mobileOpening = await readPage(mobile.page);
      progress.mobileSwipeInput = await swipeStage(mobile.page, STAGE, 1);
      await waitForPage(mobile.page, INTRO, "all");
      progress.mobileEntryZero = await readPage(mobile.page);

      const errors = sessions.flatMap((session) => [...session.consoleErrors, ...session.pageErrors]);
      const { opening, entryZero } = progress;
      record({ name,
        claim: "a cover from Journey-level media opens on a Journey-level opening (whole-Journey chip, Journey note, no Point note, no observation, no counter); Previous does nothing; Next is a page change to canonical entry 0, the same intro asset, which keeps the whole-Journey chip and Journey note but now publishes its asset and reads 1 / 5; the next step reaches Point A",
        ...progress, errors,
        failed: opening.presentationId !== OPENING || opening.assetId !== INTRO
          || opening.pressed.join() !== "all" || opening.pointNote !== null || !opening.journeyNoteVisible
          || opening.observationAsset !== null || opening.observationRoutePoint !== null
          || progress.afterPrevious.presentationId !== OPENING
          || entryZero.presentationId !== INTRO || entryZero.assetId !== INTRO
          || entryZero.pressed.join() !== "all" || entryZero.pointNote !== null || !entryZero.journeyNoteVisible
          || entryZero.observationAsset !== INTRO || entryZero.observationRoutePoint !== null
          || progress.pointA.presentationId !== I1 || !progress.pointA.pointANoteVisible
          || progress.mobileOpening.presentationId !== OPENING || progress.mobileOpening.counter !== null
          || progress.mobileEntryZero.presentationId !== INTRO || progress.mobileEntryZero.counter !== "1 / 5"
          || errors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        errors: sessions.flatMap((session) => [...session.consoleErrors, ...session.pageErrors]), failed: true });
    } finally {
      for (const session of sessions) await session.page.close();
    }
  }
} catch (error) {
  // The accumulated checks are this lane's only diagnostic record; a thrown
  // step must not take them down with it (#439).
  console.log(JSON.stringify(checks, null, 2));
  throw error;
} finally {
  await browser.close();
}

console.log(JSON.stringify(checks, null, 2));
if (failed) process.exitCode = 1;
