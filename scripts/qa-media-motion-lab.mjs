// #392: exercise the real StoryMediaPages and PlaybackMediaStage with public
// fixtures. Capture pointer samples while a gesture owns pixels, not just its
// before/after result. The lab carries no private Journey or auth session.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { launchQaBrowser } from "./qa-browser.mjs";
import { qaOrigin } from "./qa-harness/index.mjs";

const origin = qaOrigin();
const artifactDir = path.resolve("artifacts/media-motion-lab");
const browser = await launchQaBrowser();
const checks = [];
const viewports = [
  { name: "desktop", width: 1280, height: 800, mobile: false },
  { name: "phone-320", width: 320, height: 760, mobile: true },
  { name: "phone-360", width: 360, height: 780, mobile: true },
  { name: "phone-390", width: 390, height: 844, mobile: true },
  { name: "phone-430", width: 430, height: 920, mobile: true },
  { name: "phone-landscape", width: 844, height: 390, mobile: true },
];

await fs.mkdir(artifactDir, { recursive: true });

async function open({ mode = "explore", density = "sequence", scenario = "direct",
  viewport = viewports[0], reducedMotion = false, holdTargetBytes = null } = {}) {
  const page = await browser.newPage({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: viewport.mobile, hasTouch: viewport.mobile,
    reducedMotion: reducedMotion ? "reduce" : "no-preference",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  let releaseTargetBytes = () => undefined;
  let reportHeldTargetRequest = () => undefined;
  const heldTargetRequest = new Promise((resolve) => { reportHeldTargetRequest = resolve; });
  if (holdTargetBytes) {
    const gate = new Promise((resolve) => { releaseTargetBytes = resolve; });
    const asset = holdTargetBytes === "video" ? "qa-vertical-drift.webm" : "greek-amphora.jpg";
    await page.route(`**/${asset}`, async (route) => {
      reportHeldTargetRequest(route.request().url());
      await gate;
      await route.continue();
    });
  }
  const params = new URLSearchParams({ qaState: "media-motion-lab", mode, density, scenario });
  try {
    await page.goto(`${origin}/?${params}`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-media-motion-lab]").waitFor({ timeout: 20_000 });
    if (density !== "empty") {
      await page.locator('[data-media-motion-lab][data-stage-covered="true"]').waitFor({ timeout: 20_000 });
    }
  } catch (error) {
    await page.close();
    throw error;
  }
  return { page, errors, mode, density, scenario, viewport: viewport.name, reducedMotion,
    releaseTargetBytes, heldTargetRequest };
}

async function requireHeldTargetRequest(opened) {
  let timer;
  try {
    return await Promise.race([
      opened.heldTargetRequest,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("target bytes were not intercepted")), 8_000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function evidence(name, opened, detail = {}) {
  const { page, errors } = opened;
  const trace = await page.evaluate(() => window.__mediaMotionLab ?? { marks: [], native: [] });
  const state = await page.locator("[data-media-motion-lab]").evaluate((node) => ({ ...node.dataset }));
  const screenshot = `${name}.png`;
  await page.screenshot({ path: path.join(artifactDir, screenshot), fullPage: true });
  assert.deepEqual(errors, [], `browser errors in ${name}`);
  checks.push({ name, passed: true, ...detail, state, trace, screenshot });
}

async function run(name, config, exercise) {
  let opened;
  try {
    opened = await open(config);
    const detail = await exercise(opened.page, opened);
    await evidence(name, opened, detail);
  } catch (error) {
    checks.push({ name, passed: false, error: error instanceof Error ? error.stack : String(error) });
    if (opened?.page) {
      await opened.page.screenshot({ path: path.join(artifactDir, `${name}-failed.png`), fullPage: true }).catch(() => undefined);
    }
  } finally {
    await opened?.page.close();
  }
}

async function observeNextSharedClone(page) {
  await page.evaluate(() => {
    window.__mediaMotionLabCloneCapture = null;
    const observer = new MutationObserver((mutations) => {
      const clone = mutations.flatMap((mutation) => [...mutation.addedNodes])
        .find((node) => node instanceof HTMLElement && node.dataset.sharedElementClone === "media-motion-lab");
      if (!(clone instanceof HTMLElement)) return;
      const rect = clone.getBoundingClientRect();
      window.__mediaMotionLabCloneCapture = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true });
  });
}

async function capturedSharedClone(page) {
  await page.waitForFunction(() => window.__mediaMotionLabCloneCapture !== null, null, { timeout: 3_000 });
  const rect = await page.evaluate(() => window.__mediaMotionLabCloneCapture);
  assert.ok(rect.width > 0 && rect.height > 0, "shared-element clone has paintable geometry");
  return rect;
}

for (const mode of ["explore", "playback"]) {
  for (const density of ["empty", "single", "few", "sequence", "dense"]) {
    await run(`${mode}-${density}-portrait`, { mode, density, viewport: viewports[3] }, async (page) => {
      const lab = page.locator("[data-media-motion-lab]");
      assert.equal(await lab.getAttribute("data-mobile-v2"), "on");
      if (density === "empty") {
        assert.equal(await page.locator("[data-lab-empty-chapter]").count(), 1);
        assert.equal(await page.locator("[data-media-presentation]").count(), 0);
      } else {
        assert.equal(await lab.getAttribute("data-stage-covered"), "true");
        assert.equal(await lab.getAttribute("data-presented-media"), "lab-1");
        if (density === "single") {
          assert.equal(await page.getByRole("button", { name: "Next" }).count(), 0);
          assert.equal(await page.getByRole("button", { name: "Previous" }).count(), 0);
        }
        if (density === "dense" && mode === "playback") {
          assert.equal(await page.locator("[data-sequence-peek-count]").getAttribute("data-sequence-peek-count"), "2");
        }
      }
      return { mode, density };
    });
  }
}

for (const mode of ["explore", "playback"]) {
  await run(`${mode}-single-video-hero`, {
    mode, density: "single", scenario: "video-first", viewport: viewports[3],
  }, async (page) => {
    assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-presented-media"), "lab-1");
    assert.equal(await page.locator("[data-lab-stage] video").count(), 1);
    assert.ok(await page.locator("[data-lab-stage] video").evaluate((video) =>
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA));
    assert.equal(await page.getByRole("button", { name: "Next" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Previous" }).count(), 0);
    return { mode, density: "single", topology: "video" };
  });
}

for (const viewport of viewports) {
  await run(`layout-${viewport.name}`, { mode: "explore", density: "single", viewport }, async (page) => {
    const lab = page.locator("[data-media-motion-lab]");
    assert.equal(await lab.getAttribute("data-stage-covered"), "true");
    assert.equal(await lab.getAttribute("data-mobile-v2"), viewport.mobile ? "on" : "off");
    if (!viewport.mobile) return { viewport };
    await page.screenshot({ path: path.join(artifactDir, `layout-${viewport.name}-top.png`), fullPage: true });
    const dimensions = await lab.evaluate((node) => ({ clientHeight: node.clientHeight, scrollHeight: node.scrollHeight }));
    assert.ok(dimensions.scrollHeight > dimensions.clientHeight, "compact Lab content has its own scroll range");
    const lastDetail = page.locator(".media-motion-lab__inspector dd").last();
    await lastDetail.scrollIntoViewIfNeeded();
    const bottom = await lastDetail.boundingBox();
    const scrollTop = await lab.evaluate((node) => node.scrollTop);
    assert.ok(scrollTop > 0 && bottom && bottom.y >= 0 && bottom.y + bottom.height <= viewport.height,
      "the final inspector value is reachable within the compact viewport");
    return { viewport, dimensions, scrollTop };
  });
}

await run("direct-drag-reversal", { scenario: "direct", viewport: viewports[3] }, async (page) => {
  const stage = page.locator("[data-story-media-pages]");
  const box = await stage.boundingBox();
  assert.ok(box);
  const x = box.x + box.width * 0.55;
  const y = box.y + box.height * 0.5;
  const sample = () => stage.evaluate((node) => ({
    phase: node.dataset.mediaPresentation,
    owner: node.querySelector('[data-media-presented="true"]')?.getAttribute("data-media-page-id"),
    transform: node.querySelector('[data-media-page-id="lab-1"]')?.style.transform,
    physicalSlots: [...node.querySelectorAll("[data-media-page-id]")].map((slot) => slot.getAttribute("data-media-page-id")),
  }));
  const samples = [await sample()];
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const offset of [-28, -74, -box.width * 0.4, -box.width * 0.2, 18]) {
    await page.mouse.move(x + offset, y);
    samples.push(await sample());
    assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-stage-covered"), "true");
  }
  await page.mouse.up();
  await page.locator('[data-story-media-pages][data-media-presentation="settled"]').waitFor({ timeout: 10_000 });
  assert.ok(samples.some((entry) => entry.phase === "dragging"));
  assert.ok(new Set(samples.map((entry) => entry.transform)).size >= 3, "pointermove must change the real page transform");
  assert.ok(samples.every((entry) => entry.physicalSlots.includes("lab-1")), "the source stays in a physical slot throughout reversal");
  assert.equal(await page.locator("[data-lab-current]").textContent(), "lab-1");
  return { pointerSamples: samples };
});

await run("delayed-neighbor-covered", { scenario: "delayed", viewport: viewports[3] }, async (page) => {
  const stage = page.locator("[data-story-media-pages]");
  const box = await stage.boundingBox();
  assert.ok(box);
  const x = box.x + box.width * 0.55;
  const y = box.y + box.height * 0.5;
  const samples = [];
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const offset of [-35, -80, -box.width * 0.4]) {
    await page.mouse.move(x + offset, y);
    samples.push(await page.locator("[data-media-motion-lab]").evaluate((lab) => {
      // Without a ready neighbor the swipe still pulls the source page off its rest pose.
      const source = lab.querySelector('[data-story-media-pages] [data-media-page-id="lab-1"]');
      const transform = source ? getComputedStyle(source).transform : "none";
      return {
        covered: lab.dataset.stageCovered,
        presented: lab.dataset.presentedMedia,
        targetRead: lab.querySelector('[data-media-page-id="lab-2"]')?.getAttribute("data-media-read-state"),
        dragX: transform && transform !== "none" ? new DOMMatrixReadOnly(transform).m41 : 0,
      };
    }));
  }
  await page.mouse.up();
  assert.ok(samples.every((entry) => entry.covered === "true" && entry.presented === "lab-1"));
  assert.ok(samples.some((entry) => Math.abs(entry.dragX) > 1), "pointermove must pull the source page");
  await page.getByRole("button", { name: "Next" }).click();
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-stage-covered"), "true");
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-presented-media"), "lab-1");
  await page.getByRole("button", { name: "Release target" }).click();
  await page.waitForFunction(() => document.querySelector("[data-lab-current]")?.textContent === "lab-2", null, { timeout: 15_000 });
  await page.locator('[data-media-motion-lab][data-presented-media="lab-2"]').waitFor({ timeout: 15_000 });
  return { pointerSamples: samples };
});

await run("held-image-bytes-and-decode", {
  mode: "explore", density: "few", scenario: "direct", holdTargetBytes: "image", viewport: viewports[3],
}, async (page, opened) => {
  await page.getByRole("button", { name: "Next" }).click();
  const heldUrl = await requireHeldTargetRequest(opened);
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-presented-media"), "lab-1");
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-stage-covered"), "true");
  opened.releaseTargetBytes();
  await page.locator('[data-media-motion-lab][data-presented-media="lab-2"]').waitFor({ timeout: 15_000 });
  return { heldAsset: "lab-2", retainedAsset: "lab-1", heldUrl, release: "actual public image bytes" };
});

await run("held-video-first-frame", {
  mode: "playback", density: "few", scenario: "mixed", holdTargetBytes: "video",
}, async (page, opened) => {
  await page.getByRole("button", { name: "Next" }).click();
  const heldUrl = await requireHeldTargetRequest(opened);
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-presented-media"), "lab-1");
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-stage-covered"), "true");
  opened.releaseTargetBytes();
  await page.locator('[data-media-motion-lab][data-presented-media="lab-2"]').waitFor({ timeout: 20_000 });
  return { heldAsset: "lab-2", retainedAsset: "lab-1", heldUrl, release: "actual public video bytes" };
});

await run("stale-completion-cannot-reclaim", { scenario: "stale" }, async (page) => {
  await page.getByRole("button", { name: "Request B" }).click();
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-presented-media"), "lab-1");
  await page.getByRole("button", { name: "Return to A" }).click();
  await page.getByRole("button", { name: "Release target" }).click();
  assert.equal(await page.locator("[data-lab-current]").textContent(), "lab-1");
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-presented-media"), "lab-1");
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-stage-covered"), "true");
  return { staleTarget: "lab-2", winningIntent: "lab-1" };
});

await run("cached-revisit-a-b-a", { mode: "explore", density: "few", viewport: viewports[3] }, async (page) => {
  const waitForCorrectFrame = async (assetId, after = 0) => {
    const condition = ({ assetId: expected, after: threshold }) =>
      window.__mediaMotionLab?.marks.some((mark) => mark.phase === "first-correct-frame"
        && mark.assetId === expected && mark.at > threshold);
    await page.waitForFunction(condition, { assetId, after }, { timeout: 10_000 });
    return page.evaluate(({ assetId: expected, after: threshold }) =>
      window.__mediaMotionLab.marks.filter((mark) => mark.phase === "first-correct-frame"
        && mark.assetId === expected && mark.at > threshold).at(-1).at,
    { assetId, after });
  };
  const firstA = await waitForCorrectFrame("lab-1");
  await page.getByRole("button", { name: "Next" }).click();
  await page.locator('[data-media-motion-lab][data-presented-media="lab-2"]').waitFor({ timeout: 15_000 });
  const b = await waitForCorrectFrame("lab-2", firstA);
  await page.getByRole("button", { name: "Previous" }).click();
  await page.locator('[data-media-motion-lab][data-presented-media="lab-1"]').waitFor({ timeout: 15_000 });
  const secondA = await waitForCorrectFrame("lab-1", b);
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-stage-covered"), "true");
  return { sequence: ["lab-1", "lab-2", "lab-1"], correctFrameMarks: [firstA, b, secondA] };
});

for (const mode of ["explore", "playback"]) {
  await run(`${mode}-image-video-image`, { mode, density: "few", scenario: "mixed" }, async (page) => {
    await page.getByRole("button", { name: "Next" }).click();
    await page.waitForFunction(() => document.querySelector("[data-lab-current]")?.textContent === "lab-2", null, { timeout: 15_000 });
    await page.locator('[data-media-motion-lab][data-presented-media="lab-2"]').waitFor({ timeout: 20_000 });
    const videos = page.locator("[data-lab-stage] video");
    assert.ok(await videos.count() <= 1, "one physical video transport");
    await videos.first().evaluate((video) => video.play());
    await page.locator('[data-media-motion-lab][data-live-video-count="1"]').waitFor({ timeout: 8_000 });
    await page.getByRole("button", { name: "Next" }).click();
    await page.locator('[data-media-motion-lab][data-presented-media="lab-3"]').waitFor({ timeout: 20_000 });
    assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-stage-covered"), "true");
    assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-live-video-count"), "0");
    return { topology: "image-video-image", peakLiveVideos: 1 };
  });
}

await run("shared-entry-return", { mode: "explore", density: "single", scenario: "shared" }, async (page) => {
  const source = page.locator("[data-lab-shared-source]");
  const target = page.locator('[data-shared-media-id="lab-1"]');
  await target.waitFor();
  await source.evaluate((image) => image.decode());
  const sourceRect = await source.boundingBox();
  const targetRect = await target.boundingBox();
  assert.ok(sourceRect && targetRect && sourceRect.width < targetRect.width);
  await observeNextSharedClone(page);
  await page.getByRole("button", { name: "Enter immersive" }).click();
  const cloneRect = await capturedSharedClone(page);
  await page.locator("[data-lab-stage].is-immersive").waitFor();
  const immersiveRect = await target.boundingBox();
  assert.ok(immersiveRect && immersiveRect.width > targetRect.width);
  await observeNextSharedClone(page);
  await page.getByRole("button", { name: "Return from immersive" }).click();
  const returnCloneRect = await capturedSharedClone(page);
  await page.locator("[data-lab-stage]:not(.is-immersive)").waitFor();
  return { sourceRect, targetRect, cloneRect, immersiveRect, returnCloneRect };
});

await run("reduced-motion-same-owner", { mode: "explore", density: "few", scenario: "direct", reducedMotion: true }, async (page) => {
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-reduced-motion"), "true");
  await page.getByRole("button", { name: "Next" }).click();
  await page.locator('[data-media-motion-lab][data-presented-media="lab-2"]').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-stage-covered"), "true");
  return { finalAsset: "lab-2" };
});

await run("truthful-target-failure", { scenario: "failure" }, async (page) => {
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Fail target" }).click();
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-presented-media"), "lab-1");
  assert.equal(await page.locator("[data-media-motion-lab]").getAttribute("data-stage-covered"), "true");
  await page.getByRole("alert").waitFor();
  return { failure: "Synthetic read failure", retainedAsset: "lab-1" };
});

await fs.writeFile(path.join(artifactDir, "results.json"), JSON.stringify({ checks }, null, 2), "utf8");
await browser.close();
const failed = checks.filter((check) => !check.passed);
console.log(`Media Motion Lab: ${checks.length - failed.length}/${checks.length} checks passed; artifacts/media-motion-lab/results.json`);
if (failed.length) {
  for (const check of failed) console.error(`${check.name}: ${check.error}`);
  process.exitCode = 1;
}
