import { revealStoryViewingOptions } from "./qa-browser.mjs";
// #200 phase E owner-share QA: drive the real owner share surface in a browser
// at desktop, portrait-phone and phone-landscape.
//
// The `core` lane proves the share rules as pure functions — preset
// resolution, the fragment link form, the tokenless row model, active-row
// derivation. What only a browser can answer is the rest of acceptance: that
// both entry paths are reachable at every viewport, that the exact expiry the
// SERVER returned is the one rendered, that the copied text is the
// `/share#<token>` fragment form, that revoking removes a row from the active
// list, that the surface takes the control family's shapes (a rounded,
// elevated dialog with pill and chip controls) and carries no gradient, blur,
// emoji or stray rounding or shadow while every control clears 44px, and that
// the body-level account dock yields to the dialog.
//
// The owner API is stubbed at the network boundary because this lane has no
// database: `POST /api/shares` answers with a token and an expiry the client
// did not choose, which is exactly what makes "the owner sees the SERVER's
// expiry" falsifiable here. The server half of the same contract is covered by
// `server/routes/shares.test.ts` from phase A.
import { mkdir } from "node:fs/promises";
import { launchQaBrowser } from "./qa-browser.mjs";
import { ONE_PIXEL_SVG as QA_THUMBNAIL, VIEWPORTS, qaOrigin, runLane, stubApi } from "./qa-harness/index.mjs";

const origin = qaOrigin();

const TOKEN = "qaOwnerShareToken00000000000000000000000000";

/**
 * The expiry the stubbed server answers with.
 *
 * Derived from the clock the lane runs on rather than written as a literal: a
 * fixed date would silently become a past instant once the calendar passed it,
 * `activeShareRows` would filter the freshly created grant straight back out,
 * and the active-list and revoke assertions would start failing for a reason
 * that has nothing to do with the product.
 *
 * 123 days is deliberately not what any preset produces (1, 7 or 30), and the
 * odd minute is deliberately not a round offset from now, so a UI that echoed
 * its own requested expiry instead of the response could not render this value.
 */
const SERVER_EXPIRES_AT = (() => {
  const value = new Date(Date.now() + 123 * 24 * 60 * 60 * 1000);
  value.setSeconds(0, 0);
  value.setMinutes(6);
  return value.toISOString();
})();

const SURFACE_VIEWPORTS = [320, 360, 390, 430].map((width) => ({
  name: `surface-${width}`,
  width,
  height: 844,
}));
const surfaceArtifactDir = "artifacts/owner-share-surfaces";

const journeys = [
  makeJourney(0, "2026-08-20", "海风经过深圳湾", "#77c8c2", "深圳湾"),
  makeJourney(1, "2026-06-12", "夏夜抵达上海", "#e8a87c", "上海外滩"),
  makeJourney(2, "2025-12-28", "东京冬日散步", "#9fd356", "东京上野"),
];

function makeJourney(index, startedOn, title, lightColor, label) {
  const id = `qa-journey-${index}`;
  return {
    id,
    atlasId: "qa-atlas",
    title,
    startedOn,
    endedOn: null,
    note: "这是一段用于分享回归的旅程。",
    lightColor,
    lightEffect: null,
    coverMediaAssetId: null,
    revision: 1,
    createdByUserId: "qa-user",
    createdAt: `${startedOn}T00:00:00.000Z`,
    updatedAt: `${startedOn}T00:00:00.000Z`,
    routePoints: [{
      id: `qa-point-${index}`,
      journeyId: id,
      sortOrder: 0,
      latitude: 22.5 + index,
      longitude: 114 + index,
      label,
      isStop: true,
      occurredAt: null,
      note: null,
      createdAt: `${startedOn}T00:00:00.000Z`,
    }],
    media: [],
  };
}

const failures = [];
const results = [];

function check(name, ok, detail) {
  results.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
  if (!ok) failures.push(`${name}: ${JSON.stringify(detail ?? null)}`);
}

/**
 * The owner API, as a mutable little server. `state.shares` is the list the
 * panel reads back, so create and revoke are observable through it exactly the
 * way they are against the real routes.
 */
async function installOwnerApi(page, state) {
  const requests = state.requests;
  await stubApi(page, { journeys });
  // The command bar. Off unless a pass sets `state.intentProposal`, so the
  // default passes also prove the bar is absent when unconfigured.
  await page.route("**/api/intents/capabilities", async (route) => {
    requests.push({ kind: "intent-capabilities" });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        share: {
          configured: Boolean(state.intentProposal),
          mediaFilter: Boolean(state.intentProposal && state.mediaFilterResult),
        },
        routeOrder: { configured: Boolean(state.intentProposal) },
        router: {
          configured: Boolean(state.intentProposal),
          intents: state.intentProposal
            ? ["share", ...(state.mediaFilterResult ? ["share-photos-filter"] : []), "navigate", "globe-focus"]
            : [],
        },
      }),
    });
  });
  await page.route("**/api/intents/feedback", async route => {
    const body = route.request().postDataJSON();
    requests.push({ kind: "feedback", body });
    const status = state.feedbackFailNext ? 503 : 200;
    state.feedbackFailNext = false;
    await route.fulfill({ status, json: status === 200 ? { sessionId: body.sessionId } : { error: "COMMAND_FEEDBACK_UNAVAILABLE" } });
  });
  // `POST /api/intents/route`: the stubbed router answers the share the pass
  // set up, as `share-photos-filter` when it asks to leave people out.
  await page.route("**/api/intents/route", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}");
    requests.push({ kind: "route", body });
    if (state.intentFailNext) {
      state.intentFailNext = false;
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ error: "INTENT_FAILED", stage: "intent-router", message: "The intent router answered 500" }),
      });
      return;
    }
    await route.fulfill({
      status: state.intentProposal ? 200 : 503,
      contentType: "application/json",
      body: JSON.stringify(state.intentProposal
        ? {
          intent: state.intentProposal.mediaFilter === "no-people" ? "share-photos-filter" : "share",
          proposal: state.intentProposal,
          unmatched: null,
          model: "qa-intent",
        }
        : { error: "INTENT_UNAVAILABLE", message: "The command bar is not configured" }),
    });
  });
  // "只分享风景图". Each call answers the next of `state.mediaFilterBatches`
  // (provisional batches with `remaining > 0`), then `state.mediaFilterResult`;
  // each waits on the next of `state.mediaFilterGates` so a pass can observe
  // the pending and progress states.
  await page.route("**/api/intents/share/media", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}");
    requests.push({ kind: "media-filter", body });
    const gate = state.mediaFilterGates?.shift();
    if (gate) await gate;
    const result = state.mediaFilterBatches?.shift() ?? state.mediaFilterResult;
    await route.fulfill({
      status: result ? 200 : 503,
      contentType: "application/json",
      body: JSON.stringify(result
        ?? { error: "MEDIA_FILTER_UNAVAILABLE", message: "Filtering shared media by content is not configured" }),
    });
  });
  // The owner's own preview reads behind the confirmation thumbnails.
  await page.route("**/api/uploads/assets/*/read-url", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2);
    requests.push({ kind: "media-read", id });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        url: QA_THUMBNAIL,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    });
  });
  await page.route("**/api/intents/share", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}");
    requests.push({ kind: "intent", body });
    if (state.intentFailNext) {
      state.intentFailNext = false;
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ error: "INTENT_FAILED", message: "The intent provider failed" }),
      });
      return;
    }
    await route.fulfill({
      status: state.intentProposal ? 200 : 503,
      contentType: "application/json",
      body: JSON.stringify(state.intentProposal
        ? { proposal: state.intentProposal, model: "qa-intent" }
        : { error: "INTENT_UNAVAILABLE", message: "Share intent reading is not configured" }),
    });
  });
  await page.route("**/api/shares", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = JSON.parse(request.postData() ?? "{}");
      requests.push({ kind: "create", body });
      if (state.createGate) await state.createGate;
      const id = `share-${state.shares.length + 1}`;
      state.shares.unshift({
        id,
        createdAt: new Date().toISOString(),
        expiresAt: SERVER_EXPIRES_AT,
        revokedAt: null,
        lastAccessedAt: null,
        status: "active",
        journeyCount: body.journeyIds.length,
        journeys: body.journeyIds.map((journeyId) => ({
          id: journeyId,
          title: journeys.find((journey) => journey.id === journeyId)?.title ?? "",
        })),
      });
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          share: {
            id,
            createdAt: new Date().toISOString(),
            expiresAt: SERVER_EXPIRES_AT,
            journeyCount: body.journeyIds.length,
          },
          token: TOKEN,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ shares: state.shares }),
    });
  });
  await page.route("**/api/shares/*/revoke", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2);
    requests.push({ kind: "revoke", id });
    const share = state.shares.find((entry) => entry.id === id);
    if (share) {
      share.status = "revoked";
      share.revokedAt = new Date().toISOString();
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ share: share ?? null }),
    });
  });
}

