import { assertOrganizerScrollEdges } from "./qa-organizer-scroll-edges.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assertStoryScrollEdges, assertStoryScrollResize } from "./qa-story-scroll-edges.mjs";
const scrollNoteFixtures = JSON.parse(await readFile(new URL("../src/preview/storyScrollEdgeFixtures.json", import.meta.url), "utf8"));
import { revealStoryViewingOptions } from "./qa-browser.mjs";
/**
 * #595 browser QA: grouped Route Point notes stay narrative beats.
 *
 * Grouping a Route Point under a Stop changes its chapter, never who owns its
 * note. This lane drives the production Story and Journey Playback previews
 * over the grouped-notes fixture (ProductQaPreview `qaMode=grouped-notes`):
 *
 *   S  Stop, own note + photo          A  grouped, short note + photo
 *   B  grouped, note only              C  grouped, long note + photo + video
 *   T  Stop, photo                     V  ungrouped via, note only
 *   U  Stop, photo
 *
 * Story order: s1, a1, note:B, c1, c2, t1, note:V, u1.
 *
 * Everything is real browser input (keyboard on the stage, mouse and touch
 * drags, button clicks and taps) read back from the product's own DOM state.
 * No state setters, no forced clicks, no patched media elements.
 */
import { launchQaBrowser } from "./qa-browser.mjs";

const origin = process.env.QA_ORIGIN ?? "http://127.0.0.1:4173";
const STORY_PATH = "/?qaState=journey-story&qaMode=grouped-notes";
const PLAYBACK_PATH = "/?qaState=journey-playback&qaMode=grouped-notes";
const NOTES_ONLY_STORY_PATH = "/?qaState=journey-story&qaMode=notes-only";
const NOTE_Q = "note:no-point-q";
const NOTE_R = "note:no-point-r";
const NOTE_W = "note:no-point-w";
const Q_NOTE = "Q 的感想";
const R_NOTE = "R 的感想";
const W_NOTE = "W 的感想";
const STAGE = ".journey-story__media";

const S1 = "nb-media-s1";
const A1 = "nb-media-a1";
const C1 = "nb-media-c1";
const C2 = "nb-media-c2";
const T1 = "nb-media-t1";
const U1 = "nb-media-u1";
const NOTE_B = "note:nb-point-b";
const NOTE_V = "note:nb-point-v";
const ASSET_URLS = {
  [S1]: "/artworks/china-handscroll.jpg",
  [A1]: "/artworks/mughal-akbarnama.jpg",
  [C1]: "/artworks/egypt-coffin.jpg",
  [C2]: "/demo-media/east-star-orbit.webm",
  [T1]: "/artworks/hokusai-wave.jpg",
  [U1]: "/artworks/monet-water-lilies.jpg",
};
const S_NOTE = "停靠点 S 自己的感想";
const A_NOTE = "A 的感想";
const B_NOTE = "B 只留下了一句话";
const C_NOTE_START = "第 1 段：雨停以后";
const V_NOTE = "路过 V 时想到的";

const browser = await launchQaBrowser({ args: ["--autoplay-policy=no-user-gesture-required"] });
const checks = [];
let failed = false;

function record(entry) {
  checks.push(entry);
  if (entry.failed) {
    failed = true;
    console.error(JSON.stringify({ failedScenario: entry.name, error: entry.error ?? "scenario invariant mismatch", stack: entry.stack }));
    if (process.env.GITHUB_ACTIONS === "true") {
      const escape = (value) => String(value).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
      console.error(`::error title=${escape(entry.name)}::${escape(entry.error ?? "scenario invariant mismatch; inspect the recorded scenario")}`);
    }
  }
}

async function touchDriver(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const finger = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1 }];
  return {
    kind: "touch",
    down: async (x, y) => { await send("touchStart", finger(x, y)); },
    move: async (x, y) => { await send("touchMove", finger(x, y)); },
    up: async () => { await send("touchEnd", []); },
    tap: async (x, y) => { await send("touchStart", finger(x, y)); await send("touchEnd", []); },
  };
}

function mouseDriver(page) {
  return {
    kind: "mouse",
    down: async (x, y) => { await page.mouse.move(x, y); await page.mouse.down(); },
    move: async (x, y) => { await page.mouse.move(x, y); },
    up: async () => { await page.mouse.up(); },
    tap: async (x, y) => { await page.mouse.click(x, y); },
  };
}

