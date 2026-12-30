import fs from "node:fs";
import { chromium } from "playwright-core";
import { launchWithRuntimeCheck } from "./ci-browser-runtime.mjs";

function browserCandidates() {
  const candidates = [process.env.QA_BROWSER_PATH];
  if (process.platform === "win32") {
    candidates.push(
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    );
  } else if (process.platform === "linux") {
    candidates.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser");
  }
  candidates.push(chromium.executablePath());
  return [...new Set(candidates.filter(Boolean))];
}

/**
 * #349: the sign-in gate reads which providers this deployment configured from
 * `GET /api/account-identities/providers` before deciding whether to offer a
 * provider button. Browser QA serves the client from the Vite dev server with
 * no API behind it, so any unstubbed `/api/*` read resolves to a proxy 500 that
 * every "no console errors" assertion in the suite then catches.
 *
 * The answer belongs here rather than in each suite because it is a property of
 * the harness -- there is no API -- not of any one suite. `[]` is the truthful
 * answer for a harness with no deployment configuration: no provider button
 * renders, which is exactly what an unconfigured deployment shows. A suite that
 * wants the button routes the same path itself; its later, page-level route
 * takes precedence over this context-level one.
 */
async function installHarnessRoutes(context) {
  await context.route("**/api/account-identities/providers", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ signInProviders: [] }),
  }));
  await context.route("**/api/cover-reveal/recipes", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ recipes: [{ id: "ink-wash-memory", title: "水墨记忆" }] }),
  }));
  await context.route("**/api/cover-reveal/journeys/*/status", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ state: "unavailable", recipeId: null, sourceMediaAssetId: null }),
  }));
  // No intent provider in the harness: the truthful answer an unconfigured
  // deployment gives, so the desktop command bar does not render. Suites that
  // exercise it route this path on the page, which takes precedence.
  await context.route("**/api/intents/capabilities", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      share: { configured: false, mediaFilter: false },
      routeOrder: { configured: false },
      router: { configured: false, intents: [] },
    }),
  }));
  // The mock API has per-asset fixtures, including delays and one-off
  // overrides. Resolve batches through those fixtures so both transports
  // receive the same reads. Suites can stub the POST directly on their page.
  await context.route("**/api/uploads/assets/read-urls", async (route) => {
    const request = route.request();
    const { assetIds } = request.postDataJSON();
    try {
      const results = await request.frame().evaluate(async (ids) => Promise.all(ids.map(async (id) => {
        const response = await fetch(`/api/uploads/assets/${encodeURIComponent(id)}/read-url`, {
          credentials: "include",
        });
        return { id, status: response.status, body: await response.json() };
      })), assetIds);
      const error = results.find(({ status }) => status !== 200 && status !== 404);
      if (error) {
        await route.fulfill({ status: error.status, json: error.body });
        return;
      }
      const reads = Object.fromEntries(results
        .filter(({ status }) => status === 200)
        .map(({ id, body }) => [id, body]));
      await route.fulfill({ json: { reads } });
    } catch (error) {
      // Some scenarios deliberately close the page with prefetch in flight.
      if (error.name === "TargetClosedError" || request.frame().page().isClosed()) return;
      // Story handoff also navigates the same page to a different Journey.
      // Its old document can disappear while the mock per-asset reads await
      // their fixtures. Cancel that batch instead of replaying it in a new
      // document or fabricating successful reads.
      if (error.message?.startsWith("frame.evaluate: Execution context was destroyed")) {
        await route.abort("aborted");
        return;
      }
      throw error;
    }
  });
  return context;
}

/** Follow the real viewing disclosure; never force hidden controls actionable. */
export async function revealStoryViewingOptions(page) {
  const story = page.locator(".journey-story");
  if (!await story.getAttribute("data-classic-view")) return;
  if (await story.getAttribute("data-classic-panel") !== "more") {
    await story.getByRole("button", { name: "更多查看选项", exact: true }).click();
  }
  if (await story.getAttribute("data-classic-panel") !== "more") {
    throw new Error("Story viewing options did not open through More");
  }
}

/** Open the compact chapter disclosure before operating its Route Point chips. */
export async function revealStoryChapters(page) {
  const story = page.locator(".journey-story");
  if (!await story.getAttribute("data-classic-view")) return;
  const panel = await story.getAttribute("data-classic-panel");
  if (panel === "chapters" || panel === "more") return;
  await story.getByRole("button", { name: "选择停靠点", exact: true }).click();
  if (await story.getAttribute("data-classic-panel") !== "chapters") {
    throw new Error("Story chapters did not open through the chapter control");
  }
}

export async function storyViewerReturnLabel(page) {
  return await page.locator(".journey-story").getAttribute("data-classic-view")
    ? "更多查看选项" : "管理旅程";
}

export async function launchQaBrowser(options = {}) {
  const executablePath = browserCandidates().find((candidate) => fs.existsSync(candidate));
  if (!executablePath) {
    throw new Error(
      "No Chromium browser found. Set QA_BROWSER_PATH or run `pnpm exec playwright-core install chromium`.",
    );
  }
  const browser = await launchWithRuntimeCheck(
    () => chromium.launch({ executablePath, headless: true, ...options }),
  );
  // Suites create pages both ways, and `browser.newPage()` makes its own
  // context, so both entry points have to install the harness routes.
  const openContext = browser.newContext.bind(browser);
  const openPage = browser.newPage.bind(browser);
  browser.newContext = async (...args) => await installHarnessRoutes(await openContext(...args));
  browser.newPage = async (...args) => {
    const page = await openPage(...args);
    await installHarnessRoutes(page.context());
    return page;
  };
  return browser;
}