/** Whether a stubbed request of `kind` arrived within the timeout. */
async function waitForStubRequest(page, state, kind, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (state.requests.some((entry) => entry.kind === kind)) return true;
    await page.waitForTimeout(50);
  }
  return false;
}

/** Click an icon-only control, which carries its name as `aria-label`. */
async function clickLabel(page, label) {
  const clicked = await page.evaluate((wanted) => {
    const button = [...document.querySelectorAll("button")]
      .find((element) => (element.getAttribute("aria-label") ?? "").trim() === wanted);
    if (!button) return false;
    button.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`no control labelled ${label}`);
  await page.waitForTimeout(180);
}

/**
 * Click a control by whichever way this viewport names it.
 *
 * A control may carry its name as visible text or only as an `aria-label`, so
 * either match counts. The multi-Journey share entry is a labelled button in
 * the desktop header and a row of the 更多 sheet on a compact header.
 */
async function clickNamed(page, name) {
  const clicked = await page.evaluate((wanted) => {
    const button = [...document.querySelectorAll("button")].find((element) => {
      const label = (element.getAttribute("aria-label") ?? "").trim();
      const text = (element.textContent ?? "").trim();
      return label === wanted || text.includes(wanted);
    });
    if (!button) return false;
    button.click();
    return true;
  }, name);
  if (!clicked) throw new Error(`no control named ${name}`);
  await page.waitForTimeout(180);
}

const ATLAS_MORE_TRIGGER = '.mobile-v2__header [data-atlas-more-trigger="true"]';

/**
 * A compact header keeps the multi-Journey share entry as a row of its 更多
 * sheet, so on a phone that sheet is opened first.
 */
async function openAtlasMore(page) {
  await page.locator(ATLAS_MORE_TRIGGER).click();
  await page.locator(".mobile-v2__more-sheet").waitFor({ state: "visible", timeout: 10_000 });
}

async function clickText(page, text) {
  const clicked = await page.evaluate((label) => {
    const button = [...document.querySelectorAll("button")]
      .find((element) => (element.textContent ?? "").trim().includes(label));
    if (!button) return false;
    button.click();
    return true;
  }, text);
  if (!clicked) throw new Error(`no button matching ${text}`);
  await page.waitForTimeout(180);
}

async function openCollapsedMobileStory(page) {
  const chip = page.locator(".mobile-v2__journey-chip, [data-mobile-sheet-trigger]").first();
  await chip.click();
  const open = page.getByRole("button", { name: /打开故事/ }).first();
  await open.click();
  const story = page.locator(".journey-story");
  await story.waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForFunction(() => (
    document.querySelector(".journey-story")?.getAttribute("data-mobile-presentation") === "in-context"
  ));
}

async function shareFromCollapsedMobileStory(page, repeatIntent = false) {
  // The Atlas multi-share entry is a 更多 row on a compact header. While Story
  // owns the surface the 更多 trigger itself is disabled: the collapsed Story is
  // portaled above the whole Atlas, so the sheet could only open under it.
  const atlasTrigger = page.locator(ATLAS_MORE_TRIGGER);
  const disabled = await atlasTrigger.isDisabled();
  await revealStoryViewingOptions(page);
  await page.getByRole("button", { name: "管理旅程", exact: true }).first().click();
  await page.waitForFunction(() => (
    document.querySelector(".journey-story")?.getAttribute("data-mobile-mode") === "manage"
  ));
  const storyShare = page.locator('.journey-story [data-share-journey-trigger="true"]');
  await storyShare.waitFor({ state: "visible", timeout: 10_000 });
  if (repeatIntent) {
    await storyShare.evaluate((button) => {
      button.click();
      button.click();
    });
  } else {
    await storyShare.click();
  }
  return disabled;
}

async function surfaceState(page) {
  return page.evaluate(() => {
    const story = document.querySelector(".journey-story");
    const share = document.querySelector(".journey-share__dialog");
    const modals = [...document.querySelectorAll('[aria-modal="true"]')]
      .filter((node) => node instanceof HTMLElement && getComputedStyle(node).display !== "none");
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return {
      story: Boolean(story),
      share: Boolean(share),
      modalCount: modals.length,
      activeAtlasShareTrigger: active?.dataset.atlasShareTrigger === "true",
      activeAtlasMoreTrigger: active?.dataset.atlasMoreTrigger === "true",
      atlasInert: Boolean(document.querySelector(".living-atlas [inert], .living-atlas[inert]")),
    };
  });
}

async function waitForMobileSurfaceHistorySettled(page) {
  await page.waitForFunction(() => {
    const state = window.history.state;
    const stack = state && typeof state === "object"
      ? state.__startripsMobileSurfaceStack
      : null;
    return !Array.isArray(stack) || stack.length === 0;
  });
}

async function historyBackAndWaitForPopState(page) {
  await page.evaluate(() => new Promise((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
    window.history.back();
  }));
}

async function closeShareAndWaitForHistoryReconcile(page, mobileHistory) {
  if (!mobileHistory) {
    await clickLabel(page, "关闭分享");
    await page.locator(".journey-share__dialog").waitFor({ state: "detached", timeout: 10_000 });
    return;
  }

  const closed = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")]
      .find((element) => (element.getAttribute("aria-label") ?? "").trim() === "关闭分享");
    if (!(button instanceof HTMLButtonElement)) return false;
    window.__qaOwnerShareClosePopStateSeen = false;
    window.addEventListener("popstate", () => {
      window.__qaOwnerShareClosePopStateSeen = true;
    }, { once: true });
    button.click();
    return true;
  });
  if (!closed) throw new Error("owner-share QA could not find the exact close control");
  await page.locator(".journey-share__dialog").waitFor({ state: "detached", timeout: 10_000 });
  await page.waitForFunction(() => window.__qaOwnerShareClosePopStateSeen === true, undefined, { timeout: 10_000 });
  await waitForMobileSurfaceHistorySettled(page);
}

async function captureSurface(page, viewportName, label) {
  await mkdir(surfaceArtifactDir, { recursive: true });
  const path = `${surfaceArtifactDir}/${viewportName}-${label}.png`;
  await page.screenshot({ path, fullPage: false });
  return path;
}

/**
 * The ornament audit, run against the computed style of every element in the
 * dialog rather than against the stylesheet source, so a value inherited from
 * elsewhere is caught too.
 *
 * On 2026-10-05 the owner retired #200 phase E's rule that every box here is
 * square and moved the dialog into the control family. Rounding is therefore
 * allowed on exactly the family's shapes and a drop shadow on the floating
 * dialog alone. Gradients, blur and emoji stay banned everywhere, and the
 * scrim, the Journey rows, the active-link rows and the link read-out stay
 * square.
 */