async function openPage({ path, viewport, mobile = false }) {
  const page = await browser.newPage({
    viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1, reducedMotion: "reduce",
  });
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/api/auth/get-session", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: "null",
  }));
  const reads = [];
  const batches = [];
  await page.route("**/api/uploads/assets/read-urls", (route) => {
    const { assetIds } = route.request().postDataJSON();
    batches.push(assetIds);
    reads.push(...assetIds);
    const entries = assetIds.filter((id) => ASSET_URLS[id]).map((id) => [id, {
      url: `${origin}${ASSET_URLS[id]}`, expiresAt: "2099-01-01T00:00:00.000Z",
    }]);
    return route.fulfill({ json: { reads: Object.fromEntries(entries) } });
  });
  await page.route("**/api/uploads/assets/*/read-url", (route) => {
    const id = /\/assets\/([^/]+)\/read-url/.exec(new URL(route.request().url()).pathname)?.[1] ?? "";
    reads.push(id);
    const asset = ASSET_URLS[id];
    if (!asset) return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ url: `${origin}${asset}`, expiresAt: "2099-01-01T00:00:00.000Z" }),
    });
  });
  await page.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
  const pointer = mobile ? await touchDriver(page) : mouseDriver(page);
  return { page, pointer, consoleErrors, pageErrors, reads, batches };
}

/** The product's own published state of the Story stage and its note owners. */
async function storyState(page) {
  return await page.evaluate((selector) => {
    const section = document.querySelector(selector);
    const pages = section?.querySelector("[data-story-media-pages]");
    const current = pages?.querySelector('[data-media-page="current"]');
    const block = section?.querySelector(".story-point-note");
    const blockText = block?.querySelector(".story-point-note__text");
    const sheet = section?.querySelector(".story-point-note-sheet");
    const video = pages?.parentElement?.querySelector("video[data-shared-media-id]")
      ?? document.querySelector(".journey-story__media video");
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { top: box.top, left: box.left, width: box.width, height: box.height, bottom: box.bottom, right: box.right };
    };
    return {
      currentId: current?.getAttribute("data-media-page-id") ?? null,
      ready: current?.getAttribute("data-media-page-ready") === "true",
      presentation: pages?.getAttribute("data-media-presentation") ?? null,
      kind: pages?.getAttribute("data-current-media-kind") ?? null,
      noteText: current?.querySelector(".story-media-pages__note-text")?.textContent ?? null,
      noteLabel: current?.querySelector(".story-media-pages__note-label")?.textContent ?? null,
      blockOwner: block?.getAttribute("data-story-point-note") ?? null,
      blockText: blockText?.textContent ?? null,
      blockClamped: block?.getAttribute("data-story-point-note-clamped") === "true",
      blockOverflow: blockText ? blockText.scrollHeight > blockText.clientHeight + 1 : null,
      blockRect: rect(block),
      expandVisible: Boolean(block?.querySelector(".story-point-note__expand")),
      sheetOpen: Boolean(sheet),
      sheetText: sheet?.querySelector(".story-point-note-sheet__text")?.textContent ?? null,
      sheetRect: rect(sheet),
      sheetOverscroll: sheet ? getComputedStyle(sheet.querySelector(".story-point-note-sheet__body")).overscrollBehaviorY : null,
      copyNote: Boolean(document.querySelector(".journey-story__copy .journey-story__point-note")),
      overlayNote: Boolean(section?.querySelector(".revealed-note")),
      currentPointLabel: document.querySelector(".journey-story__current-point")?.textContent ?? null,
      sectionRect: rect(section),
      pagesRect: rect(pages),
      requested: section?.getAttribute("data-media-requested") ?? null,
      videoTime: video ? video.currentTime : null,
      videoPaused: video ? video.paused : null,
      storyOpen: Boolean(document.querySelector(".journey-story")),
      viewport: { width: innerWidth, height: innerHeight },
    };
  }, STAGE);
}

async function markBlock(page) {
  await page.evaluate(() => {
    const block = document.querySelector(".story-point-note");
    if (block) block.dataset.qaKept = "true";
  });
}

async function blockKept(page) {
  return await page.evaluate(() => document.querySelector(".story-point-note")?.dataset.qaKept === "true");
}

async function waitForCurrent(page, id, timeout = 10_000) {
  await page.waitForFunction(({ selector, expected }) => {
    const pages = document.querySelector(selector)?.querySelector("[data-story-media-pages]");
    const current = pages?.querySelector('[data-media-page="current"]');
    return current?.getAttribute("data-media-page-id") === expected
      && current?.getAttribute("data-media-page-ready") === "true"
      && pages?.getAttribute("data-media-presentation") === "settled";
  }, { selector: STAGE, expected: id }, { polling: "raf", timeout });
}

// The first media can be settled while the Story dialog is still finishing
// its opening scale, so its rect is a frame of that motion rather than the
// resting stage. Wait until the stage reads the same box on consecutive frames.
async function waitForStableStage(page, timeout = 5_000) {
  await page.waitForFunction((selector) => {
    const rect = document.querySelector(selector)?.querySelector("[data-story-media-pages]")?.getBoundingClientRect();
    if (!rect) return false;
    const box = [rect.left, rect.top, rect.width, rect.height].map((value) => value.toFixed(2)).join(",");
    const state = window.__noteBeatsStageBox ?? { box: null, frames: 0 };
    state.frames = state.box === box ? state.frames + 1 : 0;
    state.box = box;
    window.__noteBeatsStageBox = state;
    return state.frames >= 3;
  }, STAGE, { polling: "raf", timeout });
}