async function ornamentScan(page) {
  return page.evaluate(() => {
    const root = document.querySelector(".journey-share");
    if (!root) return null;
    const offenders = { gradient: [], shadow: [], rounding: [], blur: [], emoji: [] };
    const smallTargets = [];
    // Exact shapes, not "anything rounded": the floating dialog, its pills and
    // close circle, the expiry chips and the custom expiry field, the two
    // drawn selection marks (the round radio dot and the square check box),
    // and the lamb's orbit in the shared brand mark.
    const roundingAllowed = (element) => element.matches([
      ".journey-share__dialog",
      ".journey-share__heading > button",
      ".journey-share__create",
      ".journey-share__created-actions > button",
      ".journey-share__links li > button.is-destructive",
      ".journey-share__expiry > label",
      ".journey-share__custom-expiry",
      ".journey-share__media-filter-actions > button",
      '.journey-share__expiry input[type="radio"] + span[aria-hidden]',
      '.journey-share__selection input[type="checkbox"] + span[aria-hidden]',
      '.startrips-brand-mark > .startrips-brand-mark__orbit[aria-hidden="true"]',
    ].join(", "));
    // Elevation belongs to the floating layer, never to anything inside it.
    const shadowAllowed = (element) => element.matches(".journey-share__dialog");
    const emojiPattern = /\p{Extended_Pictographic}/u;
    for (const element of root.querySelectorAll("*")) {
      const style = getComputedStyle(element);
      // SVG elements expose an SVGAnimatedString here rather than a string.
      const name = typeof element.className === "string" && element.className
        ? element.className
        : element.tagName;
      if (/gradient/i.test(style.backgroundImage)) offenders.gradient.push(String(name));
      if (style.boxShadow && style.boxShadow !== "none" && !shadowAllowed(element)) {
        offenders.shadow.push(String(name));
      }
      if (style.filter?.includes("blur") || style.backdropFilter?.includes("blur")) {
        offenders.blur.push(String(name));
      }
      const radius = Number.parseFloat(style.borderTopLeftRadius) || 0;
      if (radius > 0 && !roundingAllowed(element)) offenders.rounding.push(`${name}:${style.borderTopLeftRadius}`);
      for (const node of element.childNodes) {
        if (node.nodeType === 3 && emojiPattern.test(node.textContent ?? "")) {
          offenders.emoji.push(String(name));
        }
      }
      if (element.tagName === "BUTTON" || element.tagName === "LABEL" || element.tagName === "INPUT") {
        const rect = element.getBoundingClientRect();
        const hidden = style.display === "none" || style.visibility === "hidden" || Number(style.opacity) < 0.05;
        // The native checkbox/radio inputs are visually hidden on purpose; the
        // 44px target is the label that wraps them.
        const visuallyHidden = element.tagName === "INPUT" && rect.height <= 2;
        if (!hidden && !visuallyHidden && rect.height > 0 && rect.height < 44) {
          smallTargets.push({ name: String(name), height: Math.round(rect.height * 10) / 10 });
        }
      }
    }
    return { offenders, smallTargets };
  });
}

/**
 * What the owner decision of 2026-10-05 requires rather than merely allows,
 * read in the compose step: the dialog is a floating layer rounded by the
 * shape tokens and lifted by an elevation, and its controls take family shapes.
 */
async function familyShapes(page) {
  return page.evaluate(() => {
    const tokens = getComputedStyle(document.documentElement);
    const dialog = document.querySelector(".journey-share__dialog");
    const style = dialog ? getComputedStyle(dialog) : null;
    // A pill or circle rounds at least half of its own height.
    const rounded = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const radius = Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
      return radius >= element.getBoundingClientRect().height / 2;
    };
    const radio = document.querySelector('.journey-share__expiry input[type="radio"] + span[aria-hidden]');
    return {
      surfaceRadius: tokens.getPropertyValue("--radius-surface").trim(),
      sheetRadius: tokens.getPropertyValue("--radius-sheet").trim(),
      dialog: style ? {
        corners: ["TopLeft", "TopRight", "BottomRight", "BottomLeft"].map((corner) => style[`border${corner}Radius`]),
        shadow: style.boxShadow,
        backdropFilter: style.backdropFilter,
      } : null,
      closeIsCircle: rounded(".journey-share__heading > button"),
      createIsPill: rounded(".journey-share__create"),
      expiryIsChip: rounded(".journey-share__expiry > label"),
      // Single choice is a round dot; multi-select is a square check.
      radioIsRound: radio ? getComputedStyle(radio).borderTopLeftRadius === "50%" : null,
      checkIsSquare: rounded('.journey-share__selection input[type="checkbox"] + span[aria-hidden]') === false,
    };
  });
}

/**
 * The account dock is body-level chrome outside `.living-atlas`, whose
 * isolation keeps the dialog's overlay z-index local. Only the real gateway
 * renders the dock (the `living-atlas` preview bypasses it), so this pass signs
 * in through `atlas-gateway` at a desktop size with the stubs of
 * qa-post-login-controls.mjs.
 */
async function verifyAccountDockYieldsToShare(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    let authenticated = false;
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const session = {
      session: { id: "qa-session", userId: "qa-user", token: "qa-token", expiresAt, createdAt: now, updatedAt: now, activeOrganizationId: "qa-org" },
      user: { id: "qa-user", name: "QA Traveler", email: "qa@example.com", emailVerified: true, createdAt: now, updatedAt: now },
    };
    const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    await page.route("**/api/auth/**", (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/sign-in/email")) authenticated = true;
      if (pathname.endsWith("/get-session")) return route.fulfill(json(authenticated ? session : null));
      if (pathname.endsWith("/organization/list")) return route.fulfill(json([{ id: "qa-org", name: "QA Atlas", slug: "qa-atlas" }]));
      return route.fulfill(json({}));
    });
    await page.route("**/api/account-preferences/earth-experience", (route) => route.fulfill(json({ earthExperience: "default", revision: 0, updatedAt: null })));
    let presentation = "classic";
    let presentationSaves = 0;
    await page.route("**/api/account-preferences/media-presentation", (route) => {
      if (route.request().method() === "PUT") {
        presentation = route.request().postDataJSON().style;
        presentationSaves += 1;
      }
      return route.fulfill(json({ style: presentation }));
    });
    await page.route("**/api/atlases/current", (route) => route.fulfill(json({ atlas: { id: "qa-atlas", title: "QA Atlas", dedication: "同行记忆" }, role: "owner" })));
    await page.route("**/api/home-bases/dismissal", (route) => route.fulfill(json({ dismissals: [] })));
    await page.route("**/api/home-bases", (route) => route.fulfill(json({ periods: [] })));
    await installOwnerApi(page, { shares: [], requests: [], createGate: null });
    await page.goto(`${origin}/?qaState=atlas-gateway&qaLite=1`, { waitUntil: "domcontentloaded" });
    await page.locator('input[type="email"]').fill("qa@example.com");
    await page.locator('input[type="password"]').fill("password1234");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.locator(".account-dock__tab").waitFor({ state: "visible", timeout: 20_000 });
    await page.waitForFunction(() => document.body.textContent?.includes("海风经过深圳湾"), undefined, { timeout: 20_000 });
    // Until the login handoff releases, a full-screen auth layer sits above the
    // whole Atlas, dock included, and owns every hit test.
    await page.locator(".auth-continuity.is-released").waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => {
      const entry = document.querySelector('[data-media-presentation-entry="dock"]');
      return entry instanceof HTMLButtonElement && !entry.disabled;
    }, undefined, { timeout: 10_000 });
    await page.locator(".account-dock__tab").click();
    await page.locator('[data-media-presentation-entry="dock"]').click();
    const activeStyle = page.locator('[data-media-presentation-option="classic"]');
    check("desktop-gateway/media-presentation-chooser", presentationSaves === 0 && await activeStyle.getAttribute("aria-pressed") === "true");
    await page.locator('[data-media-presentation-option="note-overlay"]').click();
    await page.waitForFunction(() => document.querySelector('[data-media-presentation-entry="dock"]')?.dataset.mediaPresentationValue === "note-overlay", undefined, { timeout: 10_000 });
    check("desktop-gateway/media-presentation-saved-to-account", presentation === "note-overlay" && presentationSaves === 1, { presentation, presentationSaves });

    // One ownership state at a time: isolated is inert and invisible; released
    // is neither and not in cinematic isolation, so the inert flag the dialog
    // claims is one it owns and must give back.
    const settled = (isolated) => page.waitForFunction((expected) => {
      const dock = document.querySelector(".account-dock");
      if (!dock) return false;
      const hidden = getComputedStyle(dock).visibility === "hidden";
      return expected
        ? dock.inert && hidden
        : !dock.inert && !hidden && !dock.classList.contains("is-cinematic-hidden");
    }, isolated, { timeout: 10_000 }).then(() => true, () => false);
    // Paint, the hit target at the tab's centre and, when asked, whether the
    // tab can take focus.
    const readDock = (tryFocus) => page.evaluate((focus) => {
      const dock = document.querySelector(".account-dock");
      const tab = dock?.querySelector(".account-dock__tab");
      if (!dock || !(tab instanceof HTMLElement)) return null;
      const rect = tab.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const reading = {
        visibility: [getComputedStyle(dock).visibility, getComputedStyle(tab).visibility],
        inert: dock.inert,
        hit: hit ? `${hit.tagName.toLowerCase()}.${typeof hit.className === "string" ? hit.className : ""}` : null,
        hitIsTab: Boolean(hit && tab.contains(hit)),
        hitIsShare: Boolean(hit?.closest(".journey-share")),
      };
      if (focus) tab.focus({ preventScroll: true });
      return { ...reading, takesFocus: focus ? document.activeElement === tab : null };
    }, tryFocus);

    const releasedBefore = await settled(false);
    const before = await readDock(false);
    await clickNamed(page, "分享多段旅程");
    await page.locator(".journey-share__dialog").waitFor({ timeout: 10_000 });
    const isolated = await settled(true);
    const open = await readDock(true);
    check("desktop-gateway/share-hides-account-dock",
      releasedBefore && before?.hitIsTab === true && isolated
        && open?.visibility.every((value) => value === "hidden") === true
        && open.hitIsTab === false && open.hitIsShare === true,
      { before, open });
    check("desktop-gateway/account-dock-out-of-focus-order-under-share",
      open?.inert === true && open.takesFocus === false,
      open);

    await clickLabel(page, "关闭分享");
    await page.locator(".journey-share").waitFor({ state: "detached", timeout: 10_000 });
    const released = await settled(false);
    const after = await readDock(true);
    check("desktop-gateway/account-dock-restored-after-share",
      released && after?.visibility.every((value) => value === "visible") === true
        && after.inert === false && after.hitIsTab === true && after.takesFocus === true,
      after);
  } finally {
    await context.close();
  }
}

/** The command bar: its header trigger, a sentence, and the one card it answers. */
async function submitCommand(page, sentence) {
  if (await page.locator(".command-bar").count() === 0) {
    await page.locator("[data-command-bar-trigger]").click();
  }
  const input = page.locator(".command-bar__input");
  await input.waitFor({ state: "visible", timeout: 10_000 });
  await input.fill(sentence);
  await input.press("Enter");
}

async function openOwnerAtlas(browser, viewport, state) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.compact,
    isMobile: viewport.compact,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem("startrips.media-presentation", "note-overlay");
  });
  await installOwnerApi(page, state);
  await page.goto(`${origin}/?qaState=living-atlas`, { waitUntil: "domcontentloaded" });
  await page.locator(".living-atlas").waitFor({ timeout: 20_000 });
  await page.waitForFunction(
    () => document.body.textContent?.includes("海风经过深圳湾"),
    undefined,
    { timeout: 20_000 },
  );
  return { context, page };
}

/**
 * One-sentence share through the command bar, configured. The stubbed router
 * answers `share` with two of the three Journeys and 30 days. The card must
 * list exactly those, create nothing until 确认, open the share dialog
 * prefilled on 修改, and create exactly that set on 确认. Compact layouts do
 * not render the bar (the mobile shell is restructured separately).
 */
async function verifyShareIntentProposal(browser, viewport) {
  const name = `${viewport.name}/sentence`;
  const proposedIds = [journeys[0].id, journeys[2].id];
  const state = {
    shares: [],
    requests: [],
    createGate: null,
    intentProposal: { journeyIds: proposedIds, expiry: "30d", mediaFilter: null, unmatched: null },
  };
  const { context, page } = await openOwnerAtlas(browser, viewport, state);
  try {
    if (viewport.compact) {
      await page.waitForTimeout(120);
      check(`${name}/command-bar-absent-on-compact`,
        await page.locator("[data-command-bar-trigger], .command-bar").count() === 0
          && !state.requests.some((entry) => entry.kind === "intent-capabilities"));
      return;
    }
    await page.locator("[data-command-bar-trigger]").waitFor({ timeout: 10_000 });
    const sentence = "分享深圳湾和东京那两段，30 天有效";
    await submitCommand(page, sentence);
    await page.locator('[data-command-card="share"]').waitFor({ timeout: 10_000 });

    const routeRequest = state.requests.find((entry) => entry.kind === "route");
    check(`${name}/sends-the-sentence`, routeRequest?.body.text === sentence, routeRequest?.body);
    check(`${name}/offers-share-from-the-atlas`,
      routeRequest?.body.context?.surface === "atlas"
        && routeRequest.body.context.intents.includes("share"),
      routeRequest?.body.context);
    const card = await page.evaluate(() => {
      const element = document.querySelector('[data-command-card="share"]');
      return {
        titles: [...(element?.querySelectorAll(".command-card__list strong") ?? [])].map((node) => node.textContent),
        text: element?.textContent ?? "",
      };
    });
    check(`${name}/card-lists-exactly-the-proposed-journeys`,
      card.titles.length === 2
        && [journeys[0].title, journeys[2].title].every((title) => card.titles.includes(title)),
      card.titles);
    check(`${name}/card-states-the-expiry`, card.text.includes("有效期 30 天"), card.text);
    check(`${name}/creates-nothing-before-confirm`,
      !state.requests.some((entry) => entry.kind === "create"),
      state.requests.map((entry) => entry.kind));
    const targets = await page.evaluate(() => [...document.querySelectorAll(".command-bar button")]
      .map((button) => button.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && (rect.height < 44 || rect.width < 44)).length);
    check(`${name}/card-targets-at-least-44px`, targets === 0, { targets });

    check(`${name}/feedback-opt-in`, !state.requests.some(entry => entry.kind === "feedback"));
    await page.locator(".command-bar__input").fill("尚未提交的另一条问题");
    state.feedbackFailNext = true;
    await page.getByRole("button", { name: "反馈这次问题" }).click();
    await page.getByRole("button", { name: "重试反馈" }).click();
    await page.getByText(/反馈已提交/).waitFor();
    const reports = state.requests.filter(entry => entry.kind === "feedback");
    check(`${name}/feedback-retry-same-turn`, reports.length === 2
      && reports[0].body.text === sentence && reports[0].body.intent === "share"
      && reports[0].body.outcome === "proposal" && reports[0].body.summary.includes("30 天")
      && JSON.stringify(reports[0].body) === JSON.stringify(reports[1].body)
      && !state.requests.some(entry => entry.kind === "create"));
    // 修改: the share dialog opens with the proposal, and still creates nothing.
    await page.locator('[data-command-card="share"] button', { hasText: "修改" }).click();
    await page.locator(".journey-share__dialog").waitFor({ timeout: 10_000 });
    const reading = await page.evaluate(() => ({
      checked: [...document.querySelectorAll('.journey-share__selection input[type="checkbox"]')]
        .filter((box) => box.checked)
        .map((box) => box.value),
      preset: [...document.querySelectorAll('input[name="journey-share-expiry"]')]
        .find((radio) => radio.checked)?.value ?? null,
      sentenceForm: document.querySelectorAll(".journey-share__intent").length,
    }));
    check(`${name}/edit-ticks-exactly-the-proposed-journeys`,
      reading.checked.length === 2 && proposedIds.every((id) => reading.checked.includes(id)),
      reading.checked);
    check(`${name}/edit-selects-the-proposed-expiry`, reading.preset === "30d", reading.preset);
    check(`${name}/dialog-has-no-sentence-form`, reading.sentenceForm === 0, reading);
    check(`${name}/edit-creates-nothing`, !state.requests.some((entry) => entry.kind === "create"));
    const ornament = await ornamentScan(page);
    check(`${name}/no-decorative-rounding`, ornament?.offenders.rounding.length === 0, ornament?.offenders.rounding);
    check(`${name}/shadow-only-on-dialog`, ornament?.offenders.shadow.length === 0, ornament?.offenders.shadow);
    check(`${name}/touch-targets-at-least-44px`, ornament?.smallTargets.length === 0, ornament?.smallTargets);
    await page.keyboard.press("Escape");
    await page.locator(".journey-share__dialog").waitFor({ state: "detached", timeout: 10_000 });

    // 确认: the card creates the link itself (owner decision) and shows it once.
    await submitCommand(page, sentence);
    await page.locator('[data-command-card="share"]').waitFor({ timeout: 10_000 });
    await page.locator('[data-command-card="share"] .command-card__confirm').click();
    await page.locator("[data-command-share-created] [data-share-link]").waitFor({ timeout: 10_000 });
    const createRequest = state.requests.find((entry) => entry.kind === "create");
    check(`${name}/create-carries-the-proposed-set`,
      createRequest?.body.journeyIds.length === 2
        && proposedIds.every((id) => createRequest.body.journeyIds.includes(id))
        && !("mediaAssetIds" in createRequest.body),
      createRequest?.body);
  } finally {
    await context.close();
  }
}