async function pressOnStage(page, key) {
  await page.evaluate((selector) => (
    document.querySelector(selector)?.querySelector("[data-story-media-pages]")?.focus()
  ), STAGE);
  await page.keyboard.press(key);
}

async function swipe(session, direction, startOn = "[data-story-media-pages]") {
  const { page, pointer } = session;
  const geometry = await page.evaluate(({ selector, target }) => {
    const element = document.querySelector(selector)?.querySelector(target) ?? document.querySelector(target);
    const bounds = element.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height * 0.4, width: bounds.width };
  }, { selector: STAGE, target: startOn });
  const travel = Math.min(320, geometry.width * 0.45) * (direction > 0 ? -1 : 1);
  await pointer.down(geometry.x, geometry.y);
  for (let step = 1; step <= 10; step += 1) {
    await pointer.move(geometry.x + travel * (step / 10), geometry.y);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }
  await pointer.up();
}

async function tapSelector(session, selector) {
  const box = await session.page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} has no hit box`);
  const probe = await session.page.evaluate(({ query, x, y }) => {
    const target = document.querySelector(query);
    const at = document.elementFromPoint(x, y);
    // What the tap actually delivers, for the diagnostic below.
    window.__qaTapEvents = [];
    for (const type of ["pointerdown", "pointerup", "click", "touchend"]) {
      document.addEventListener(type, (event) => {
        window.__qaTapEvents?.push(`${type}:${event.target instanceof Element ? event.target.className : ""}`);
      }, { capture: true, once: true });
    }
    return {
      hit: Boolean(target?.contains(at)),
      hitClass: at instanceof Element ? String(at.className).slice(0, 80) : null,
      // Page age at the tap (#718 triage).
      pageAgeMs: Math.round(performance.now()),
    };
  }, { query: selector, x: box.x + box.width / 2, y: box.y + box.height / 2 });
  if (session.pointer.kind === "touch") await session.page.locator(selector).tap();
  else await session.pointer.tap(box.x + box.width / 2, box.y + box.height / 2);
  return { ...probe, width: box.width, height: box.height };
}

// Within one moment the stage must not move at all (0.5 px); across Route
// Points the Story sheet's own entrance can still be settling by a pixel.
const sameRect = (left, right, tolerance = 0.5) => Boolean(left && right
  && ["top", "left", "width", "height"].every((key) => Math.abs(left[key] - right[key]) <= tolerance));

/** Tap the note's expand entry; on a miss, say what the tap hit and delivered. */
async function openNoteSheet(session) {
  const { page } = session;
  const expand = await tapSelector(session, ".story-point-note__expand");
  try {
    await page.locator(".story-point-note-sheet").waitFor({ state: "visible", timeout: 5_000 });
  } catch (error) {
    const delivered = await page.evaluate(() => window.__qaTapEvents ?? []);
    throw new Error(`expand did not open the sheet: ${JSON.stringify({ expand, delivered, state: await storyState(page) })}`,
      { cause: error });
  }
  return expand;
}

/** Expanding and collapsing the long note must not touch the stage at all. */
async function toggleLongNote(session) {
  const { page } = session;
  const before = await storyState(page);
  const expand = await openNoteSheet(session);
  const expanded = await storyState(page);
  // Grouped-note continuity and scroll-boundary coverage have different inputs.
  // The fixed long/short/resize matrix below owns mandatory overflow assertions.

  // A drag on the sheet scrolls the sheet; it must never page the stage.
  await swipe(session, 1, ".story-point-note-sheet__body");
  await page.waitForTimeout(400);
  const afterSheetDrag = await storyState(page);
  const collapse = await tapSelector(session, ".story-point-note-sheet__close");
  await page.locator(".story-point-note-sheet").waitFor({ state: "detached", timeout: 5_000 });
  const collapsed = await storyState(page);
  const stable = (state) => sameRect(state.pagesRect, before.pagesRect)
    && state.currentId === before.currentId && state.requested === before.requested
    && (before.videoTime === null || (state.videoTime !== null && (before.videoPaused
      ? Math.abs(state.videoTime - before.videoTime) < 0.05 : state.videoTime >= before.videoTime - 0.05)));
  return {
    before, expanded, afterSheetDrag, collapsed, expand, collapse,
    failed: !before.blockClamped || !before.blockOverflow || !before.expandVisible
      || !before.blockText?.startsWith(C_NOTE_START)
      || !expanded.sheetOpen || expanded.sheetText !== before.blockText
      || expanded.blockText !== before.blockText
      || !stable(expanded) || !stable(afterSheetDrag) || !stable(collapsed)
      || !expanded.storyOpen || !collapsed.storyOpen || collapsed.sheetOpen
      || collapsed.blockText !== before.blockText
      || expanded.sheetOverscroll !== "contain"
      || !expand.hit || !collapse.hit || expand.height < 44 || collapse.height < 44,
  };
}

async function assertExpandablePreview(page, text, scenario) {
  const preview = await storyState(page);
  assert.equal(preview.blockText, text, `${scenario}: exact fixture text`);
  assert.equal(preview.blockClamped, true, `${scenario}: the preview must actually be clamped before asking to expand`);
  assert.equal(preview.blockOverflow, true, `${scenario}: hidden preview content is required for an expand entry`);
  assert.equal(preview.expandVisible, true, `${scenario}: a clipped preview must expose its existing expand entry`);
}

try {
  for (const result of await assertOrganizerScrollEdges(browser, origin)) record(result);
  // ---------------------------------------------------------------- Deterministic scroll-edge matrix
  // Native scrollTo exercises exact browser boundaries without faking dimensions
  // or observer flags. Desktop keys and touch gestures are checked as well.
  const scrollViewports = [
    { viewport: { width: 1280, height: 800 }, mobile: false },
    ...[{ width: 320, height: 740 }, { width: 360, height: 740 },
      { width: 390, height: 844 }, { width: 430, height: 932 },
      { width: 844, height: 390 }].map((viewport) => ({ viewport, mobile: true })),
  ];
  for (const { viewport, mobile } of scrollViewports) {
    for (const kind of ["long", "short"]) {
      const fixture = scrollNoteFixtures[kind];
      const name = `story-scroll-${kind}-${viewport.width}x${viewport.height}`;
      // A short note need not clamp on desktop. Open it through the real
      // narrow preview first, then resize the still-open sheet to the test size.
      const openingViewport = kind === "short" ? { width: 320, height: 1000 } : viewport;
      const session = await openPage({
        path: `/?qaState=journey-story&qaMode=${fixture.mode}&qaRoutePoint=nb-point-c`, viewport: openingViewport, mobile,
      });
      const progress = {};
      try {
        const { page } = session;
        await waitForCurrent(page, C1);
        await waitForStableStage(page);
        await assertExpandablePreview(page, fixture.text, name);
        await openNoteSheet(session);
        if (kind === "short") {
          await page.setViewportSize(viewport);
          await waitForStableStage(page);
        }
        assert.deepEqual(page.viewportSize(), viewport, `${name}: use the declared viewport`);
        progress.states = await assertStoryScrollEdges(page, {
          text: fixture.text, scenario: name, overflow: kind === "long", pointer: session.pointer,
        });
        await tapSelector(session, ".story-point-note-sheet__close");
        await page.locator(".story-point-note-sheet").waitFor({ state: "detached", timeout: 5_000 });
        assert.equal(await page.locator(".story-point-note-sheet__body[data-scroll-before]").count(), 0,
          `${name}: closing removes the observed surface`);
        record({ name, ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
          failed: session.consoleErrors.length > 0 || session.pageErrors.length > 0 });
      } catch (error) {
        record({ name, ...progress, error: String(error), stack: error?.stack,
          consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
      } finally { await session.page.close(); }
    }
  }
  for (const width of [320, 360, 390, 430]) {
    const portrait = { width, height: 1000 };
    const landscape = { width: 1000, height: width };
    const fixture = scrollNoteFixtures.resize;
    const name = `story-scroll-resize-${width}`;
    const session = await openPage({
      path: `/?qaState=journey-story&qaMode=${fixture.mode}&qaRoutePoint=nb-point-c`, viewport: portrait, mobile: true,
    });
    const progress = {};
    try {
      const { page } = session;
      await waitForCurrent(page, C1);
      await waitForStableStage(page);
      await assertExpandablePreview(page, fixture.text, name);
      await openNoteSheet(session);
      progress.states = await assertStoryScrollResize(page, { text: fixture.text, scenario: name, portrait, landscape });
      record({ name, ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: session.consoleErrors.length > 0 || session.pageErrors.length > 0 });
    } catch (error) {
      record({ name, ...progress, error: String(error), stack: error?.stack,
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally { await session.page.close(); }
  }

  // ---------------------------------------------------------------- Story desktop
  {
    const name = "story-grouped-notes-desktop";
    const session = await openPage({ path: STORY_PATH, viewport: { width: 1280, height: 800 } });
    const progress = {};
    try {
      const { page } = session;
      await waitForCurrent(page, S1);
      await waitForStableStage(page);
      progress.s1 = await storyState(page);
      progress.initialMediaReadBatches = session.batches.map((ids) => [...ids]);
      assert.ok(session.batches.some((ids) => ids.includes(S1) && ids.includes(A1)),
        "the initial Story photo and its warm neighbor share one request");
      await pressOnStage(page, "ArrowRight");
      await waitForCurrent(page, A1);
      progress.a1 = await storyState(page);
      // Keyboard onto the note-only Route Point, between its media neighbours.
      await pressOnStage(page, "ArrowRight");
      await waitForCurrent(page, NOTE_B);
      progress.noteB = await storyState(page);
      progress.noteBReads = session.reads.filter((id) => decodeURIComponent(id).startsWith("note:"));
      // Its explicit Next button leaves it.
      await page.locator('.journey-story__media-nav [data-video-step="next"]').click();
      await waitForCurrent(page, C1);
      progress.c1 = await storyState(page);
      progress.toggle = await toggleLongNote(session);
      // A swipe after the toggle still pages the stage, and the block stays
      // mounted (not replayed) while the cursor stays on C.
      await markBlock(page);
      await swipe(session, 1);
      await waitForCurrent(page, C2);
      progress.c2 = await storyState(page);
      progress.blockKeptAcrossC = await blockKept(page);
      // On the video the toggle must not seek or restart the transport.
      progress.videoToggle = await toggleLongNote(session);
      await page.locator('.journey-story__media-nav [data-video-step="next"]').click();
      await waitForCurrent(page, T1);
      progress.afterToggle = await storyState(page);
      await pressOnStage(page, "ArrowRight");
      await waitForCurrent(page, NOTE_V);
      progress.noteV = await storyState(page);
      // Back across the note pages by swipe and keyboard.
      await swipe(session, -1);
      await waitForCurrent(page, T1);
      await pressOnStage(page, "ArrowLeft");
      await waitForCurrent(page, C2);
      await pressOnStage(page, "ArrowLeft");
      await waitForCurrent(page, C1);
      await pressOnStage(page, "ArrowLeft");
      await waitForCurrent(page, NOTE_B);
      await swipe(session, -1);
      await waitForCurrent(page, A1);
      progress.back = await storyState(page);
      record({ name,
        claim: "desktop Story steps onto and off the note-only Route Point by keyboard, button and swipe; each media shows its own Route Point's note above the stage (parent and child notes are separate owners); the long note clamps and expands over the stage without moving or reloading it; the transit via is its own note page",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: progress.s1.blockOwner !== "nb-point-s" || !progress.s1.blockText?.includes(S_NOTE)
          || progress.s1.copyNote || progress.s1.blockRect === null
          || progress.s1.blockRect.bottom > progress.s1.pagesRect.top + 1
          || progress.a1.blockOwner !== "nb-point-a" || !progress.a1.blockText?.includes(A_NOTE)
          || progress.a1.blockText?.includes(S_NOTE) || progress.a1.copyNote
          || !progress.a1.currentPointLabel?.includes("STOP S 港湾 · A 石阶")
          || !sameRect(progress.a1.pagesRect, progress.s1.pagesRect, 2)
          || progress.noteB.kind !== "note" || !progress.noteB.noteText?.includes(B_NOTE)
          || !progress.noteB.noteLabel?.includes("STOP S 港湾 · B 茶摊")
          || progress.noteB.blockOwner !== null || progress.noteB.copyNote
          || !sameRect(progress.noteB.pagesRect, progress.s1.pagesRect, 2)
          || progress.noteBReads.length > 0
          || progress.c1.blockOwner !== "nb-point-c"
          || progress.toggle.failed
          || progress.c2.blockOwner !== "nb-point-c" || !progress.blockKeptAcrossC
          || progress.c2.kind !== "video" || progress.videoToggle.failed
          || progress.noteV.kind !== "note" || !progress.noteV.noteText?.includes(V_NOTE)
          || progress.back.currentId !== A1
          || session.consoleErrors.length > 0 || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------- Story autoplay
  {
    const name = "story-grouped-notes-autoplay";
    const session = await openPage({ path: STORY_PATH, viewport: { width: 1280, height: 800 } });
    const progress = {};
    try {
      const { page } = session;
      await waitForCurrent(page, S1);
      await pressOnStage(page, "ArrowRight");
      await waitForCurrent(page, A1);
      const startedAt = Date.now();
      await page.locator(".journey-story__media-autobrowse").click();
      await waitForCurrent(page, NOTE_B, 12_000);
      progress.reachedNoteMs = Date.now() - startedAt;
      const onNoteAt = Date.now();
      // The note page is ready the moment it is shown, so autoplay never stalls
      // on it: it leaves after the shared note dwell (3.5 s + 18 ms per char).
      await waitForCurrent(page, C1, 12_000);
      progress.noteDwellMs = Date.now() - onNoteAt;
      progress.c1 = await storyState(page);
      await page.locator(".journey-story__media-autobrowse").click();
      record({ name,
        claim: "Story autoplay walks A -> note-only B -> C and holds the note page for the shared note dwell instead of skipping it or stalling",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: progress.noteDwellMs < 3_000 || progress.noteDwellMs > 9_500
          || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------- Story mobile touch
  for (const viewport of [{ width: 360, height: 740 }, { width: 390, height: 844 }]) {
    const name = `story-grouped-notes-touch-${viewport.width}`;
    const session = await openPage({ path: STORY_PATH, viewport, mobile: true });
    const progress = {};
    try {
      const { page } = session;
      await waitForCurrent(page, S1);
      await waitForStableStage(page);
      progress.s1 = await storyState(page);
      await swipe(session, 1);
      await waitForCurrent(page, A1);
      // A touch swipe lands on the note page and another leaves it.
      await swipe(session, 1);
      await waitForCurrent(page, NOTE_B);
      progress.noteB = await storyState(page);
      await swipe(session, -1);
      await waitForCurrent(page, A1);
      await swipe(session, 1);
      await waitForCurrent(page, NOTE_B);
      await swipe(session, 1);
      await waitForCurrent(page, C1);
      progress.c1 = await storyState(page);
      progress.toggle = await toggleLongNote(session);
      await markBlock(page);
      await swipe(session, 1);
      await waitForCurrent(page, C2);
      progress.afterToggleSwipe = await storyState(page);
      progress.blockKeptAcrossC = await blockKept(page);
      const firstScreen = (state) => Boolean(state.pagesRect && state.blockRect
        && state.blockRect.top >= 0 && state.blockRect.bottom <= state.pagesRect.top + 1
        && state.pagesRect.bottom <= state.viewport.height + 0.5 && state.pagesRect.height >= 120);
      record({ name,
        claim: "on a touch phone the note block sits above the stage with the stage still inside the first screen, touch swipes page onto and off the note-only Route Point, and tapping expand/collapse on the long note leaves the stage untouched and swipeable",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: !firstScreen(progress.s1) || !firstScreen(progress.c1)
          || progress.noteB.kind !== "note" || !progress.noteB.noteText?.includes(B_NOTE)
          || progress.toggle.failed
          || progress.toggle.expanded.sheetRect === null
          || progress.toggle.expanded.sheetRect.bottom > viewport.height + 0.5
          || progress.afterToggleSwipe.currentId !== C2 || !progress.blockKeptAcrossC
          || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------- Story direct open
  {
    const name = "story-grouped-notes-direct-open";
    const session = await openPage({
      path: `${STORY_PATH}&qaRoutePoint=nb-point-b`, viewport: { width: 1280, height: 800 },
    });
    const progress = {};
    try {
      await waitForCurrent(session.page, NOTE_B);
      progress.opened = await storyState(session.page);
      progress.observation = await session.page.evaluate(() => ({
        routePoint: document.querySelector("main.living-atlas")?.getAttribute("data-qa-story-observation-route-point") ?? null,
        asset: document.querySelector("main.living-atlas")?.getAttribute("data-qa-story-observation-asset") ?? null,
      }));
      record({ name,
        claim: "opening Story on a note-only Route Point (a deep link or a Playback return) lands on its note page and publishes that Route Point with no asset",
        ...progress, pageErrors: session.pageErrors,
        failed: progress.opened.kind !== "note" || !progress.opened.noteText?.includes(B_NOTE)
          || progress.observation.routePoint !== "nb-point-b" || progress.observation.asset !== null
          || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------- Notes-only Journey
  // A Journey with no visual media: its three note-only Route Points (Q grouped
  // under Stop P, Stop R, the ungrouped via W) are its Story, as text pages.
  for (const mobile of [false, true]) {
    const name = mobile ? "story-notes-only-touch-390" : "story-notes-only-desktop";
    const session = await openPage({
      path: NOTES_ONLY_STORY_PATH,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      mobile,
    });
    const progress = { visited: [] };
    try {
      const { page } = session;
      const visit = async (id) => {
        await waitForCurrent(page, id);
        const state = await storyState(page);
        progress.visited.push({ id, kind: state.kind, noteText: state.noteText, noteLabel: state.noteLabel,
          counter: await page.locator("[data-story-media-counter]").count(),
          inViewport: Boolean(state.pagesRect && state.pagesRect.top >= 0
            && state.pagesRect.bottom <= state.viewport.height + 0.5) });
        return state;
      };
      await visit(NOTE_Q);
      if (mobile) {
        await swipe(session, 1);
        await visit(NOTE_R);
        await swipe(session, 1);
        await visit(NOTE_W);
        await swipe(session, -1);
        await visit(NOTE_R);
        await swipe(session, -1);
        await visit(NOTE_Q);
      } else {
        await page.locator('.journey-story__media-nav [data-video-step="next"]').click();
        await visit(NOTE_R);
        await pressOnStage(page, "ArrowRight");
        await visit(NOTE_W);
        await swipe(session, -1);
        await visit(NOTE_R);
        await page.locator('.journey-story__media-nav [data-video-step="previous"]').click();
        await visit(NOTE_Q);
      }
      // Autoplay walks all three in order and wraps at the Journey boundary.
      const play = mobile ? ".journey-story__mobile-media-play" : ".journey-story__media-autobrowse";
      if (mobile) await page.locator(play).tap();
      else await page.locator(play).click();
      const started = Date.now();
      await waitForCurrent(page, NOTE_R, 12_000);
      progress.firstDwellMs = Date.now() - started;
      await waitForCurrent(page, NOTE_W, 12_000);
      await waitForCurrent(page, NOTE_Q, 12_000);
      progress.wrapped = true;
      if (mobile) await page.locator(play).tap();
      else await page.locator(play).click();
      progress.fullscreenEntries = await page.locator(
        ".journey-story__fullscreen-entry, .journey-story__mobile-media-fullscreen, .journey-story-fullscreen",
      ).count();
      // #616: a chip on a Route Point with nothing to say keeps the truthful
      // empty chapter; a chip on a note-only one lands on its note page.
      const chip = (id) => page.locator(`.journey-story button[data-route-point-id="${id}"]`);
      if (mobile) await revealStoryViewingOptions(page);
      if (mobile) await chip("no-point-x").tap(); else await chip("no-point-x").click();
      await page.waitForFunction(() => document.querySelector(".journey-story")?.getAttribute("data-has-media") === "false",
        null, { timeout: 5_000 });
      progress.emptyChip = {
        pressed: await chip("no-point-x").getAttribute("aria-pressed"),
        stage: await page.locator(".journey-story__media").count(),
      };
      if (mobile) await revealStoryViewingOptions(page);
      if (mobile) await chip("no-point-w").tap(); else await chip("no-point-w").click();
      await visit(NOTE_W);
      progress.noteChipPressed = await chip("no-point-w").getAttribute("aria-pressed");
      const order = progress.visited.map((entry) => entry.id);
      record({ name,
        claim: "a Journey with no media presents its three note-only Route Points as Story text pages: buttons/keyboard/swipe (desktop) or touch swipe (390) and autoplay step through them in canonical order with the shared dwell and wrap at the boundary, the counter stays hidden, fullscreen is not offered, an empty Route Point keeps the #616 empty chapter and a note-only chip lands on its page",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: order.join() !== [NOTE_Q, NOTE_R, NOTE_W, NOTE_R, NOTE_Q, NOTE_W].join()
          || progress.visited.some((entry) => entry.kind !== "note" || entry.counter !== 0 || !entry.inViewport)
          || !progress.visited[0].noteText?.includes(Q_NOTE)
          || !progress.visited[0].noteLabel?.includes("STOP P 渡口 · Q 码头")
          || !progress.visited[1].noteText?.includes(R_NOTE)
          || !progress.visited[2].noteText?.includes(W_NOTE)
          || progress.firstDwellMs < 3_000 || progress.firstDwellMs > 9_500
          || progress.fullscreenEntries !== 0
          || progress.emptyChip.pressed !== "true" || progress.emptyChip.stage !== 0
          || progress.noteChipPressed !== "true"
          || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  {
    const name = "playback-notes-only";
    const session = await openPage({ path: `${PLAYBACK_PATH}&qaNotesOnly=1`, viewport: { width: 1280, height: 800 } });
    const progress = { beats: [] };
    try {
      const { page } = session;
      const root = page.locator(".journey-playback");
      await root.waitFor({ state: "visible", timeout: 10_000 });
      await page.locator('.journey-playback__controls button[aria-label="暂停播放"]').click({ timeout: 3_000 }).catch(() => undefined);
      // Steps: 0 intro, 1 stop P, 2 note Q, 3 travel, 4 stop R, 5 note W, 6 travel, 7 stop X, 8 outro.
      for (let index = 0; index < 8; index += 1) {
        const step = Number(await root.getAttribute("data-playback-step"));
        progress.beats.push(await page.evaluate(() => {
          const playback = document.querySelector(".journey-playback");
          const beat = playback?.querySelector(".journey-playback__note-beat");
          return {
            step: playback?.getAttribute("data-playback-step"),
            phase: playback?.getAttribute("data-playback-phase"),
            beatOwner: beat?.getAttribute("data-playback-note-beat") ?? null,
            transit: beat?.getAttribute("data-playback-transit-note") === "true",
            beatText: beat?.textContent ?? null,
            captionNote: playback?.querySelector(".journey-playback__stop blockquote")?.textContent ?? null,
          };
        }));
        await root.focus();
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction((previous) => (
          document.querySelector(".journey-playback")?.getAttribute("data-playback-step") !== String(previous)
        ), step, { timeout: 5_000 }).catch(() => undefined);
      }
      const notes = progress.beats.filter((beat) => beat.phase === "note");
      const stopR = progress.beats.find((beat) => beat.captionNote?.includes(R_NOTE));
      record({ name,
        claim: "full Playback of a Journey with no media plays the grouped note as a note beat inside its Stop chapter, Stop R's note on its arrival, and the ungrouped via as a transit note beat",
        ...progress, pageErrors: session.pageErrors,
        failed: notes.map((beat) => beat.beatOwner).join() !== "no-point-q,no-point-w"
          || notes[0].transit || !notes[0].beatText?.includes(Q_NOTE) || !notes[0].beatText?.includes("STOP 1")
          || !notes[1].transit || notes[1].beatText?.includes("STOP") || !notes[1].beatText?.includes(W_NOTE)
          || !stopR || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }

  // ---------------------------------------------------------------- Journey Playback
  for (const mobile of [false, true]) {
    const name = mobile ? "playback-grouped-notes-touch-390" : "playback-grouped-notes-desktop";
    const session = await openPage({
      path: PLAYBACK_PATH,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      mobile,
    });
    const progress = {};
    try {
      const { page } = session;
      await page.locator(".journey-playback").waitFor({ state: "visible", timeout: 10_000 });
      const readBeat = () => page.evaluate(() => {
        const root = document.querySelector(".journey-playback");
        const beat = root?.querySelector(".journey-playback__note-beat");
        const caption = root?.querySelector(".journey-playback__stop");
        const box = beat?.getBoundingClientRect();
        return {
          step: root?.getAttribute("data-playback-step") ?? null,
          phase: root?.getAttribute("data-playback-phase") ?? null,
          beatOwner: beat?.getAttribute("data-playback-note-beat") ?? null,
          beatTransit: beat?.getAttribute("data-playback-transit-note") === "true",
          beatText: beat?.textContent ?? null,
          beatInViewport: Boolean(box && box.top >= 0 && box.bottom <= innerHeight + 0.5),
          captionPoint: caption?.querySelector("[data-playback-caption-point]")?.getAttribute("data-playback-caption-point") ?? null,
          captionHeading: caption?.querySelector("h3")?.textContent ?? null,
          captionNote: caption?.querySelector("blockquote")?.textContent ?? null,
          stopCaption: Boolean(caption),
        };
      });
      const stepTo = async (step) => {
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const current = Number(await page.locator(".journey-playback").getAttribute("data-playback-step"));
          if (current === step) return;
          await page.locator(".journey-playback").focus();
          await page.keyboard.press(current < step ? "ArrowRight" : "ArrowLeft");
          await page.waitForFunction((previous) => (
            document.querySelector(".journey-playback")?.getAttribute("data-playback-step") !== String(previous)
          ), current, { timeout: 5_000 }).catch(() => undefined);
        }
        throw new Error(`Playback did not reach step ${step}`);
      };
      // Steps: 0 intro, 1 stop S, 2 s1, 3 a1, 4 note B, 5 note C, 6 c1, 7 c2,
      // 8 travel, 9 stop T, 10 t1, 11 note V, 12 travel, 13 stop U, 14 u1, 15 outro.
      await page.locator('.journey-playback__controls button[aria-label="暂停播放"]').click({ timeout: 3_000 }).catch(() => undefined);
      await stepTo(2);
      progress.s1 = await readBeat();
      await stepTo(3);
      progress.a1 = await readBeat();
      await stepTo(4);
      progress.noteB = await readBeat();
      await stepTo(5);
      progress.noteC = await readBeat();
      await stepTo(11);
      progress.noteV = await readBeat();
      await stepTo(4);
      await page.locator(".journey-playback__close").click();
      await page.waitForFunction(() => document.querySelector("main[data-qa-grouped-notes]")
        ?.getAttribute("data-qa-return-reason") !== null, null, { timeout: 5_000 });
      progress.returned = await page.evaluate(() => {
        const main = document.querySelector("main[data-qa-grouped-notes]");
        return {
          routePoint: main?.getAttribute("data-qa-return-route-point") ?? null,
          asset: main?.getAttribute("data-qa-return-asset") ?? null,
        };
      });
      record({ name,
        claim: "Playback captions a grouped child's media with the child's own note and provenance label, plays the note-only child and the long note as their own beats in canonical order inside the Stop chapter, plays the ungrouped via as a transit note beat with no STOP caption, and returns from a note beat to the Route Point that owns it",
        ...progress, consoleErrors: session.consoleErrors, pageErrors: session.pageErrors,
        failed: progress.s1.captionPoint !== "nb-point-s" || !progress.s1.captionNote?.includes(S_NOTE)
          || progress.a1.captionPoint !== "nb-point-a" || !progress.a1.captionHeading?.includes("STOP S 港湾 · A 石阶")
          || !progress.a1.captionNote?.includes(A_NOTE) || progress.a1.captionNote?.includes(S_NOTE)
          || progress.noteB.phase !== "note" || progress.noteB.beatOwner !== "nb-point-b"
          || progress.noteB.beatTransit || !progress.noteB.beatText?.includes(B_NOTE)
          || !progress.noteB.beatText?.includes("STOP 1") || progress.noteB.stopCaption
          || !progress.noteB.beatInViewport
          || progress.noteC.phase !== "note" || progress.noteC.beatOwner !== "nb-point-c"
          || !progress.noteC.beatText?.includes(C_NOTE_START)
          || progress.noteV.phase !== "note" || progress.noteV.beatOwner !== "nb-point-v"
          || !progress.noteV.beatTransit || progress.noteV.beatText?.includes("STOP")
          || !progress.noteV.beatText?.includes(V_NOTE) || progress.noteV.stopCaption
          || progress.returned.routePoint !== "nb-point-b" || progress.returned.asset !== null
          || session.pageErrors.length > 0,
      });
    } catch (error) {
      record({ name, ...progress, error: error instanceof Error ? error.message : String(error),
        consoleErrors: session.consoleErrors, pageErrors: session.pageErrors, failed: true });
    } finally {
      await session.page.close();
    }
  }
} catch (error) {
  console.log(JSON.stringify(checks, null, 2));
  throw error;
} finally {
  await browser.close();
}

console.log(JSON.stringify(checks, null, 2));
if (failed) process.exitCode = 1;