/**
 * "只分享风景图" through the command bar: the router answers
 * `share-photos-filter`. The card must ask the media endpoint for exactly the
 * proposed Journeys, keep asking (with the failures as skips) while photos
 * remain, show progress and hold 确认 until the final answer, state the
 * server's counts, show the included thumbnails and create with exactly those
 * ids. A failed sentence creates nothing and says so in Chinese. 修改 hands
 * the judged filter to the share dialog, where a hand edit of the selection
 * drops it, says so, and creates an unscoped link.
 */
async function verifyShareMediaFilter(browser, viewport) {
  if (viewport.compact) return;
  const name = `${viewport.name}/media-filter`;
  const proposedIds = [journeys[0].id, journeys[2].id];
  const includedIds = ["qa-asset-landscape-1", "qa-asset-landscape-2", "qa-asset-landscape-3"];
  let releaseFirstBatch = () => {};
  let releaseLastBatch = () => {};
  const finalResult = {
    assetIds: includedIds,
    excludedCount: 4,
    unclassifiedCount: 1,
    remaining: 0,
    checkedCount: 12,
    failedAssetIds: [],
  };
  const state = {
    shares: [],
    requests: [],
    createGate: null,
    intentProposal: { journeyIds: proposedIds, expiry: null, mediaFilter: "no-people", unmatched: null },
    mediaFilterBatches: [{
      assetIds: [],
      excludedCount: 7,
      unclassifiedCount: 6,
      remaining: 12,
      checkedCount: 48,
      failedAssetIds: ["qa-asset-failed"],
    }],
    mediaFilterResult: finalResult,
    mediaFilterGates: [
      new Promise((resolve) => { releaseFirstBatch = resolve; }),
      new Promise((resolve) => { releaseLastBatch = resolve; }),
    ],
    intentFailNext: false,
  };
  const { context, page } = await openOwnerAtlas(browser, viewport, state);
  try {
    await page.locator("[data-command-bar-trigger]").waitFor({ timeout: 10_000 });
    const sentence = "分享深圳湾和东京那两段，只分享风景图，不分享人像图";
    await submitCommand(page, sentence);
    await page.locator('[data-command-media-filter="pending"]').waitFor({ timeout: 10_000 });
    const routeRequest = state.requests.find((entry) => entry.kind === "route");
    check(`${name}/offers-the-photo-filter`,
      routeRequest?.body.context?.intents?.includes("share-photos-filter"),
      routeRequest?.body.context);
    await waitForStubRequest(page, state, "media-filter");
    const filterRequest = state.requests.find((entry) => entry.kind === "media-filter");
    check(`${name}/asks-for-the-proposed-journeys`,
      filterRequest?.body.journeyIds?.length === 2
        && proposedIds.every((id) => filterRequest.body.journeyIds.includes(id)),
      filterRequest?.body);
    const confirm = page.locator('[data-command-card="share"] .command-card__confirm');
    check(`${name}/holds-confirm-while-pending`, await confirm.isDisabled());

    releaseFirstBatch();
    await page.waitForFunction(
      () => document.querySelector('[data-command-media-filter="pending"]')?.textContent?.includes("已检查 48 / 60"),
      undefined,
      { timeout: 10_000 },
    ).catch(() => {});
    const progress = (await page.locator('[data-command-media-filter="pending"]').textContent().catch(() => ""))?.trim() ?? "";
    check(`${name}/shows-batch-progress`, progress.includes("已检查 48 / 60"), progress);
    check(`${name}/holds-confirm-while-batches-remain`, await confirm.isDisabled());
    releaseLastBatch();
    await page.locator('[data-command-media-filter="ready"]').waitFor({ timeout: 10_000 });
    const followUp = state.requests.filter((entry) => entry.kind === "media-filter")[1];
    check(`${name}/next-batch-skips-the-failures`,
      JSON.stringify(followUp?.body.skipAssetIds) === JSON.stringify(["qa-asset-failed"])
        && followUp?.body.journeyIds?.length === 2,
      followUp?.body);
    const summary = (await page.locator('[data-command-media-filter="ready"]').textContent())?.trim() ?? "";
    check(`${name}/states-the-counts`,
      summary === "将分享 3 张风景照（已排除 4 张含人物或无法确认的照片与视频）",
      summary);
    await page.waitForFunction(
      (count) => document.querySelectorAll(".command-card__strip img").length === count,
      includedIds.length,
      { timeout: 10_000 },
    ).catch(() => {});
    const thumbnails = await page.locator(".command-card__strip img").count();
    check(`${name}/shows-the-included-thumbnails`, thumbnails === includedIds.length, { thumbnails });
    const readIds = state.requests.filter((entry) => entry.kind === "media-read").map((entry) => entry.id);
    check(`${name}/reads-only-included-previews`, readIds.every((id) => includedIds.includes(id)), readIds);

    await confirm.click();
    await page.locator("[data-command-share-created] [data-share-link]").waitFor({ timeout: 10_000 });
    const scopedCreate = state.requests.filter((entry) => entry.kind === "create").at(-1);
    check(`${name}/create-carries-media-asset-ids`,
      JSON.stringify(scopedCreate?.body.mediaAssetIds) === JSON.stringify(includedIds),
      scopedCreate?.body);

    // A failed sentence replaces the card with a Chinese reason and creates nothing.
    state.intentFailNext = true;
    const createsBefore = state.requests.filter((entry) => entry.kind === "create").length;
    await submitCommand(page, sentence);
    await page.locator(".command-bar__failure").waitFor({ timeout: 10_000 });
    const failure = (await page.locator(".command-bar__failure").textContent())?.trim() ?? "";
    check(`${name}/failed-sentence-says-why-in-chinese`,
      failure.includes("「") && !/provider|intent/i.test(failure)
        && await page.locator("[data-command-card]").count() === 0
        && state.requests.filter((entry) => entry.kind === "create").length === createsBefore,
      failure);

    await page.getByRole("button", { name: "反馈这次问题" }).click();
    await page.getByText(/反馈已提交/).waitFor();
    const report = state.requests.find(entry => entry.kind === "feedback")?.body;
    check(`${name}/report-routed-failure`, report?.outcome === "failed" && report.errorCode === "INTENT_FAILED"
      && report.text === sentence && !JSON.stringify(report).includes("The intent router answered"));
    // 修改 hands the judged filter to the dialog; a hand edit there ends it.
    state.mediaFilterResult = finalResult;
    await submitCommand(page, sentence);
    await page.locator('[data-command-media-filter="ready"]').waitFor({ timeout: 10_000 });
    await page.locator('[data-command-card="share"] button', { hasText: "修改" }).click();
    await page.locator('.journey-share__dialog [data-share-media-filter="ready"]').waitFor({ timeout: 10_000 });
    check(`${name}/edit-keeps-the-judged-filter`,
      !(await page.locator(".journey-share__create").isDisabled()));
    await page.evaluate((id) => {
      document.querySelector(`.journey-share__selection input[value="${id}"]`)?.click();
    }, journeys[1].id);
    await page.locator("[data-share-media-filter-notice]").waitFor({ timeout: 10_000 });
    const notice = (await page.locator("[data-share-media-filter-notice]").textContent())?.trim() ?? "";
    check(`${name}/selection-edit-clears-the-filter`,
      notice.includes("照片筛选已取消") && await page.locator("[data-share-media-filter]").count() === 0,
      notice);
    await clickText(page, "创建分享链接");
    await page.locator(".journey-share [data-share-link]").waitFor({ timeout: 10_000 });
    const unscopedCreate = state.requests.filter((entry) => entry.kind === "create").at(-1);
    check(`${name}/cleared-filter-creates-an-unscoped-link`,
      unscopedCreate !== scopedCreate && !("mediaAssetIds" in (unscopedCreate?.body ?? {})),
      unscopedCreate?.body);
  } finally {
    await context.close();
  }
}

const browser = await launchQaBrowser({
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

await runLane("owner-share", async () => {
  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      hasTouch: viewport.compact,
      isMobile: viewport.compact,
      deviceScaleFactor: 1,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    // Record what the copy affordance hands to the clipboard, and still call
    // through so the button's copied state behaves normally. The recorded
    // argument IS the product value; asserting on it rather than on a
    // clipboard round-trip keeps this check about the link the owner copies
    // instead of about headless clipboard permissions.
    await page.addInitScript(() => {
      localStorage.setItem("startrips.media-presentation", "note-overlay");
      const original = navigator.clipboard?.writeText?.bind(navigator.clipboard);
      window.__qaClipboardWrites = [];
      if (original) {
        navigator.clipboard.writeText = (text) => {
          window.__qaClipboardWrites.push(text);
          return original(text);
        };
      }
      // Headless Chromium on Linux exposes no `navigator.share`, so without
      // this the native-share half of the acceptance would never render and
      // never be measured — the lane would only ever prove the fallback. This
      // defines it before the app loads, which is the "where available" case;
      // the copy affordance is asserted separately and does not depend on it.
      window.__qaShareCalls = [];
      Object.defineProperty(navigator, "share", {
        configurable: true,
        writable: true,
        value: (data) => {
          window.__qaShareCalls.push(data);
          return Promise.resolve();
        },
      });
    });
    const state = { shares: [], requests: [], createGate: null };
    await installOwnerApi(page, state);
    await page.goto(`${origin}/?qaState=living-atlas`, { waitUntil: "domcontentloaded" });
    await page.locator(".living-atlas").waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => document.body.textContent?.includes("海风经过深圳湾"),
      undefined,
      { timeout: 20_000 },
    );

    // --- Entry path B: several Journeys, one link. -------------------------
    if (viewport.compact) await openAtlasMore(page);
    await clickNamed(page, "分享多段旅程");
    await page.locator(".journey-share__dialog").waitFor({ timeout: 10_000 });
    check(`${viewport.name}/multi-entry-reachable`, true);

    // Unconfigured: only after the Atlas has heard the capability answer does
    // "no sentence entry" (no command bar, no dialog sentence form) prove anything.
    // A compact layout never constructs the bar, so it never asks at all.
    const capabilityAnswered = viewport.compact
      ? !state.requests.some((entry) => entry.kind === "intent-capabilities")
      : await waitForStubRequest(page, state, "intent-capabilities");
    await page.waitForTimeout(120);
    const intentEntryCount = await page.locator(".journey-share__intent, [data-command-bar-trigger]").count();
    check(`${viewport.name}/sentence-entry-absent-when-unconfigured`,
      capabilityAnswered && intentEntryCount === 0,
      { capabilityAnswered, intentEntryCount });

    // 2026-10-05: the dialog belongs to the control family. Centred it is a
    // --radius-surface floating layer, as the compact sheet only its top
    // corners take --radius-sheet, and an elevation lifts it, never a blur.
    const shapes = await familyShapes(page);
    const corners = viewport.compact
      ? [shapes.sheetRadius, shapes.sheetRadius, "0px", "0px"]
      : Array(4).fill(shapes.surfaceRadius);
    check(`${viewport.name}/dialog-is-a-family-floating-layer`,
      shapes.dialog?.corners.every((corner, index) => corner === corners[index]) === true
        && shapes.dialog.shadow !== "none"
        && !/blur/.test(shapes.dialog.backdropFilter ?? ""),
      { ...shapes.dialog, expectedCorners: corners });
    check(`${viewport.name}/controls-take-family-shapes`,
      [shapes.closeIsCircle, shapes.createIsPill, shapes.expiryIsChip, shapes.radioIsRound, shapes.checkIsSquare]
        .every((value) => value === true),
      shapes);

    // Select two of the three, so the request proves the set is exactly what
    // was ticked rather than "every Journey in the Atlas".
    const selected = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('.journey-share__selection input[type="checkbox"]')];
      boxes[0]?.click();
      boxes[1]?.click();
      return boxes.length;
    });
    check(`${viewport.name}/selection-lists-every-journey`, selected === journeys.length, { selected });

    await page.evaluate(() => {
      const preset = [...document.querySelectorAll('input[name="journey-share-expiry"]')]
        .find((input) => input.value === "30d");
      preset?.click();
    });
    await clickText(page, "创建分享链接");
    await page.locator("[data-share-link]").waitFor({ timeout: 10_000 });

    const created = await page.evaluate(() => ({
      link: document.querySelector("[data-share-link]")?.textContent?.trim() ?? "",
      expiresAttr: document.querySelector("[data-share-expires-at]")?.getAttribute("data-share-expires-at") ?? "",
      expiryText: document.querySelector("[data-share-expires-at]")?.textContent?.trim() ?? "",
      bodyText: document.querySelector(".journey-share__dialog")?.textContent ?? "",
    }));

    const createRequest = state.requests.find((entry) => entry.kind === "create");
    check(
      `${viewport.name}/request-carries-exactly-the-selected-set`,
      createRequest?.body.journeyIds.length === 2,
      createRequest?.body.journeyIds,
    );

    // Acceptance 4: the copy affordance yields the fragment form.
    const linkOk = created.link === `${new URL(origin).origin}/share#${TOKEN}`;
    check(`${viewport.name}/link-is-fragment-form`, linkOk, created.link);
    check(
      `${viewport.name}/token-not-in-path-or-query`,
      linkOk && new URL(created.link).pathname === "/share"
        && !(new URL(created.link).pathname + new URL(created.link).search).includes(TOKEN),
      created.link,
    );

    // Acceptance 3: the shown expiry is the SERVER's value, not the requested one.
    const expected = new Date(SERVER_EXPIRES_AT);
    const pad = (part) => String(part).padStart(2, "0");
    const expectedText = `${expected.getFullYear()}-${pad(expected.getMonth() + 1)}-${pad(expected.getDate())}`
      + ` ${pad(expected.getHours())}:${pad(expected.getMinutes())}`;
    check(
      `${viewport.name}/shows-server-expiry-exactly`,
      created.expiresAttr === SERVER_EXPIRES_AT && created.expiryText === expectedText,
      { attr: created.expiresAttr, text: created.expiryText, expectedText },
    );

    // Acceptance 6: the bearer sentence is on screen before the owner leaves.
    check(
      `${viewport.name}/states-anyone-with-the-link-can-view-not-edit`,
      created.bodyText.includes("任何获得此链接的人都可以在有效期内查看所选旅程，但不能编辑。"),
    );
    check(
      `${viewport.name}/states-the-link-is-shown-once`,
      created.bodyText.includes("只在创建时显示一次"),
    );

    // Copy, and assert on the exact text the affordance wrote.
    await clickText(page, "复制链接");
    const written = await page.evaluate(() => window.__qaClipboardWrites ?? []);
    check(
      `${viewport.name}/copy-yields-the-fragment-link`,
      written.length === 1 && written[0] === created.link,
      written,
    );

    // Acceptance 4, second clause: native share is used where available. The
    // button exists only because `navigator.share` does, and it must hand over
    // the same fragment link the copy affordance yields.
    await clickText(page, "分享…");
    const shared = await page.evaluate(() => window.__qaShareCalls ?? []);
    check(
      `${viewport.name}/native-share-hands-over-the-fragment-link`,
      shared.length === 1 && shared[0]?.url === created.link,
      shared,
    );

    // Acceptance 8 says "the UI", not "the compose step": audit the created
    // surface, which carries controls the compose step never renders.
    const createdOrnament = await ornamentScan(page);
    check(`${viewport.name}/created-no-gradient`, createdOrnament?.offenders.gradient.length === 0, createdOrnament?.offenders.gradient);
    check(`${viewport.name}/created-shadow-only-on-dialog`, createdOrnament?.offenders.shadow.length === 0, createdOrnament?.offenders.shadow);
    check(`${viewport.name}/created-no-decorative-rounding`, createdOrnament?.offenders.rounding.length === 0, createdOrnament?.offenders.rounding);
    check(`${viewport.name}/created-no-blur`, createdOrnament?.offenders.blur.length === 0, createdOrnament?.offenders.blur);
    check(`${viewport.name}/created-no-emoji-ornament`, createdOrnament?.offenders.emoji.length === 0, createdOrnament?.offenders.emoji);
    check(`${viewport.name}/created-touch-targets-at-least-44px`, createdOrnament?.smallTargets.length === 0, createdOrnament?.smallTargets);

    // Acceptance 7: the token is not re-retrievable. Leave the creation
    // surface and assert the raw token is gone from the whole document.
    await clickText(page, "完成");
    await page.waitForTimeout(220);
    const afterDone = await page.evaluate((token) => ({
      html: document.documentElement.innerHTML.includes(token),
      rows: [...document.querySelectorAll("[data-share-row]")].length,
      rowText: [...document.querySelectorAll("[data-share-row]")].map((row) => row.textContent ?? ""),
    }), TOKEN);
    check(`${viewport.name}/token-not-re-retrievable`, afterDone.html === false, afterDone.html);
    check(`${viewport.name}/active-list-shows-the-new-link`, afterDone.rows === 1, afterDone);
    check(
      `${viewport.name}/active-row-shows-scope-and-expiry`,
      afterDone.rowText.every((text) => text.includes("有效至") && text.includes(expectedText)),
      afterDone.rowText,
    );

    // The custom `datetime-local` input is only mounted by the 自定义 preset,
    // so the scans above have never seen it. Tick it once and audit it.
    await page.evaluate(() => {
      const custom = [...document.querySelectorAll('input[name="journey-share-expiry"]')]
        .find((input) => input.value === "custom");
      custom?.click();
    });
    await page.waitForTimeout(160);
    const customOrnament = await ornamentScan(page);
    const customMounted = await page.evaluate(
      () => Boolean(document.querySelector(".journey-share__custom-expiry")),
    );
    check(`${viewport.name}/custom-expiry-input-is-offered`, customMounted === true);
    check(`${viewport.name}/custom-expiry-touch-target-at-least-44px`, customOrnament?.smallTargets.length === 0, customOrnament?.smallTargets);
    check(`${viewport.name}/custom-expiry-no-decorative-rounding`, customOrnament?.offenders.rounding.length === 0, customOrnament?.offenders.rounding);

    const ornament = await ornamentScan(page);
    check(`${viewport.name}/no-gradient`, ornament?.offenders.gradient.length === 0, ornament?.offenders.gradient);
    check(`${viewport.name}/shadow-only-on-dialog`, ornament?.offenders.shadow.length === 0, ornament?.offenders.shadow);
    check(`${viewport.name}/no-decorative-rounding`, ornament?.offenders.rounding.length === 0, ornament?.offenders.rounding);
    check(`${viewport.name}/no-blur`, ornament?.offenders.blur.length === 0, ornament?.offenders.blur);
    check(`${viewport.name}/no-emoji-ornament`, ornament?.offenders.emoji.length === 0, ornament?.offenders.emoji);
    check(`${viewport.name}/touch-targets-at-least-44px`, ornament?.smallTargets.length === 0, ornament?.smallTargets);

    // Acceptance 5: revoking leaves the active list.
    await clickText(page, "撤销链接");
    await page.waitForTimeout(320);
    const afterRevoke = await page.evaluate(() => [...document.querySelectorAll("[data-share-row]")].length);
    check(`${viewport.name}/revoked-link-leaves-the-active-list`, afterRevoke === 0, { afterRevoke });
    check(
      `${viewport.name}/revoke-reached-the-server`,
      state.requests.some((entry) => entry.kind === "revoke"),
      state.requests.map((entry) => entry.kind),
    );

    await closeShareAndWaitForHistoryReconcile(page, viewport.compact);
    if (viewport.compact) {
      // The row that opened Share left with its sheet; focus comes back to
      // 更多, the header control it lives behind.
      const afterMultiClose = await surfaceState(page);
      check(`${viewport.name}/multi-share-close-restores-more-focus`,
        afterMultiClose.activeAtlasMoreTrigger,
        afterMultiClose);
    }

    // --- Entry path A: exactly one Journey. --------------------------------
    // Reached from the surface each viewport actually offers: the mobile sheet
    // on a compact screen, the story's edit mode on desktop.
    if (viewport.compact) {
      await page.evaluate(() => {
        const chip = document.querySelector(".mobile-v2__journey-chip")
          ?? document.querySelector("[data-mobile-sheet-trigger]");
        if (chip instanceof HTMLElement) chip.click();
      });
      await page.waitForTimeout(260);
    } else {
      await page.evaluate(() => {
        const rail = document.querySelector(".living-atlas__journey-rail ol li button");
        if (rail instanceof HTMLElement) rail.click();
      });
      await page.waitForTimeout(420);
      await page.evaluate(() => {
        const open = [...document.querySelectorAll("button")]
          .find((element) => (element.getAttribute("aria-label") ?? "").startsWith("打开旅程："));
        open?.click();
      });
      await page.locator(".journey-story").waitFor({ timeout: 15_000 });
      check(
        `${viewport.name}/reading-keeps-share-in-edit-mode`,
        await page.locator(".journey-story [data-share-journey-trigger]").count() === 0,
      );
      await page.locator(".journey-story").getByRole("button", { name: "编辑故事", exact: true }).click();
      await page.waitForFunction(() => document.querySelector(".journey-story")?.getAttribute("data-story-editing") === "true");
      await page.locator(".journey-story [data-share-journey-trigger]").waitFor({ timeout: 10_000 });
    }

    const singleShareTrigger = viewport.compact
      ? page.locator('.mobile-v2__sheet [data-share-journey-trigger="true"]')
      : page.locator('.journey-story [data-share-journey-trigger="true"]');
    await singleShareTrigger.waitFor({ state: "visible", timeout: 10_000 });
    check(`${viewport.name}/single-entry-reachable`, await singleShareTrigger.isVisible());
    await singleShareTrigger.click();

    try {
      await page.locator(".journey-share__dialog").waitFor({ timeout: 10_000 });
    } catch (error) {
      const diagnostic = await page.evaluate(() => ({
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        mobileV2: document.querySelector(".living-atlas")?.getAttribute("data-mobile-v2") ?? null,
        sheet: Boolean(document.querySelector(".mobile-v2__sheet")),
        story: Boolean(document.querySelector(".journey-story")),
        share: Boolean(document.querySelector(".journey-share__dialog")),
        historyStack: window.history.state?.__startripsMobileSurfaceStack ?? null,
        activeElement: document.activeElement instanceof HTMLElement
          ? `${document.activeElement.tagName}:${document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent ?? ""}`.slice(0, 180)
          : null,
      }));
      throw new Error(`${viewport.name}/single-share-dialog did not remain visible: ${JSON.stringify(diagnostic)}`, {
        cause: error,
      });
    }
    const single = await page.evaluate(() => ({
      heading: document.querySelector("#journey-share-title")?.textContent ?? "",
      selectionOffered: Boolean(document.querySelector(".journey-share__selection")),
    }));
    // Locked to one Journey: no selection list, and the title names it.
    check(
      `${viewport.name}/single-share-is-locked-to-one-journey`,
      single.selectionOffered === false && single.heading.includes("分享「"),
      single,
    );
    await clickText(page, "创建分享链接");
    await page.locator("[data-share-link]").waitFor({ timeout: 10_000 });
    const singleRequest = state.requests.filter((entry) => entry.kind === "create").at(-1);
    check(
      `${viewport.name}/single-share-requests-exactly-one-journey`,
      singleRequest?.body.journeyIds.length === 1,
      singleRequest?.body.journeyIds,
    );

    await context.close();
  }

  // #356: mobile Story and Share are one top-level presentation slot. Keep
  // this focused matrix small: the full share behavior above already covers
  // creation/revoke, while these four widths pin replacement/history/focus.
  for (const viewport of SURFACE_VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const state = { shares: [], requests: [], createGate: null };
    await installOwnerApi(page, state);
    await page.goto(`${origin}/?qaState=living-atlas`, { waitUntil: "domcontentloaded" });
    await page.locator(".living-atlas").waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => document.body.textContent?.includes("海风经过深圳湾"),
      undefined,
      { timeout: 20_000 },
    );

    // Collapsed Story receives external-keyboard Escape exactly once.
    await openCollapsedMobileStory(page);
    const beforeEscape = await surfaceState(page);
    check(`${viewport.name}/story-alone-before-escape`,
      beforeEscape.story && !beforeEscape.share && beforeEscape.modalCount <= 1,
      beforeEscape);
    await page.keyboard.press("Escape");
    await page.locator(".journey-story").waitFor({ state: "detached", timeout: 10_000 });
    const afterEscape = await surfaceState(page);
    check(`${viewport.name}/escape-closes-collapsed-story`, !afterEscape.story && !afterEscape.share, afterEscape);

    // Story -> Esc -> Share leaves only Share and one modal focus owner. The
    // Journey-detail share trigger is the legal foreground trigger while the
    // underlying sheet remains after Story closes.
    await page.locator('.mobile-v2__sheet [data-share-journey-trigger="true"]').click();
    await page.locator(".journey-share__dialog").waitFor({ state: "visible", timeout: 10_000 });
    const afterEscapeShare = await surfaceState(page);
    check(`${viewport.name}/story-escape-then-share-is-exclusive`,
      !afterEscapeShare.story && afterEscapeShare.share && afterEscapeShare.modalCount === 1,
      afterEscapeShare);
    await page.keyboard.press("Escape");
    await page.locator(".journey-share__dialog").waitFor({ state: "detached", timeout: 10_000 });

    // Story -> Share is replacement, not coexistence. While Story owns the
    // compact surface, Atlas multi-share is disabled so it cannot open under
    // Story; Story's own share intent goes through the same replacement helper.
    // Two same-turn Story share intents still converge on one final Share.
    await openCollapsedMobileStory(page);
    const atlasShareDisabled = await shareFromCollapsedMobileStory(page, true);
    check(`${viewport.name}/atlas-multi-share-disabled-while-story-owns-surface`,
      atlasShareDisabled,
      { atlasShareDisabled });
    await page.locator(".journey-share__dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.locator(".journey-story").waitFor({ state: "detached", timeout: 10_000 });
    const replaced = await surfaceState(page);
    const replacementCapture = await captureSurface(page, viewport.name, "story-to-share");
    check(`${viewport.name}/story-to-share-replaces-top-level-owner`,
      !replaced.story && replaced.share && replaced.modalCount === 1,
      { ...replaced, replacementCapture });
    check(`${viewport.name}/share-inerts-background`, replaced.atlasInert, replaced);

    // A share mutation owns the surface until its server result is known. A
    // hardware/browser Back during create must restore the same Share history
    // layer instead of unmounting the one place that can receive the token.
    let releaseCreate;
    state.createGate = new Promise((resolve) => { releaseCreate = resolve; });
    await page.getByRole("button", { name: "创建分享链接" }).click();
    await page.getByRole("button", { name: "正在创建…" }).waitFor({ state: "visible", timeout: 10_000 });
    await historyBackAndWaitForPopState(page);
    const pendingBack = await surfaceState(page);
    check(`${viewport.name}/back-does-not-dismiss-pending-share-create`,
      pendingBack.share && !pendingBack.story && pendingBack.modalCount === 1,
      pendingBack);
    releaseCreate();
    state.createGate = null;
    await page.locator('[data-share-link="true"]').waitFor({ state: "visible", timeout: 10_000 });

    // Escape is a non-history-button close path. It must still reconcile the
    // stale Story/sheet predecessor rather than leaving ghost Back entries.
    await page.keyboard.press("Escape");
    await page.locator(".journey-share__dialog").waitFor({ state: "detached", timeout: 10_000 });

    // Reopen immediately while the cleanup-owned history traversal may still
    // be in flight. The token write must wait for that traversal, but Back
    // ownership must exist immediately: if a create becomes pending in this
    // window, Browser Back cannot consume underlying navigation. The compact
    // entry is the 更多 row, so 更多 and the row are pressed back to back in
    // one browser task: the extra hop must not let the traversal settle first.
    const reopened = await page.evaluate(async (moreSelector) => {
      const more = document.querySelector(moreSelector);
      if (!(more instanceof HTMLButtonElement)) return "no-more-trigger";
      more.click();
      const row = () => document.querySelector('.mobile-v2__more-sheet [data-atlas-share-trigger="true"]');
      for (let tick = 0; tick < 20 && !row(); tick += 1) await Promise.resolve();
      for (let frame = 0; frame < 30 && !row(); frame += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const target = row();
      if (!(target instanceof HTMLButtonElement)) return "no-share-row";
      target.click();
      return "pressed";
    }, ATLAS_MORE_TRIGGER);
    if (reopened !== "pressed") {
      throw new Error(`${viewport.name}/rapid-reopen could not reach the 更多 share row: ${reopened}`);
    }
    await page.locator(".journey-share__dialog").waitFor({ state: "visible", timeout: 10_000 });
    const rapidReopen = await surfaceState(page);
    check(`${viewport.name}/rapid-reopen-survives-history-reconcile`,
      rapidReopen.share && !rapidReopen.story && rapidReopen.modalCount === 1,
      rapidReopen);
    const rapidReopenJourney = page.getByRole("checkbox", {
      name: /^海风经过深圳湾\s*2026-08-20$/,
    });
    await page.locator(".journey-share__selection label").filter({ has: rapidReopenJourney }).click();
    check(`${viewport.name}/rapid-reopen-explicitly-selects-fixture-journey`,
      await rapidReopenJourney.isChecked(),
      { journeyTitle: "海风经过深圳湾", startedOn: "2026-08-20" });
    let releaseDeferredCreate;
    state.createGate = new Promise((resolve) => { releaseDeferredCreate = resolve; });
    await page.getByRole("button", { name: "创建分享链接" }).click();
    await page.getByRole("button", { name: "正在创建…" }).waitFor({ state: "visible", timeout: 10_000 });
    await historyBackAndWaitForPopState(page);
    const deferredPendingBack = await surfaceState(page);
    check(`${viewport.name}/rapid-reopen-pending-create-retains-back-ownership`,
      deferredPendingBack.share && !deferredPendingBack.story && deferredPendingBack.modalCount === 1,
      deferredPendingBack);
    releaseDeferredCreate();
    state.createGate = null;
    await page.locator('[data-share-link="true"]').waitFor({ state: "visible", timeout: 10_000 });
    await page.keyboard.press("Escape");
    await page.locator(".journey-share__dialog").waitFor({ state: "detached", timeout: 10_000 });
    await page.waitForFunction(() => {
      const state = window.history.state;
      const stack = state && typeof state === "object"
        ? state.__startripsMobileSurfaceStack
        : null;
      return !Array.isArray(stack) || stack.length === 0;
    });
    check(`${viewport.name}/escape-after-replacement-clears-ghost-history`,
      !(await surfaceState(page)).share,
      await surfaceState(page));

    // Recreate the Story -> Share replacement for the explicit Browser Back
    // ordering and orientation assertions below.
    await openCollapsedMobileStory(page);
    await shareFromCollapsedMobileStory(page);
    await page.locator(".journey-share__dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.locator(".journey-story").waitFor({ state: "detached", timeout: 10_000 });

    // Orientation/breakpoint transitions cannot resurrect Story or create a
    // second modal owner while Share remains current.
    await page.setViewportSize({ width: 844, height: viewport.width });
    await page.waitForTimeout(100);
    const landscape = await surfaceState(page);
    check(`${viewport.name}/orientation-keeps-one-share-owner`,
      !landscape.story && landscape.share && landscape.modalCount === 1,
      landscape);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(100);

    // Same-document Back closes Share and must not reveal the replaced Story
    // token. Focus may return only to the still-connected Atlas trigger, which
    // on a compact header is 更多 (the multi-share entry is one of its rows).
    await page.evaluate(() => window.history.back());
    await page.locator(".journey-share__dialog").waitFor({ state: "detached", timeout: 10_000 });
    await page.waitForFunction(() => {
      const state = window.history.state;
      const stack = state && typeof state === "object"
        ? state.__startripsMobileSurfaceStack
        : null;
      return !Array.isArray(stack) || stack.length === 0;
    });
    const afterBack = await surfaceState(page);
    const backCapture = await captureSurface(page, viewport.name, "after-back");
    check(`${viewport.name}/back-closes-share-without-ghost-story`,
      !afterBack.story && !afterBack.share && afterBack.modalCount === 0,
      { ...afterBack, backCapture });
    check(`${viewport.name}/share-close-restores-legal-atlas-focus`,
      afterBack.activeAtlasMoreTrigger,
      afterBack);

    await context.close();
  }

  await verifyAccountDockYieldsToShare(browser);
  for (const viewport of [VIEWPORTS[0], VIEWPORTS[1]]) {
    await verifyShareIntentProposal(browser, viewport);
    await verifyShareMediaFilter(browser, viewport);
  }
}, {
  browser,
  checks: results,
  evidence: () => ({ lane: "owner-share", results }),
});

if (failures.length) {
  console.error(`owner-share FAILED:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("owner-share OK");
