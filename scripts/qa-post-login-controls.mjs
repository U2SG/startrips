import { revealStoryViewingOptions } from "./qa-browser.mjs";
import { launchQaBrowser } from "./qa-browser.mjs";

const origin = process.env.QA_ORIGIN ?? "http://127.0.0.1:4173";
const storyCurrentMediaSelector = [
  '[data-story-media-pages] [data-media-page="current"][data-media-page-ready="true"] [data-shared-media-id]',
  '[data-story-media-pages] video[data-shared-media-id]',
].join(", ");
const finalAcceptanceOnly = process.argv.includes("--final-acceptance");
const atlasShellOnly = process.argv.includes("--atlas-shell-only");
const browser = await launchQaBrowser(finalAcceptanceOnly
  ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] }
  : undefined);
const results = [];
let failed = false;

const journeys = [
  makeJourney(0, "2026-08-20", "海风经过深圳湾", "#77c8c2", "深圳湾"),
  makeJourney(1, "2026-06-12", "夏夜抵达上海", "#e8a87c", "上海外滩"),
  makeJourney(2, "2025-12-28", "东京冬日散步", "#9fd356", "东京上野"),
  makeJourney(3, "2024-04-09", "春天在巴黎醒来", "#b39ddb", "巴黎左岸"),
];

function makeJourney(index, startedOn, title, lightColor, label) {
  const id = `qa-journey-${index}`;
  return {
    id,
    atlasId: "qa-atlas",
    title,
    startedOn,
    endedOn: null,
    note: "这是一段用于登录后体验回归的旅程。",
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

function overlapPairs(items) {
  const pairs = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i];
      const b = items[j];
      const overlapX = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const overlapY = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      if (overlapX > 2 && overlapY > 2) {
        pairs.push({ a: a.name, b: b.name, area: Math.round(overlapX * overlapY) });
      }
    }
  }
  return pairs;
}

async function scanButtons(page, rootSelector, clipSelector = null) {
  return page.evaluate(({ rootSelector, clipSelector }) => {
    const root = document.querySelector(rootSelector);
    if (!root) return null;
    const clip = clipSelector ? document.querySelector(clipSelector)?.getBoundingClientRect() : null;
    const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const bounds = clip ?? viewport;
    const items = [...root.querySelectorAll("button")]
      .filter((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const visibleWidth = Math.max(0, Math.min(rect.right, bounds.right, viewport.right) - Math.max(rect.left, bounds.left, viewport.left));
        const visibleHeight = Math.max(0, Math.min(rect.bottom, bounds.bottom, viewport.bottom) - Math.max(rect.top, bounds.top, viewport.top));
        return style.display !== "none"
          && style.visibility !== "hidden"
          && Number(style.opacity) > 0.05
          && style.pointerEvents !== "none"
          && visibleWidth > 2
          && visibleHeight > 2;
      })
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          name: (element.getAttribute("aria-label") || element.textContent || "button")
            .trim().replace(/\s+/g, " ").slice(0, 80),
          left: Math.max(rect.left, bounds.left, viewport.left),
          top: Math.max(rect.top, bounds.top, viewport.top),
          right: Math.min(rect.right, bounds.right, viewport.right),
          bottom: Math.min(rect.bottom, bounds.bottom, viewport.bottom),
        };
      });
    return {
      items,
      overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      overflowY: Math.max(0, document.documentElement.scrollHeight - innerHeight),
    };
  }, { rootSelector, clipSelector });
}

function record(name, scan, extra = {}) {
  if (!scan) {
    failed = true;
    results.push({ name, failed: true, reason: "missing-root" });
    return;
  }
  const overlaps = overlapPairs(scan.items);
  const result = { name, overlaps, overflowX: scan.overflowX, overflowY: scan.overflowY, ...extra };
  if (overlaps.length || scan.overflowX || scan.overflowY || extra.failed) failed = true;
  results.push(result);
}

async function clickText(page, text) {
  await page.evaluate((label) => {
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === label)
      ?.click();
  }, text);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
}

async function verifyAtlasShell() {
  console.error("[qa-post-login] atlas shell");
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  try {
    await page.route("**/api/journeys", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ journeys }),
    }));
    // A deployment that routes sentences, so the desktop header carries the
    // command-bar trigger and the nav checks below measure it too.
    await page.route("**/api/intents/capabilities", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        share: { configured: true, mediaFilter: false },
        routeOrder: { configured: true },
        router: { configured: true, intents: ["share", "route-order", "navigate", "globe-focus"] },
      }),
    }));
    await page.goto(`${origin}/?qaState=living-atlas`, { waitUntil: "domcontentloaded" });
    await page.locator(".living-atlas").waitFor({ state: "visible" });

    for (const [label, width, height, mobile] of [
      ["portrait-320", 320, 700, true],
      ["portrait-360", 360, 780, true],
      ["portrait-390", 390, 844, true],
      ["portrait-430", 430, 900, true],
      ["landscape-667", 667, 375, true],
      ["landscape-740", 740, 360, true],
      ["landscape-780", 780, 360, true],
      ["landscape-844", 844, 390, true],
      ["landscape-932", 932, 430, true],
      ["wide-short-touch", 1200, 450, false],
      ["tablet", 768, 1024, false],
      ["desktop-1280", 1280, 800, false],
      ["desktop-1440", 1440, 900, false],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (mobile) {
        await page.locator(".mobile-v2__journey-chip").waitFor({ state: "visible" });
        const mobileShell = await page.evaluate(() => {
          const root = document.querySelector(".living-atlas");
          const chrome = document.querySelector(".mobile-v2__chrome");
          const chromeRect = chrome?.getBoundingClientRect();
          // The dock's own floors, apart from the header's: one card holding a
          // >=56px journey row over a time row with a >=44px play control.
          const dockPlayRect = document.querySelector(".mobile-v2__timeline .globe-time-scrubber__play")?.getBoundingClientRect();
          const dockJourneyRowRect = document.querySelector(".mobile-v2__journey-chip")?.getBoundingClientRect();
          const primaryTouchTargets = [...document.querySelectorAll(
            ".mobile-v2__header button, .mobile-v2__timeline .globe-time-scrubber__play",
          )].map((element) => {
            const rect = element.getBoundingClientRect();
            return Math.min(rect.width, rect.height);
          });
          return {
            mobileV2: root?.getAttribute("data-mobile-v2"),
            desktopHeader: document.querySelectorAll(".living-atlas__header").length,
            desktopCard: document.querySelectorAll(".living-atlas__active").length,
            desktopRail: document.querySelectorAll(".living-atlas__journey-rail").length,
            mobileChip: document.querySelectorAll(".mobile-v2__journey-chip").length,
            mobileTimeline: document.querySelectorAll(".mobile-v2__timeline").length,
            chromeHeight: chromeRect ? Math.round(chromeRect.height) : null,
            dockPlayTarget: dockPlayRect ? Math.min(dockPlayRect.width, dockPlayRect.height) : null,
            dockJourneyRowHeight: dockJourneyRowRect ? Math.round(dockJourneyRowRect.height) : null,
            minPrimaryTouchTarget: primaryTouchTargets.length > 0 ? Math.min(...primaryTouchTargets) : null,
            // Beside the wordmark an owner's compact header holds at most three
            // icon controls (account, 记录新旅程, 更多); every other Atlas action
            // lives in the 更多 sheet. This fixture has no account slot, so the
            // count here is 2; the account lane below measures the real 3.
            headerIconControls: document.querySelectorAll(".mobile-v2__header nav button").length,
            headerMoreTriggers: document.querySelectorAll('.mobile-v2__header nav [data-atlas-more-trigger="true"]').length,
          };
        });
        record(`atlas-${label}-earth-first`, await scanButtons(page, ".living-atlas"), {
          ...mobileShell,
          failed: mobileShell.mobileV2 !== "on"
            || mobileShell.desktopHeader !== 0
            || mobileShell.desktopCard !== 0
            || mobileShell.desktopRail !== 0
            || mobileShell.mobileChip !== 1
            || mobileShell.mobileTimeline !== 1
            || mobileShell.chromeHeight === null
            || mobileShell.chromeHeight > 104
            || mobileShell.dockPlayTarget === null
            || mobileShell.dockPlayTarget < 44
            || mobileShell.dockJourneyRowHeight === null
            || mobileShell.dockJourneyRowHeight < 56
            || mobileShell.minPrimaryTouchTarget === null
            || mobileShell.minPrimaryTouchTarget < 44
            || mobileShell.headerIconControls > 3
            || mobileShell.headerMoreTriggers !== 1,
        });

        // The 更多 sheet fits this viewport: inside it, no sideways scroll, a
        // 44px handle and >=44px rows in the order the header icons had.
        const moreSheet = page.locator(".mobile-v2__more-sheet");
        await page.locator('.mobile-v2__header [data-atlas-more-trigger="true"]').click();
        await moreSheet.waitFor({ state: "visible" });
        // Measure the open sheet, not its entrance: `atlasSheetIn` fills
        // backwards from translateY(100%), and even at reduced motion's 0.01ms
        // the first frame can still hold that start position. The wait is
        // bounded, so a stuck entrance still reaches the geometry record.
        await moreSheet.evaluate((sheet) => Promise.race([
          Promise.all(sheet.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
          new Promise((resolve) => setTimeout(resolve, 2_000)),
        ]));
        const moreGeometry = await moreSheet.evaluate((sheet) => {
          const rect = sheet.getBoundingClientRect();
          const handle = sheet.querySelector(".mobile-v2__more-handle")?.getBoundingClientRect();
          const rows = [...sheet.querySelectorAll(".mobile-v2__more-actions button")].map((row) => {
            const box = row.getBoundingClientRect();
            return {
              action: row.getAttribute("data-atlas-more-action"),
              width: Math.round(box.width),
              height: Math.round(box.height),
            };
          });
          return {
            viewportOverflowX: Math.max(0, Math.round(rect.right - innerWidth)) + Math.max(0, Math.round(-rect.left)),
            viewportOverflowY: Math.max(0, Math.round(rect.bottom - innerHeight)) + Math.max(0, Math.round(-rect.top)),
            overflowX: sheet.scrollWidth - sheet.clientWidth,
            overflowY: sheet.scrollHeight - sheet.clientHeight,
            handleHeight: handle ? Math.round(handle.height) : 0,
            rowOrder: rows.map((row) => row.action).join(","),
            rows,
          };
        });
        const moreFailed = moreGeometry.viewportOverflowX > 0
          || moreGeometry.viewportOverflowY > 0
          || moreGeometry.overflowX > 0
          || moreGeometry.overflowY > 0
          || moreGeometry.handleHeight < 44
          || moreGeometry.rowOrder !== "journeys,everyday,import,share"
          || moreGeometry.rows.some((row) => row.height < 44);
        results.push({ name: `atlas-${label}-more-sheet`, ...moreGeometry, failed: moreFailed });
        if (moreFailed) failed = true;
        await page.keyboard.press("Escape");
        await moreSheet.waitFor({ state: "detached" });
        await page.waitForFunction(() => {
          const stack = window.history.state?.__startripsMobileSurfaceStack;
          return !Array.isArray(stack) || stack.length === 0;
        });
        continue;
      }

      if (label === "wide-short-touch") {
        const wideShortShell = await page.evaluate(() => ({
          mobileV2: document.querySelector(".living-atlas")?.getAttribute("data-mobile-v2"),
          desktopHeader: document.querySelectorAll(".living-atlas__header").length,
          mobileChip: document.querySelectorAll(".mobile-v2__journey-chip").length,
        }));
        record(`atlas-${label}-desktop-mode`, await scanButtons(page, ".living-atlas"), {
          ...wideShortShell,
          failed: wideShortShell.mobileV2 === "on"
            || wideShortShell.desktopHeader !== 1
            || wideShortShell.mobileChip !== 0,
        });
        continue;
      }

      // The centred header nav takes its content width: no label may wrap and
      // the nav may not touch the brand block, whose text shows above 1300px.
      if (label.startsWith("desktop-")) {
        await clickText(page, "地球");
        await page.locator(".living-atlas__active").waitFor({ state: "visible" });
        const header = await page.evaluate(() => {
          const brand = document.querySelector(".living-atlas__brand")?.getBoundingClientRect();
          const nav = document.querySelector(".living-atlas__header nav")?.getBoundingClientRect();
          const labels = [...document.querySelectorAll(".living-atlas__header nav button")].map((button) => {
            // A wrapped label has text fragments on more than one line.
            const lineTops = new Set();
            for (const node of button.childNodes) {
              if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              for (const rect of range.getClientRects()) {
                if (rect.width > 0) lineTops.add(Math.round(rect.top));
              }
            }
            return {
              label: button.textContent?.trim() ?? "",
              lines: lineTops.size,
              command: button.hasAttribute("data-command-bar-trigger"),
            };
          });
          return {
            brandNavOverlap: brand && nav
              ? Math.round(
                Math.max(0, Math.min(brand.right, nav.right) - Math.max(brand.left, nav.left))
                * Math.max(0, Math.min(brand.bottom, nav.bottom) - Math.max(brand.top, nav.top)),
              )
              : -1,
            navWidth: nav ? Math.round(nav.width) : null,
            labels,
          };
        });
        const wrappedLabels = header.labels.filter((entry) => entry.lines !== 1);
        // Only the view switch, 记录旅程 and 分享 stay in the bar; import,
        // Everyday and 只看地球 live behind one 更多 menu.
        const secondaryInBar = header.labels.filter((entry) => /导入|日常|只看地球/.test(entry.label));
        const moreTriggers = header.labels.filter((entry) => entry.label === "更多").length;
        // The command bar's trigger leads the pill, left of the view switch.
        const commandTriggerFirst = header.labels[0]?.command === true
          && header.labels[1]?.label === "地球"
          && header.labels.filter((entry) => entry.command).length === 1;
        record(`atlas-${label}-header-nav`, await scanButtons(page, ".living-atlas__header"), {
          ...header,
          wrappedLabels,
          secondaryInBar,
          moreTriggers,
          commandTriggerFirst,
          failed: header.brandNavOverlap !== 0
            || !commandTriggerFirst
            || header.labels.length === 0
            || wrappedLabels.length > 0
            || secondaryInBar.length > 0
            || moreTriggers !== 1,
        });
        continue;
      }

      await page.locator(".living-atlas__active").waitFor({ state: "visible" });
      await clickText(page, "地球");
      const brandNavOverlap = await page.evaluate(() => {
        const brand = document.querySelector(".living-atlas__brand")?.getBoundingClientRect();
        const nav = document.querySelector(".living-atlas__header nav")?.getBoundingClientRect();
        if (!brand || !nav) return -1;
        return Math.round(
          Math.max(0, Math.min(brand.right, nav.right) - Math.max(brand.left, nav.left))
          * Math.max(0, Math.min(brand.bottom, nav.bottom) - Math.max(brand.top, nav.top)),
        );
      });
      const planet = await scanButtons(page, ".living-atlas");
      // The Journey card's 打开故事 and 播放旅程 are family pills: a 44px box
      // whose radius is at least half its height.
      const cardActions = await page.evaluate(() => [
        ...document.querySelectorAll(".living-atlas__active-actions > button"),
      ].map((button) => ({
        height: Math.round(button.getBoundingClientRect().height),
        radius: Number.parseFloat(getComputedStyle(button).borderTopLeftRadius),
      })));
      record(`atlas-${label}-planet`, planet, {
        brandNavOverlap,
        cardActions,
        failed: brandNavOverlap !== 0
          || cardActions.length !== 2
          || cardActions.some((action) => action.height < 44 || action.radius < action.height / 2),
      });

      await clickText(page, "时间线");
      const timeline = await scanButtons(page, ".living-atlas");
      // Each card's 打开故事 is a one-line pill with a 44px box inside its card;
      // the overlap scan above keeps it clear of the card's hit area.
      const storyPills = await page.evaluate(() => [...document.querySelectorAll(".journey-timeline__story")].map((pill) => {
        const box = pill.getBoundingClientRect();
        const card = pill.closest(".journey-timeline__card")?.getBoundingClientRect();
        const lineTops = new Set();
        for (const node of pill.childNodes) {
          if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) {
            if (rect.width > 0) lineTops.add(Math.round(rect.top));
          }
        }
        return {
          lines: lineTops.size,
          height: Math.round(box.height),
          inside: Boolean(card) && box.left >= card.left && box.right <= card.right
            && box.top >= card.top && box.bottom <= card.bottom,
        };
      }));
      const badStoryPills = storyPills.filter((pill) => pill.lines !== 1 || pill.height < 44 || !pill.inside);
      record(`atlas-${label}-timeline`, timeline, {
        brandNavOverlap,
        storyPills: storyPills.length,
        badStoryPills,
        failed: brandNavOverlap !== 0 || storyPills.length === 0 || badStoryPills.length > 0,
      });
    }
  } finally {
    await page.close();
  }
}

async function verifyMobileV2InteractionContract() {
  console.error("[qa-post-login] mobile v2 interaction contract");
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const historyJourneys = journeys.map((journey, index) => ({
    ...journey,
    media: [{
      id: `qa-history-media-${index}`,
      journeyId: journey.id,
      routePointId: null,
      storageDriver: "qa",
      storageKey: `qa/history-media-${index}.gif`,
      fileName: `history-media-${index}.gif`,
      mimeType: "image/gif",
      bytes: 35,
      sortOrder: 0,
      uploadedByUserId: "qa-user",
      createdAt: `${journey.startedOn}T00:10:00.000Z`,
    }],
  }));
  try {
    await page.route("**/api/journeys", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ journeys: historyJourneys }),
    }));
    await page.route("**/api/uploads/assets/*/read-url", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        url: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=",
        expiresAt: "2026-08-30T00:00:00.000Z",
      }),
    }));
    await page.goto(`${origin}/?qaState=living-atlas`, { waitUntil: "domcontentloaded" });
    const chip = page.locator(".mobile-v2__journey-chip");
    await chip.waitFor({ state: "visible" });
    const historyStackDepth = () => page.evaluate(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return Array.isArray(stack) ? stack.length : 0;
    });
    const waitForEmptyHistoryStack = () => page.waitForFunction(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return !Array.isArray(stack) || stack.length === 0;
    });

    // An owner reaches 全部旅程 through the header's 更多 sheet. The sheet is a
    // modal like the picker: it takes focus, inerts the header, owns one
    // history entry and gives focus back to 更多 on Escape, Back or its handle.
    const moreTrigger = page.locator('.mobile-v2__header [data-atlas-more-trigger="true"]');
    const moreSheet = page.locator(".mobile-v2__more-sheet");
    await moreTrigger.click();
    await moreSheet.waitFor({ state: "visible" });
    const moreRootFocused = await moreSheet.evaluate((element) => document.activeElement === element);
    const moreBackgroundInert = await page.locator(".mobile-v2__header").evaluate((element) => element.inert);
    await page.waitForFunction(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return Array.isArray(stack) && stack.length >= 1;
    }, null, { timeout: 2_000 }).catch(() => undefined);
    const moreStackDepth = await historyStackDepth();
    await page.keyboard.press("Escape");
    await moreSheet.waitFor({ state: "detached" });
    await waitForEmptyHistoryStack();
    const moreFocusRestored = await moreTrigger.evaluate((element) => document.activeElement === element);
    await moreTrigger.click();
    await moreSheet.waitFor({ state: "visible" });
    await page.evaluate(() => window.history.back());
    await moreSheet.waitFor({ state: "detached" });
    await waitForEmptyHistoryStack();
    const moreBackFocusRestored = await moreTrigger.evaluate((element) => document.activeElement === element);
    await moreTrigger.click();
    await moreSheet.waitFor({ state: "visible" });
    await moreSheet.locator(".mobile-v2__more-handle").click();
    await moreSheet.waitFor({ state: "detached" });
    await waitForEmptyHistoryStack();
    const moreHandleClosed = await moreSheet.count() === 0;

    // A row closes 更多 and opens its surface in one step: the picker takes over
    // the sheet's history entry rather than stacking a second one, and closing
    // the picker returns focus to 更多.
    const openPickerFromMore = async () => {
      await moreTrigger.click();
      await moreSheet.waitFor({ state: "visible" });
      await moreSheet.locator('[data-atlas-more-action="journeys"]').click();
    };
    await openPickerFromMore();
    const picker = page.locator(".mobile-v2__picker");
    await picker.waitFor({ state: "visible" });
    const pickerReplacedMore = await moreSheet.count() === 0;
    // Give a deferred token write time to land; the depth read below still
    // records the real value, so a missing or stacked entry fails.
    await page.waitForFunction(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return Array.isArray(stack) && stack.length >= 1;
    }, null, { timeout: 2_000 }).catch(() => undefined);
    const pickerStackDepth = await historyStackDepth();
    const pickerRootFocused = await picker.evaluate((element) => document.activeElement === element);
    const pickerCloseBox = await picker.locator(":scope > header button").boundingBox();
    const pickerCloseTouchTarget = pickerCloseBox ? Math.min(pickerCloseBox.width, pickerCloseBox.height) : 0;
    const pickerBackgroundInert = await page.locator(".mobile-v2__header").evaluate((element) => element.inert);
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    await waitForEmptyHistoryStack();
    const pickerCloseStackDepth = await historyStackDepth();
    const pickerFocusRestored = await moreTrigger.evaluate((element) => document.activeElement === element);

    await openPickerFromMore();
    await picker.waitFor({ state: "visible" });
    const journeyButtons = picker.locator("ol li button");
    await journeyButtons.last().click();
    await picker.waitFor({ state: "detached" });
    await page.waitForFunction(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return !Array.isArray(stack) || stack.length === 0;
    });
    const selectedJourneyId = await chip.getAttribute("data-playback-journey");

    await page.getByRole("button", { name: "回放我的星球" }).click();
    await chip.click();
    const sheet = page.locator(".mobile-v2__sheet");
    await sheet.waitFor({ state: "visible" });
    const sheetRootFocused = await sheet.evaluate((element) => document.activeElement === element);
    const sheetBackgroundInert = await page.locator(".mobile-v2__chrome").evaluate((element) => element.inert);
    const pinnedTitleBefore = await sheet.locator("h2").textContent();
    await page.waitForTimeout(1_050);
    const playbackJourneyAfter = await chip.getAttribute("data-playback-journey");
    const pinnedTitleAfter = await sheet.locator("h2").textContent();
    await page.keyboard.press("Tab");
    const sheetTabTrapped = await sheet.evaluate((element) => element.contains(document.activeElement));
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    await page.waitForFunction(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return !Array.isArray(stack) || stack.length === 0;
    });
    const sheetFocusRestored = await chip.evaluate((element) => document.activeElement === element);

    await chip.click();
    await sheet.waitFor({ state: "visible" });
    const retiredMobileMapChrome = await page.evaluate(() => ({
      triggerCount: document.querySelectorAll("[data-mobile-map-trigger]").length,
      dialogCount: document.querySelectorAll(".mobile-v2__real-map").length,
      actionCount: [...document.querySelectorAll(".mobile-v2__sheet button")]
        .filter((button) => button.textContent?.includes("真实地图")).length,
    }));
    const sheetStackDepthBeforeStory = await historyStackDepth();
    await page.waitForFunction(() => {
      const layer = document.querySelector(".mobile-v2__sheet-layer");
      return layer && !layer.hasAttribute("inert") && layer.getAttribute("aria-hidden") !== "true";
    });

    const storyTrigger = sheet.getByRole("button", { name: /打开故事/ });
    await storyTrigger.click();
    const storySurface = page.locator(".journey-story");
    await storySurface.waitFor({ state: "visible" });
    const storyStackDepth = await historyStackDepth();
    const sheetInertUnderStory = await page.locator(".mobile-v2__sheet-layer").evaluate((element) => element.inert);
    const storyMedia = storySurface.locator(storyCurrentMediaSelector).first();
    await storyMedia.waitFor({ state: "visible" });
    await storyMedia.click();
    const fullscreenSurface = page.locator(".journey-story-fullscreen");
    await fullscreenSurface.waitFor({ state: "visible" });
    const fullscreenStackDepth = await historyStackDepth();

    await page.evaluate(() => window.history.back());
    // #204 CFAA: fullscreen keeps a persistent hidden video stage so the exact
    // node can retain user-activation authorization across entry. Back must
    // dismiss the surface semantically, not require its implementation DOM to
    // be detached.
    await fullscreenSurface.waitFor({ state: "hidden" });
    const storyAfterFullscreenBack = await storySurface.isVisible();
    const afterFullscreenBackDepth = await historyStackDepth();

    await page.evaluate(() => window.history.back());
    await storySurface.waitFor({ state: "detached" });
    const sheetAfterStoryBack = await sheet.isVisible();
    const sheetInertAfterStoryBack = await page.locator(".mobile-v2__sheet-layer").evaluate((element) => element.inert);
    const afterStoryBackDepth = await historyStackDepth();

    await page.evaluate(() => window.history.back());
    await sheet.waitFor({ state: "detached" });
    const atlasAfterSheetBack = await page.locator(".living-atlas").isVisible();
    const afterSheetBackDepth = await historyStackDepth();

    // Rebuild the three-layer mobile stack, then cross the responsive boundary.
    // All Startrips-owned sentinels must collapse in one bounded history move
    // without navigating/reloading the underlying Atlas document.
    await chip.click();
    await sheet.waitFor({ state: "visible" });
    await sheet.getByRole("button", { name: /打开故事/ }).click();
    await storySurface.waitFor({ state: "visible" });
    await storyMedia.waitFor({ state: "visible" });
    await storyMedia.click();
    await fullscreenSurface.waitFor({ state: "visible" });
    const breakpointStackDepthBefore = await historyStackDepth();
    const breakpointUrlBefore = page.url();
    await page.evaluate(() => {
      window.__startripsQaHistoryDocumentMarker = "mobile-history-stack";
    });
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForFunction(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return !Array.isArray(stack) || stack.length === 0;
    });
    const breakpointStackDepthAfter = await historyStackDepth();
    const breakpointStayedInDocument = await page.evaluate(() => (
      window.__startripsQaHistoryDocumentMarker === "mobile-history-stack"
    ));
    const breakpointUrlAfter = page.url();

    const interaction = {
      name: "mobile-v2-playback-modal-contract",
      moreRootFocused,
      moreBackgroundInert,
      moreStackDepth,
      moreFocusRestored,
      moreBackFocusRestored,
      moreHandleClosed,
      pickerReplacedMore,
      pickerStackDepth,
      pickerRootFocused,
      pickerCloseTouchTarget,
      pickerBackgroundInert,
      pickerFocusRestored,
      pickerCloseStackDepth,
      selectedJourneyId,
      sheetRootFocused,
      sheetBackgroundInert,
      pinnedTitleBefore,
      pinnedTitleAfter,
      playbackJourneyAfter,
      sheetTabTrapped,
      sheetFocusRestored,
      retiredMobileMapChrome,
      sheetStackDepthBeforeStory,
      storyStackDepth,
      sheetInertUnderStory,
      fullscreenStackDepth,
      storyAfterFullscreenBack,
      afterFullscreenBackDepth,
      sheetAfterStoryBack,
      sheetInertAfterStoryBack,
      afterStoryBackDepth,
      atlasAfterSheetBack,
      afterSheetBackDepth,
      breakpointStackDepthBefore,
      breakpointStackDepthAfter,
      breakpointStayedInDocument,
      breakpointUrlBefore,
      breakpointUrlAfter,
      failed: !moreRootFocused
        || !moreBackgroundInert
        || moreStackDepth !== 1
        || !moreFocusRestored
        || !moreBackFocusRestored
        || !moreHandleClosed
        || !pickerReplacedMore
        || pickerStackDepth !== 1
        || !pickerRootFocused
        || pickerCloseTouchTarget < 44
        || !pickerBackgroundInert
        || !pickerFocusRestored
        || pickerCloseStackDepth !== 0
        || !selectedJourneyId
        || !sheetRootFocused
        || !sheetBackgroundInert
        || pinnedTitleBefore !== pinnedTitleAfter
        || playbackJourneyAfter === selectedJourneyId
        || !sheetTabTrapped
        || !sheetFocusRestored
        || retiredMobileMapChrome.triggerCount !== 0
        || retiredMobileMapChrome.dialogCount !== 0
        || retiredMobileMapChrome.actionCount !== 0
        || sheetStackDepthBeforeStory !== 1
        || storyStackDepth !== 2
        || !sheetInertUnderStory
        || fullscreenStackDepth !== 3
        || !storyAfterFullscreenBack
        || afterFullscreenBackDepth !== 2
        || !sheetAfterStoryBack
        || sheetInertAfterStoryBack
        || afterStoryBackDepth !== 1
        || !atlasAfterSheetBack
        || afterSheetBackDepth !== 0
        || breakpointStackDepthBefore !== 3
        || breakpointStackDepthAfter !== 0
        || !breakpointStayedInDocument
        || breakpointUrlAfter !== breakpointUrlBefore,
    };
    if (interaction.failed) failed = true;
    results.push(interaction);
  } finally {
    await page.close();
  }
}

// The journey sheet's handle is a 36px bar in a 44px box, like the 更多 and
// account handles: its box must stay 44px tall, a tap must close the sheet and
// so must a drag of more than 64px down. A mouse drag would release off the
// handle, so this runs on a touch page, where the pointer is captured.
async function verifyMobileJourneySheetHandle() {
  console.error("[qa-post-login] mobile journey sheet handle");
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    hasTouch: true,
    isMobile: true,
  });
  try {
    await page.route("**/api/journeys", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ journeys }),
    }));
    await page.goto(`${origin}/?qaState=living-atlas`, { waitUntil: "domcontentloaded" });
    const chip = page.locator(".mobile-v2__journey-chip");
    const sheet = page.locator(".mobile-v2__sheet");
    const handle = sheet.locator(".mobile-v2__sheet-handle");
    const stackDepth = () => page.evaluate(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return Array.isArray(stack) ? stack.length : 0;
    });
    const waitForEmptyStack = () => page.waitForFunction(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return !Array.isArray(stack) || stack.length === 0;
    }, null, { timeout: 5_000 });
    const openSheet = async () => {
      await chip.waitFor({ state: "visible" });
      await chip.tap();
      await sheet.waitFor({ state: "visible" });
      await sheet.evaluate((element) => Promise.race([
        Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ]));
    };

    await openSheet();
    const handleBox = await handle.boundingBox();
    await handle.tap();
    await sheet.waitFor({ state: "detached", timeout: 5_000 }).catch(() => undefined);
    const tapClosed = await sheet.count() === 0;
    await waitForEmptyStack();
    const tapStackDepth = await stackDepth();

    await openSheet();
    const box = await handle.boundingBox();
    if (!box) throw new Error("journey sheet handle has no bounds");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const dismissGesture = await page.context().newCDPSession(page);
    await dismissGesture.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await dismissGesture.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + 50 }] });
    await dismissGesture.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + 100 }] });
    await dismissGesture.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await dismissGesture.detach();
    await sheet.waitFor({ state: "detached", timeout: 5_000 }).catch(() => undefined);
    const dragClosed = await sheet.count() === 0;
    await waitForEmptyStack();
    const dragStackDepth = await stackDepth();

    // Two detents: medium (no inner scroll) ⇄ large (thin globe strip, the
    // only scrolling state); swipe down steps large → medium → close, and an
    // accessible toggle expands/collapses without any gesture.
    const swipe = async (dy) => {
      const bounds = await handle.boundingBox();
      if (!bounds) throw new Error("journey sheet handle has no bounds");
      const sx = bounds.x + bounds.width / 2;
      const sy = bounds.y + bounds.height / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: sx, y: sy }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: sx, y: sy + dy / 2 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: sx, y: sy + dy }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const detentState = () => sheet.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return {
        detent: element.getAttribute("data-detent"),
        overflowY: getComputedStyle(element).overflowY,
        top: Math.round(box.top),
        height: Math.round(box.height),
      };
    });
    const waitForDetent = (detent) => page.waitForFunction(
      (value) => document.querySelector(".mobile-v2__sheet")?.getAttribute("data-detent") === value,
      detent,
      { timeout: 5_000 },
    ).then(() => true, () => false);

    // The detent sequence is a separate scenario. Start from a fresh
    // document after checking that the dismissal removed its history entry.
    await page.reload({ waitUntil: "domcontentloaded" });
    await openSheet();
    const cdp = await page.context().newCDPSession(page);
    const medium = await detentState();
    await swipe(-140);
    const expandedBySwipe = await waitForDetent("large");
    const large = await detentState();
    const toggle = sheet.locator(".mobile-v2__sheet-detent-toggle");
    const toggleLabelLarge = await toggle.textContent();
    // Keyboard / assistive path: the toggle is clipped until focused, so drive it by focus + Enter.
    await toggle.focus();
    await page.keyboard.press("Enter");
    const collapsedByToggle = await waitForDetent("medium");
    await toggle.focus();
    await page.keyboard.press("Enter");
    const expandedByToggle = await waitForDetent("large");
    await swipe(110);
    const collapsedBySwipe = await waitForDetent("medium");
    const stillOpenAfterCollapse = await sheet.count() === 1;
    await swipe(110);
    await cdp.detach();
    await sheet.waitFor({ state: "detached", timeout: 5_000 }).catch(() => undefined);
    const closedFromMedium = await sheet.count() === 0;
    await waitForEmptyStack();
    const detentStackDepth = await stackDepth();
    const detents = {
      medium,
      large,
      expandedBySwipe,
      toggleLabelLarge,
      collapsedByToggle,
      expandedByToggle,
      collapsedBySwipe,
      stillOpenAfterCollapse,
      closedFromMedium,
      detentStackDepth,
    };
    const detentsFailed = medium.detent !== "medium"
      || medium.overflowY !== "hidden"
      || !expandedBySwipe
      || large.overflowY !== "auto"
      // Large leaves a thin globe strip: well above medium, but not covering the header area entirely.
      || large.height < medium.height
      || large.height < 844 * 0.75
      || large.top < 60
      || large.top > 140
      || toggleLabelLarge !== "收起旅程详情"
      || !collapsedByToggle
      || !expandedByToggle
      || !collapsedBySwipe
      || !stillOpenAfterCollapse
      || !closedFromMedium
      || detentStackDepth !== 0;

    const result = {
      name: "mobile-v2-journey-sheet-handle",
      detents,
      handleHeight: handleBox ? Math.round(handleBox.height) : null,
      handleWidth: handleBox ? Math.round(handleBox.width) : null,
      tapClosed,
      tapStackDepth,
      dragClosed,
      dragStackDepth,
    };
    result.failed = result.handleHeight === null
      || result.handleHeight < 44
      || !tapClosed
      || tapStackDepth !== 0
      || !dragClosed
      || dragStackDepth !== 0
      || detentsFailed;
    if (result.failed) failed = true;
    results.push(result);
  } finally {
    await page.close();
  }
}

// #250: an expanded mobile Story runs a modal focus trap while React already
// owns `inert` on the parent `.mobile-v2__sheet-layer`. The trap must not claim
// that externally owned flag, because its owner releases it during the very
// commit that tears the trap down — writing a stale `true` back leaves a
// visible Journey detail sheet permanently non-interactive.
async function verifyMobileStoryInertOwnership() {
  console.error("[qa-post-login] mobile expanded-story inert ownership");
  // Normal motion on purpose. Closing an expanded Story runs through
  // runSharedElementMorph's View Transition, and the stale write lands in a
  // passive effect cleanup ordered after that commit, so a reduced-motion page
  // would not exercise the sequence the owner recorded.
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const storyJourneys = journeys.map((journey, index) => ({
    ...journey,
    media: [{
      id: `qa-story-media-${index}`,
      journeyId: journey.id,
      routePointId: null,
      storageDriver: "qa",
      storageKey: `qa/story-media-${index}.gif`,
      fileName: `story-media-${index}.gif`,
      mimeType: "image/gif",
      bytes: 35,
      sortOrder: 0,
      uploadedByUserId: "qa-user",
      createdAt: `${journey.startedOn}T00:10:00.000Z`,
    }],
  }));
  const rounds = [];
  try {
    await page.route("**/api/journeys", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ journeys: storyJourneys }),
    }));
    await page.route("**/api/uploads/assets/*/read-url", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        url: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=",
        expiresAt: "2026-08-30T00:00:00.000Z",
      }),
    }));
    await page.goto(`${origin}/?qaState=living-atlas`, { waitUntil: "domcontentloaded" });
    const chip = page.locator(".mobile-v2__journey-chip");
    await chip.waitFor({ state: "visible" });

    const sheet = page.locator(".mobile-v2__sheet");
    const storySurface = page.locator(".journey-story");
    const readSheetLayer = () => page.evaluate(() => {
      const layer = document.querySelector(".mobile-v2__sheet-layer");
      if (!layer) return null;
      return {
        inert: layer.hasAttribute("inert"),
        ariaHidden: layer.getAttribute("aria-hidden"),
      };
    });
    const surfaceStackDepth = () => page.evaluate(() => {
      const stack = window.history.state?.__startripsMobileSurfaceStack;
      return Array.isArray(stack) ? stack.length : 0;
    });
    const presentationIs = (presentation) => page.waitForFunction(
      (expected) => document.querySelector(".journey-story")?.getAttribute("data-mobile-presentation") === expected,
      presentation,
      { timeout: 8_000 },
    );

    const runRound = async (label, closeVia) => {
      const round = { label, closeVia };
      try {
        await chip.click();
        await sheet.waitFor({ state: "visible" });
        await sheet.getByRole("button", { name: /打开故事/ }).click();
        await storySurface.waitFor({ state: "visible" });
        await presentationIs("in-context");

        const sheetHandle = storySurface.locator(".journey-story__sheet-handle");
        round.expandControlLabel = await sheetHandle.getAttribute("aria-label");
        await sheetHandle.click();
        await presentationIs("expanded");
        round.underExpandedStory = await readSheetLayer();
        round.expandedStackDepth = await surfaceStackDepth();

        if (closeVia === "browser-back") {
          // `story-expanded` is its own mobile history layer, so the first Back
          // collapses the Story rather than closing it. React still owns the
          // parent flag while any Story is open, so it must stay inert here.
          await page.evaluate(() => window.history.back());
          await presentationIs("in-context");
          round.underCollapsedStory = await readSheetLayer();
          await page.evaluate(() => window.history.back());
        } else {
          await storySurface.locator(".journey-story__close").click({ timeout: 6_000 });
        }
        await storySurface.waitFor({ state: "detached" });
        // The stale write happens in the trap's passive cleanup, i.e. after the
        // commit that dropped the attribute. Let that cleanup land before
        // reading, so a pass cannot come from reading too early.
        await page.waitForTimeout(600);
        round.afterClose = await readSheetLayer();
        round.sheetVisibleAfterClose = await sheet.isVisible();

        // First tap, not a retry: an inert layer swallows a pointer silently.
        // The retired standalone map is no longer available as that witness, so
        // reuse the sheet's primary Story action and prove the same parent-layer
        // ownership release without reviving renderer-mode chrome.
        round.retiredMobileMapChrome = await page.evaluate(() => ({
          triggerCount: document.querySelectorAll("[data-mobile-map-trigger]").length,
          dialogCount: document.querySelectorAll(".mobile-v2__real-map").length,
          actionCount: [...document.querySelectorAll(".mobile-v2__sheet button")]
            .filter((button) => button.textContent?.includes("真实地图")).length,
        }));
        await sheet.getByRole("button", { name: /打开故事/ }).click({ timeout: 6_000 });
        await storySurface.waitFor({ state: "visible", timeout: 8_000 });
        round.storyOpenedOnFirstClick = true;
        await storySurface.locator(".journey-story__close").click({ timeout: 6_000 });
        await storySurface.waitFor({ state: "detached" });
        await page.waitForFunction(() => {
          const stack = window.history.state?.__startripsMobileSurfaceStack;
          return Array.isArray(stack) && stack.length === 1;
        });
        round.firstClickStoryCloseStackDepth = await surfaceStackDepth();
        await page.waitForTimeout(400);

        await sheet.getByRole("button", { name: /打开故事/ }).click({ timeout: 6_000 });
        await storySurface.waitFor({ state: "visible", timeout: 8_000 });
        round.storyReopenable = true;
        await storySurface.locator(".journey-story__close").click({ timeout: 6_000 });
        await storySurface.waitFor({ state: "detached" });
        await page.waitForTimeout(400);
        round.afterReopenRoundTrip = await readSheetLayer();

        await page.keyboard.press("Escape");
        await sheet.waitFor({ state: "detached" });
        await page.waitForFunction(() => {
          const stack = window.history.state?.__startripsMobileSurfaceStack;
          return !Array.isArray(stack) || stack.length === 0;
        });
        round.residualStackDepth = await surfaceStackDepth();
      } catch (error) {
        round.error = error instanceof Error ? error.stack ?? error.message : String(error);
      }
      const notInert = (state) => Boolean(state) && state.inert === false && state.ariaHidden !== "true";
      round.failed = Boolean(round.error)
        || round.expandControlLabel !== "展开旅程故事"
        || round.underExpandedStory?.inert !== true
        || (closeVia === "browser-back" && round.underCollapsedStory?.inert !== true)
        || !notInert(round.afterClose)
        || !round.sheetVisibleAfterClose
        || round.retiredMobileMapChrome?.triggerCount !== 0
        || round.retiredMobileMapChrome?.dialogCount !== 0
        || round.retiredMobileMapChrome?.actionCount !== 0
        || round.storyOpenedOnFirstClick !== true
        || round.firstClickStoryCloseStackDepth !== 1
        || round.storyReopenable !== true
        || !notInert(round.afterReopenRoundTrip)
        || round.residualStackDepth !== 0;
      return round;
    };

    rounds.push(await runRound("expanded-close-control", "close-control"));
    rounds.push(await runRound("expanded-browser-back", "browser-back"));
    rounds.push(await runRound("expanded-close-control-repeat", "close-control"));

    const interaction = {
      name: "mobile-expanded-story-inert-ownership",
      rounds,
      pageErrors,
      failed: rounds.some((round) => round.failed) || pageErrors.length > 0,
    };
    if (interaction.failed) failed = true;
    results.push(interaction);
  } finally {
    await page.close();
  }
}

// #375: on compact mobile the Composer is one task at a time, so media
// organisation and the precise-location controls are reached through their
// approved entry instead of sitting on the primary surface. The assertions
// below are unchanged; only the navigation to them is.
async function openComposerTask(page, task) {
  // DOMContentLoaded can precede the async QA entry's first React commit.
  // Both layouts enter the same focused task through its real control.
  const composer = page.locator(".journey-composer");
  await composer.waitFor({ state: "visible" });
  const entry = page.locator(`[data-composer-task-entry="${task}"]`);
  if (await page.locator(`[data-composer-task="${task}"]`).count()) return;
  await leaveComposerTask(page);
  if (!(await entry.count())) {
    const more = page.locator(".journey-composer__task-more");
    await more.click();
  }
  await entry.click();
  await page.locator(`[data-composer-task="${task}"]`).waitFor({ state: "visible" });
}

async function leaveComposerTask(page) {
  const back = page.locator("[data-composer-task-back]");
  if (await back.count()) {
    await back.click();
    await page.locator('[data-composer-task="primary"]').waitFor({ state: "visible" });
  }
}

// #448: `useCompactMobileLayout()` resolves the compact-mobile media query
// through a matchMedia change listener, so `.journey-composer[data-mobile-layout]`
// -- and with it the desktop media action groups, which render from the same
// boolean -- only describe a new viewport once React has committed. Reading the
// DOM straight after `setViewportSize` can therefore measure the previous
// layout. Wait on that layout-owned attribute rather than on elapsed time, and
// return the transition so the sample records which direction it exercised.
async function switchComposerViewport(page, { width, height, compact }) {
  const from = page.viewportSize() ?? { width: 0, height: 0 };
  const fromCompact = await page.evaluate(() => (
    document.querySelector(".journey-composer")?.getAttribute("data-mobile-layout") === "true"
  ));
  await page.setViewportSize({ width, height });
  await page.waitForFunction((expected) => {
    const composer = document.querySelector(".journey-composer");
    if (!composer) return false;
    return (composer.getAttribute("data-mobile-layout") === "true") === expected;
  }, compact, { timeout: 8_000 });
  return {
    from: `${from.width}x${from.height}`,
    to: `${width}x${height}`,
    fromCompact,
    toCompact: compact,
    crossedLayout: fromCompact !== compact,
  };
}

function readComposerMobileMetrics(page) {
  return page.evaluate(() => ({
    cards: document.querySelectorAll(".journey-media-mobile-card").length,
    manageButtons: document.querySelectorAll(".journey-media-mobile-card__menu").length,
    assignmentButtons: document.querySelectorAll(".journey-media-mobile-card__assignment").length,
    desktopActionGroups: document.querySelectorAll(".journey-media-fields__actions").length,
  }));
}

async function verifyComposerMediaActions() {
  console.error("[qa-post-login] composer media actions");
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  try {
    await page.goto(`${origin}/?qaState=journey-composer&qaMode=edit`, { waitUntil: "domcontentloaded" });
    await openComposerTask(page, "media");
    const fileInput = page.locator(".journey-media-picker input[type=file]");
    await fileInput.setInputFiles([
      { name: "very-long-summer-memory-one.jpg", mimeType: "image/jpeg", buffer: Buffer.from("a") },
      { name: "night-train-window-two.png", mimeType: "image/png", buffer: Buffer.from("b") },
    ]);

    for (const [label, width, height, mobile] of [
      ["compact", 320, 800, true],
      ["mobile", 390, 844, true],
      ["tablet", 768, 1024, false],
      ["desktop", 1280, 800, false],
    ]) {
      const transition = await switchComposerViewport(page, { width, height, compact: mobile });
      if (mobile) {
        await openComposerTask(page, "media");
        const mobileMetrics = await readComposerMobileMetrics(page);
        record(`composer-${label}-media-actions`, await scanButtons(page, ".journey-composer", ".journey-composer__editor"), {
          transition,
          mobileMetrics,
          failed: mobileMetrics.cards !== 2
            || mobileMetrics.manageButtons !== 2
            || mobileMetrics.assignmentButtons !== 2
            || mobileMetrics.desktopActionGroups !== 0,
        });
        continue;
      }

      const actionMetrics = await page.evaluate(() => (
        [...document.querySelectorAll(".journey-media-fields__actions")].map((group) => (
          [...group.querySelectorAll("button")].map((button) => {
            const rect = button.getBoundingClientRect();
            return {
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              ariaLabel: button.getAttribute("aria-label"),
              tooltip: button.getAttribute("data-tooltip"),
              visibleText: button.textContent?.trim() ?? "",
            };
          })
        ))
      ));
      const invalidActions = actionMetrics.length !== 2 || actionMetrics.some((group) => {
        if (group.length !== 3) return true;
        if (group.some((button) => button.width < 39 || button.height < 39)) return true;
        return group.some((button) => !button.ariaLabel || !button.tooltip || button.visibleText !== "");
      });
      record(`composer-${label}-media-actions`, await scanButtons(page, ".journey-composer", ".journey-composer__editor"), {
        transition,
        actionMetrics,
        failed: invalidActions || (label === "tablet" && !transition.crossedLayout),
      });
    }

    // #448: the loop ends at desktop, so returning to 390x844 is the
    // tablet/desktop -> mobile half of the coverage. Record it as its own
    // sample, so both directions of the transition are distinguishable.
    const returnTransition = await switchComposerViewport(page, { width: 390, height: 844, compact: true });
    await openComposerTask(page, "media");
    const returnMetrics = await readComposerMobileMetrics(page);
    record("composer-desktop-to-mobile-media-actions", await scanButtons(page, ".journey-composer", ".journey-composer__editor"), {
      transition: returnTransition,
      mobileMetrics: returnMetrics,
      failed: !returnTransition.crossedLayout
        || returnMetrics.cards !== 2
        || returnMetrics.manageButtons !== 2
        || returnMetrics.assignmentButtons !== 2
        || returnMetrics.desktopActionGroups !== 0,
    });
    const firstManageTrigger = page.locator(".journey-media-mobile-card__menu").first();
    const assertNestedSheetFocus = async (openSheet, selector, label) => {
      await openSheet();
      const sheet = page.locator(selector);
      await sheet.waitFor({ state: "visible" });
      const initialFocusInside = await sheet.evaluate((root) => root.contains(document.activeElement));
      let tabStayedInside = initialFocusInside;
      for (let index = 0; index < 6; index += 1) {
        await page.keyboard.press("Tab");
        tabStayedInside = tabStayedInside && await sheet.evaluate((root) => root.contains(document.activeElement));
      }
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      const focusRestored = await firstManageTrigger.evaluate((button) => document.activeElement === button);
      const result = { name: label, initialFocusInside, tabStayedInside, focusRestored, failed: !initialFocusInside || !tabStayedInside || !focusRestored };
      results.push(result);
      if (result.failed) failed = true;
    };
    await assertNestedSheetFocus(
      () => firstManageTrigger.click(),
      ".journey-media-mobile-sheet:not(.is-assignment):not(.is-confirming)",
      "composer-mobile-management-focus",
    );
    await assertNestedSheetFocus(
      async () => {
        await firstManageTrigger.click();
        await page.getByRole("button", { name: "调整归属" }).click();
      },
      ".journey-media-mobile-sheet.is-assignment",
      "composer-mobile-assignment-focus",
    );
    await assertNestedSheetFocus(
      async () => {
        await firstManageTrigger.click();
        await page.getByRole("button", { name: "移除媒体" }).click();
      },
      ".journey-media-mobile-sheet.is-confirming",
      "composer-mobile-confirm-focus",
    );

    await page.setViewportSize({ width: 1280, height: 800 });
    const tooltipAction = page.locator(".journey-media-fields__actions .icon-action-button:not(:disabled)").first();
    await tooltipAction.scrollIntoViewIfNeeded();
    await tooltipAction.hover();
    await page.waitForFunction(() => {
      const button = document.querySelector(".journey-media-fields__actions .icon-action-button:not(:disabled)");
      return button && Number(getComputedStyle(button, "::after").opacity) >= 0.9;
    });
    const hoverTooltip = await tooltipAction.evaluate((button) => ({
      opacity: Number(getComputedStyle(button, "::after").opacity),
      content: getComputedStyle(button, "::after").content,
    }));
    await tooltipAction.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => {
      const button = document.querySelector(".journey-media-fields__actions .icon-action-button:not(:disabled)");
      return button === document.activeElement
        && button.matches(":focus-visible")
        && Number(getComputedStyle(button, "::after").opacity) >= 0.9;
    });
    const focusTooltip = await tooltipAction.evaluate((button) => ({
      focused: document.activeElement === button,
      focusVisible: button.matches(":focus-visible"),
      opacity: Number(getComputedStyle(button, "::after").opacity),
      content: getComputedStyle(button, "::after").content,
    }));
    const tooltipFailed = hoverTooltip.opacity < 0.9
      || !hoverTooltip.content.includes("移除媒体")
      || !focusTooltip.focused
      || !focusTooltip.focusVisible
      || focusTooltip.opacity < 0.9
      || !focusTooltip.content.includes("移除媒体");
    results.push({
      name: "composer-icon-action-tooltip-hover-focus",
      hoverTooltip,
      focusTooltip,
      failed: tooltipFailed,
    });
    if (tooltipFailed) failed = true;

    for (const [label, width, height] of [
      ["compact", 320, 800],
      ["mobile-small", 360, 800],
      ["mobile", 390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await openComposerTask(page, "location");
      const trigger = page.getByRole("button", { name: /直接在地球上取点/ });
      await trigger.click();
      const cancel = page.locator(".journey-globe-pick-hint button");
      await cancel.waitFor({ state: "visible" });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

      const pickMetrics = await page.evaluate(() => {
        const composer = document.querySelector(".journey-composer");
        const globe = document.querySelector(".living-atlas__globe");
        const cancelButton = document.querySelector(".journey-globe-pick-hint button");
        const hint = document.querySelector(".journey-globe-pick-hint");
        const cancelRect = cancelButton?.getBoundingClientRect();
        const hintRect = hint?.getBoundingClientRect();
        return {
          activeLabel: document.activeElement?.textContent?.trim() ?? null,
          activeInsideComposer: Boolean(composer?.contains(document.activeElement)),
          globeInert: globe instanceof HTMLElement ? globe.inert : null,
          bodyOverflow: document.body.style.overflow,
          composerVisibility: composer ? getComputedStyle(composer).visibility : null,
          cancelButton: cancelRect ? {
            width: Math.round(cancelRect.width),
            height: Math.round(cancelRect.height),
          } : null,
          hint: hintRect ? {
            x: Math.round(hintRect.x),
            y: Math.round(hintRect.y),
            right: Math.round(hintRect.right),
            bottom: Math.round(hintRect.bottom),
          } : null,
          overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth),
          overflowY: Math.max(0, document.documentElement.scrollHeight - innerHeight),
        };
      });

      await page.keyboard.press("Tab");
      const tabEscapedHiddenComposer = await page.evaluate(() => {
        const composer = document.querySelector(".journey-composer");
        return !composer?.contains(document.activeElement);
      });
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".journey-composer-backdrop")?.classList.contains("is-globe-picking"));
      await page.waitForFunction(
        () => document.activeElement?.classList.contains("journey-globe-pick-button") ?? false,
        null,
        { timeout: 1000, polling: 25 },
      );
      const restored = await page.evaluate(() => {
        const composer = document.querySelector(".journey-composer");
        const globe = document.querySelector(".living-atlas__globe");
        const active = document.activeElement;
        return {
          activeText: active?.textContent?.trim() ?? null,
          activeIsTrigger: active?.classList.contains("journey-globe-pick-button") ?? false,
          globeInert: globe instanceof HTMLElement ? globe.inert : null,
          bodyOverflow: document.body.style.overflow,
          composerVisibility: composer ? getComputedStyle(composer).visibility : null,
        };
      });

      const pickFailed = pickMetrics.globeInert !== false
        || pickMetrics.bodyOverflow !== "hidden"
        || pickMetrics.composerVisibility !== "hidden"
        || pickMetrics.activeInsideComposer
        || !String(pickMetrics.activeLabel).includes("取消")
        || !pickMetrics.cancelButton
        || pickMetrics.cancelButton.width < 43
        || pickMetrics.cancelButton.height < 43
        || !pickMetrics.hint
        || pickMetrics.hint.x < 0
        || pickMetrics.hint.right > width
        || pickMetrics.hint.bottom > height
        || pickMetrics.overflowX > 0
        || pickMetrics.overflowY > 0
        || !tabEscapedHiddenComposer
        || !restored.activeIsTrigger
        || restored.globeInert !== true
        || restored.bodyOverflow !== "hidden"
        || restored.composerVisibility !== "visible";
      record(`composer-${label}-globe-pick-focus`, {
        items: [],
        overflowX: pickMetrics.overflowX,
        overflowY: pickMetrics.overflowY,
      }, {
        pickMetrics,
        tabEscapedHiddenComposer,
        restored,
        failed: pickFailed,
      });
      await leaveComposerTask(page);
    }

    // The Composer now refuses to drop an authoring session on a bare close.
    // This flow has attached media and picked a globe point, so the first close
    // must raise the discard guard and leave the surface mounted — and the
    // guard must own initial focus on 继续编辑, never on the destructive control,
    // matching the convention both Journey Story confirmations already use.
    await page.getByRole("button", { name: "关闭旅程编辑器" }).click();
    const discardGuard = page.locator(".journey-composer__discard-guard");
    await discardGuard.waitFor({ state: "visible" });
    const guardHeld = {
      role: await discardGuard.getAttribute("role"),
      composerStillMounted: await page.locator(".journey-composer").isVisible(),
      initialFocus: await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ""),
    };
    results.push({
      name: "composer-discard-guard-holds-close",
      ...guardHeld,
      failed: guardHeld.role !== "alertdialog"
        || !guardHeld.composerStillMounted
        || guardHeld.initialFocus !== "继续编辑",
    });
    if (results.at(-1).failed) failed = true;
    await page.locator("[data-composer-discard-confirm]").click();
    await page.locator(".journey-composer").waitFor({ state: "detached" });

    // Review P2 regression: normal modal close must restore the opener only
    // after the atlas siblings have been released from inert. The preview's
    // reopen button is an atlas sibling, so the old cleanup order reproduced
    // Chromium dropping focus to <body>. The reopened Composer is clean, so this
    // close is the unguarded path.
    const reopen = page.locator("[data-qa-composer-reopen]");
    await reopen.focus();
    await reopen.click();
    await page.locator(".journey-composer").waitFor({ state: "visible" });
    await page.getByRole("button", { name: "关闭旅程编辑器" }).click();
    await page.locator(".journey-composer").waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.hasAttribute("data-qa-composer-reopen") ?? false);
    const modalCloseFocus = await page.evaluate(() => {
      const reopenButton = document.querySelector("[data-qa-composer-reopen]");
      return {
        activeIsReopen: document.activeElement === reopenButton,
        reopenInert: reopenButton instanceof HTMLElement ? Boolean(reopenButton.closest("[inert]")) : null,
        bodyOverflow: document.body.style.overflow,
      };
    });
    results.push({
      name: "composer-normal-close-focus-restoration",
      ...modalCloseFocus,
      failed: !modalCloseFocus.activeIsReopen
        || modalCloseFocus.reopenInert !== false
        || modalCloseFocus.bodyOverflow !== "",
    });
    if (results.at(-1).failed) failed = true;
  } finally {
    await page.close();
  }
}

async function verifyComposerGlobeRoundTrip() {
  console.error("[qa-post-login] app globe success round-trip");
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  let reverseMode = "success";
  let reverseRequestCount = 0;
  let firstReverseStarted = null;
  let releaseFirstReverse = null;

  function deferred() {
    let resolve;
    const promise = new Promise((next) => { resolve = next; });
    return { promise, resolve };
  }

  function resetReverse(mode) {
    reverseMode = mode;
    reverseRequestCount = 0;
    firstReverseStarted = deferred();
    releaseFirstReverse = deferred();
  }

  const reversePayload = (label, provider) => ({
    result: label ? {
      id: `qa:${label}`,
      label,
      context: "QA reverse geocode",
      countryCode: "QA",
      latitude: 37.76942,
      longitude: -122.48621,
    } : null,
    attribution: provider ? { label: provider, url: "https://example.com/qa-geocode" } : null,
  });

  await page.route("**/api/journeys", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ journeys }),
  }));
  await page.route("**/api/locations/reverse?*", async (route) => {
    reverseRequestCount += 1;
    const requestNumber = reverseRequestCount;
    if (reverseMode === "failure") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "QA_REVERSE_UNAVAILABLE", message: "reverse unavailable" }),
      });
      return;
    }
    if (reverseMode === "empty") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(reversePayload(null, null)),
      });
      return;
    }
    if ((reverseMode === "stale" || reverseMode === "pending-delete") && requestNumber === 1) {
      firstReverseStarted?.resolve();
      await releaseFirstReverse?.promise;
      const label = reverseMode === "stale" ? "OLD QA PLACE" : "DELETED QA PLACE";
      const provider = reverseMode === "stale" ? "OLD QA PROVIDER" : "DELETED QA PROVIDER";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(reversePayload(label, provider)),
      });
      return;
    }
    const label = reverseMode === "stale" ? "NEW QA PLACE" : "QA PICKED PLACE";
    const provider = reverseMode === "stale" ? "NEW QA PROVIDER" : "QA GEO PROVIDER";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(reversePayload(label, provider)),
    });
  });

  const routeItems = () => page.locator(".journey-route-draft > li:not(.is-empty)");
  const readPreview = () => page.locator("[data-qa-app-route-preview]").evaluate((element) => {
    const raw = element.getAttribute("data-route-points") ?? "[]";
    return JSON.parse(raw);
  });
  const settleRender = () => page.evaluate(() => new Promise((resolve) => (
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  )));
  const openFreshComposer = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${origin}/?qaState=living-atlas`, { waitUntil: "domcontentloaded" });
    await page.locator(width <= 760 ? ".mobile-v2__journey-chip" : ".living-atlas__active").waitFor({ state: "visible" });
    const focusExitHitTest = await page.evaluate((mobile) => {
      const exit = document.querySelector(".living-atlas__globe-focus-exit");
      const create = document.querySelector(".living-atlas__create")
        ?? document.querySelector('.mobile-v2__header button[aria-label="记录新旅程"]');
      if (!(create instanceof HTMLElement)) return null;
      const rect = create.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (mobile) {
        return {
          mobile: true,
          exitExists: exit instanceof HTMLElement,
          hitInsideCreate: Boolean(hit && create.contains(hit)),
        };
      }
      if (!(exit instanceof HTMLElement)) return null;
      return {
        mobile: false,
        exitExists: true,
        exitAriaHidden: exit.getAttribute("aria-hidden"),
        exitTabIndex: exit.tabIndex,
        exitPointerEvents: getComputedStyle(exit).pointerEvents,
        hitIsExit: hit === exit || exit.contains(hit),
        hitInsideCreate: Boolean(hit && create.contains(hit)),
      };
    }, width <= 760);
    const invalidFocusExit = !focusExitHitTest
      || (focusExitHitTest.mobile
        ? focusExitHitTest.exitExists || !focusExitHitTest.hitInsideCreate
        : !focusExitHitTest.exitExists
          || focusExitHitTest.exitAriaHidden !== "true"
          || focusExitHitTest.exitTabIndex !== -1
          || focusExitHitTest.exitPointerEvents !== "none"
          || focusExitHitTest.hitIsExit
          || !focusExitHitTest.hitInsideCreate);
    if (invalidFocusExit) {
      throw new Error(`globe-focus exit contract failed: ${JSON.stringify(focusExitHitTest)}`);
    }
    await page.getByRole("button", { name: /记录(?:新)?旅程/ }).click();
    await page.locator(".journey-composer").waitFor({ state: "visible" });
    await page.locator("[data-qa-app-route-preview]").waitFor({ state: "attached" });
  };
  const completePick = async () => {
    // #375: the Route Point list and the globe pick now live on different
    // Composer surfaces on compact mobile, so the list is read on the primary
    // surface and the pick is entered from Location details.
    const scrollBefore = await page.locator(".journey-composer__editor").evaluate((element) => element.scrollTop);
    const countBefore = await routeItems().count();
    await openComposerTask(page, "location");
    const trigger = page.getByRole("button", { name: /直接在地球上取点/ });
    await trigger.scrollIntoViewIfNeeded();
    await settleRender();
    await trigger.click();
    await page.locator(".journey-globe-pick-hint").waitFor({ state: "visible" });
    // This waits on the actual LivingAtlasApp handoff: startGlobePick flips
    // globePickActive, releases the globe from inert, and supplies
    // completeGlobePick as the globe component's onGlobePointPick callback.
    await page.waitForFunction(() => {
      const root = document.querySelector(".living-atlas");
      const composer = document.querySelector(".journey-composer");
      const globeButton = document.querySelector("[data-qa-app-globe-point-pick]");
      return root?.classList.contains("is-globe-picking")
        && composer
        && getComputedStyle(composer).visibility === "hidden"
        && globeButton instanceof HTMLButtonElement
        && !globeButton.disabled
        && !globeButton.closest("[inert]");
    });
    const picking = await page.evaluate(() => {
      const root = document.querySelector(".living-atlas");
      const composer = document.querySelector(".journey-composer");
      const globeButton = document.querySelector("[data-qa-app-globe-point-pick]");
      return {
        appPickActive: root?.classList.contains("is-globe-picking") ?? false,
        composerVisibility: composer ? getComputedStyle(composer).visibility : null,
        bodyOverflow: document.body.style.overflow,
        globeButtonInert: globeButton instanceof HTMLElement ? Boolean(globeButton.closest("[inert]")) : null,
        globeButtonDisabled: globeButton instanceof HTMLButtonElement ? globeButton.disabled : null,
      };
    });
    // The QA globe stands in for WebGL hit-testing; dispatch its React click
    // directly so unrelated atlas chrome cannot intercept the synthetic pointer.
    // The button still calls the onGlobePointPick prop supplied by LivingAtlasApp.
    await page.locator("[data-qa-app-globe-point-pick]").evaluate((button) => button.click());
    await page.waitForFunction(() => {
      const root = document.querySelector(".living-atlas");
      const composer = document.querySelector(".journey-composer");
      return !root?.classList.contains("is-globe-picking")
        && composer
        && getComputedStyle(composer).visibility === "visible"
        && (document.activeElement?.classList.contains("journey-globe-pick-button") ?? false);
    });
    // ST-043's focus restore returns to the pick trigger, which lives in the
    // task the pick was started from, so this is read before leaving it.
    const returned = await page.evaluate(() => ({
      appPickActive: document.querySelector(".living-atlas")?.classList.contains("is-globe-picking") ?? false,
      bodyOverflow: document.body.style.overflow,
      composerVisibility: getComputedStyle(document.querySelector(".journey-composer")).visibility,
      activeIsTrigger: document.activeElement?.classList.contains("journey-globe-pick-button") ?? false,
      overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      overflowY: Math.max(0, document.documentElement.scrollHeight - innerHeight),
    }));
    await leaveComposerTask(page);
    await page.waitForFunction((expected) => (
      document.querySelectorAll(".journey-route-draft > li:not(.is-empty)").length === expected
    ), countBefore + 1);
    await page.waitForFunction((expected) => {
      const output = document.querySelector("[data-qa-app-route-preview]");
      const points = JSON.parse(output?.getAttribute("data-route-points") ?? "[]");
      return points.length === expected;
    }, countBefore + 1);
    const scrollAfter = await page.locator(".journey-composer__editor").evaluate((element) => element.scrollTop);
    const preview = await readPreview();
    const lastPoint = preview.at(-1) ?? null;
    return { countBefore, scrollBefore, scrollAfter, picking, preview, lastPoint, returned };
  };

  try {
    for (const [label, width, height] of [
      ["compact", 320, 800],
      ["mobile-small", 360, 800],
      ["mobile", 390, 844],
    ]) {
      resetReverse("success");
      await openFreshComposer(width, height);
      const roundTrip = await completePick();
      await page.getByText("已根据坐标识别为「QA PICKED PLACE」，可继续修改。").waitFor({ state: "visible" });
      const routeCountAfter = await routeItems().count();
      const lastRoutePoint = routeItems().last();
      const labelValue = await lastRoutePoint.locator(".journey-route-draft__summary strong").textContent();
      const latitude = await lastRoutePoint.getAttribute("data-route-point-latitude");
      const longitude = await lastRoutePoint.getAttribute("data-route-point-longitude");
      const coordinateText = `${Number(latitude).toFixed(6)}, ${Number(longitude).toFixed(6)}`;
      const successFailed = !roundTrip.picking.appPickActive
        || roundTrip.picking.composerVisibility !== "hidden"
        || roundTrip.picking.bodyOverflow !== "hidden"
        || roundTrip.picking.globeButtonInert !== false
        || roundTrip.picking.globeButtonDisabled !== false
        || roundTrip.returned.appPickActive
        || routeCountAfter !== roundTrip.countBefore + 1
        || Math.abs(roundTrip.scrollAfter - roundTrip.scrollBefore) > 2
        || !roundTrip.returned.activeIsTrigger
        || roundTrip.returned.bodyOverflow !== "hidden"
        || roundTrip.returned.composerVisibility !== "visible"
        || roundTrip.returned.overflowX > 0
        || roundTrip.returned.overflowY > 0
        || Math.abs((roundTrip.lastPoint?.lat ?? 0) - 37.76942) > 0.000001
        || Math.abs((roundTrip.lastPoint?.lon ?? 0) - (-122.48621)) > 0.000001
        || roundTrip.lastPoint?.isStop !== true
        || labelValue !== "QA PICKED PLACE"
        || !String(coordinateText).includes("37.769420, -122.486210");
      results.push({
        name: `app-${label}-globe-pick-success-roundtrip`,
        ...roundTrip,
        routeCountAfter,
        labelValue,
        coordinateText,
        failed: successFailed,
      });
      if (successFailed) failed = true;
    }

    // #255: the real desktop Atlas chrome must stay inert for the entire globe
    // pick. The synthetic composer-only fixture cannot see these siblings, so
    // drive the live LivingAtlasApp at a desktop viewport and grade the actual
    // header, rail and active Journey card before and after suspension.
    resetReverse("success");
    await openFreshComposer(1280, 800);
    await openComposerTask(page, "location");
    const desktopPickTrigger = page.getByRole("button", { name: /直接在地球上取点/ });
    await desktopPickTrigger.scrollIntoViewIfNeeded();
    await settleRender();
    await desktopPickTrigger.click();
    await page.locator(".journey-globe-pick-hint").waitFor({ state: "visible" });
    await page.waitForFunction(() => (
      document.querySelector(".living-atlas")?.classList.contains("is-globe-picking")
      && getComputedStyle(document.querySelector(".journey-composer")).visibility === "hidden"
    ));
    const desktopChromeDuringPick = await page.evaluate(() => {
      const inert = (selector) => {
        const element = document.querySelector(selector);
        return element instanceof HTMLElement ? element.inert : null;
      };
      return {
        header: inert(".living-atlas__header"),
        rail: inert(".living-atlas__journey-rail"),
        active: inert(".living-atlas__active"),
      };
    });
    const desktopOwnershipFailed = desktopChromeDuringPick.header !== true
      || desktopChromeDuringPick.rail !== true
      || desktopChromeDuringPick.active !== true;
    const desktopOwnershipResult = {
      name: "app-desktop-globe-pick-chrome-inert",
      desktopChromeDuringPick,
      failed: desktopOwnershipFailed,
    };
    results.push(desktopOwnershipResult);
    // #255 review evidence must survive a later cancel/close failure. Emit the
    // active-pick measurement now rather than relying on the aggregate JSON
    // printed only after the whole post-login suite completes.
    console.error(`[qa-post-login] ${JSON.stringify(desktopOwnershipResult)}`);
    if (desktopOwnershipFailed) failed = true;

    let desktopReleaseResult;
    try {
      await page.locator(".journey-globe-pick-hint button").click();
      await page.waitForFunction(() => (
        !document.querySelector(".living-atlas")?.classList.contains("is-globe-picking")
        && getComputedStyle(document.querySelector(".journey-composer")).visibility === "visible"
      ));
      await page.getByRole("button", { name: /关闭(?:旅程编辑器|创建器)/ }).click();
      await page.locator(".journey-composer").waitFor({ state: "detached" });

      const desktopChromeAfterClose = await page.evaluate(() => {
        const inert = (selector) => {
          const element = document.querySelector(selector);
          return element instanceof HTMLElement ? element.inert : null;
        };
        return {
          header: inert(".living-atlas__header"),
          rail: inert(".living-atlas__journey-rail"),
          active: inert(".living-atlas__active"),
        };
      });
      const earthNav = page.getByRole("button", { name: "地球", exact: true });
      await earthNav.evaluate((button) => {
        button.dataset.qaClickProbe = "armed";
        button.addEventListener("click", () => {
          button.dataset.qaClickProbe = "clicked";
        }, { once: true });
      });
      await earthNav.click();
      const headerNavClicked = await earthNav.evaluate((button) => button.dataset.qaClickProbe === "clicked");
      desktopReleaseResult = {
        name: "app-desktop-globe-pick-chrome-release",
        desktopChromeAfterClose,
        headerNavClicked,
        failed: desktopChromeAfterClose.header !== false
          || desktopChromeAfterClose.rail !== false
          || desktopChromeAfterClose.active !== false
          || !headerNavClicked,
      };
    } catch (error) {
      desktopReleaseResult = {
        name: "app-desktop-globe-pick-chrome-release",
        failed: true,
        error: error instanceof Error ? error.stack ?? error.message : String(error),
      };
    }
    results.push(desktopReleaseResult);
    console.error(`[qa-post-login] ${JSON.stringify(desktopReleaseResult)}`);
    if (desktopReleaseResult.failed) {
      failed = true;
      return;
    }

    for (const mode of ["empty", "failure"]) {
      resetReverse(mode);
      await openFreshComposer(390, 844);
      const roundTrip = await completePick();
      const expectedMessage = mode === "empty"
        ? "已从地球添加地点，未识别到对应名称；可手动补充。"
        : "已从地球添加地点；坐标识别暂不可用，可手动补充名称。";
      await page.getByText(expectedMessage).waitFor({ state: "visible" });
      const lastRoutePoint = routeItems().last();
      const lastSummary = lastRoutePoint.locator(".journey-route-draft__summary");
      if (await lastSummary.getAttribute("aria-expanded") !== "true") await lastSummary.click();
      // #375 added a contextual media upload to the expanded record, so the name
      // field is addressed explicitly rather than as "the only input".
      const lastInput = lastRoutePoint.locator('.journey-route-draft__expanded [data-route-point-label-input]');
      const beforeManual = await lastInput.inputValue();
      const manualLabel = `手动地点-${mode}`;
      await lastInput.fill(manualLabel);
      await page.waitForFunction((expectedLabel) => {
        const output = document.querySelector("[data-qa-app-route-preview]");
        const points = JSON.parse(output?.getAttribute("data-route-points") ?? "[]");
        return points.at(-1)?.label === expectedLabel;
      }, manualLabel);
      const preview = await readPreview();
      const degradationFailed = beforeManual !== ""
        || await routeItems().count() !== roundTrip.countBefore + 1
        || preview.at(-1)?.label !== manualLabel
        || !roundTrip.returned.activeIsTrigger
        || Math.abs(roundTrip.scrollAfter - roundTrip.scrollBefore) > 2;
      results.push({
        name: `app-globe-pick-geocode-${mode}-degradation`,
        expectedMessage,
        beforeManual,
        manualLabel,
        previewLast: preview.at(-1) ?? null,
        failed: degradationFailed,
      });
      if (degradationFailed) failed = true;
    }

    // #36 review regression: deleting the just-picked point while its lookup is
    // pending must clear the shared "正在识别…" state, and the late response must
    // stay unable to resurrect either the point or its status/attribution.
    resetReverse("pending-delete");
    await openFreshComposer(390, 844);
    await completePick();
    await firstReverseStarted.promise;
    await page.getByText("已从地球添加地点；正在识别坐标对应的名称…").waitFor({ state: "visible" });
    const deletedResponse = page.waitForResponse((response) => (
      response.url().includes("/api/locations/reverse?")
      && response.url().includes("latitude=37.76942")
    ));
    const pendingDeleteRow = routeItems().last();
    await pendingDeleteRow.getByRole("button", { name: /更多操作/ }).click();
    await pendingDeleteRow.getByRole("menuitem", { name: "删除地点" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".journey-route-draft > li:not(.is-empty)").length === 0);
    await page.locator(".journey-composer__message").waitFor({ state: "detached" });
    releaseFirstReverse.resolve();
    await deletedResponse;
    await settleRender();
    const deletedPreview = await readPreview();
    const deletedLookupState = await page.evaluate(() => ({
      message: document.querySelector(".journey-composer__message")?.textContent?.trim() ?? "",
      attribution: document.querySelector(".journey-location-attribution")?.textContent?.trim() ?? "",
    }));
    const deletedLookupFailed = deletedPreview.length !== 0
      || deletedLookupState.message !== ""
      || deletedLookupState.attribution.includes("DELETED QA PROVIDER");
    results.push({
      name: "app-globe-pick-delete-pending-geocode",
      deletedPreview,
      deletedLookupState,
      failed: deletedLookupFailed,
    });
    if (deletedLookupFailed) failed = true;

    // Hold the old response behind an explicit barrier. Only release it after
    // the newer response is visible, then await the old network response and
    // two render frames before asserting it cannot replace current UI state.
    resetReverse("stale");
    await openFreshComposer(390, 844);
    await completePick();
    await firstReverseStarted.promise;
    await completePick();
    await page.getByText("已根据坐标识别为「NEW QA PLACE」，可继续修改。").waitFor({ state: "visible" });
    await page.getByText("地点数据 NEW QA PROVIDER").waitFor({ state: "visible" });
    const staleResponse = page.waitForResponse((response) => (
      response.url().includes("/api/locations/reverse?")
      && response.url().includes("latitude=37.76942")
    ));
    releaseFirstReverse.resolve();
    await staleResponse;
    await settleRender();
    const staleState = await page.evaluate(() => ({
      message: document.querySelector(".journey-composer__message")?.textContent?.trim() ?? "",
      attribution: document.querySelector(".journey-location-attribution")?.textContent?.trim() ?? "",
    }));
    const stalePreview = await readPreview();
    const staleFailed = reverseRequestCount !== 2
      || staleState.message !== "已根据坐标识别为「NEW QA PLACE」，可继续修改。"
      || !staleState.attribution.includes("NEW QA PROVIDER")
      || staleState.attribution.includes("OLD QA PROVIDER")
      || stalePreview.length !== 2
      || stalePreview.at(0)?.label !== "OLD QA PLACE"
      || stalePreview.at(-1)?.label !== "NEW QA PLACE";
    results.push({
      name: "app-globe-pick-stale-geocode-isolation",
      reverseRequestCount,
      staleState,
      stalePreview,
      failed: staleFailed,
    });
    if (staleFailed) failed = true;
  } finally {
    await page.close();
  }
}

async function verifyAccountDock() {
  console.error("[qa-post-login] account dock");
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  let authenticated = false;
  const session = {
    session: {
      id: "qa-session",
      userId: "qa-user",
      token: "qa-token",
      expiresAt: "2026-08-27T00:00:00.000Z",
      createdAt: "2026-08-26T00:00:00.000Z",
      updatedAt: "2026-08-26T00:00:00.000Z",
      activeOrganizationId: "qa-org",
    },
    user: {
      id: "qa-user",
      name: "QA Traveler",
      email: "qa@example.com",
      emailVerified: true,
      createdAt: "2026-08-26T00:00:00.000Z",
      updatedAt: "2026-08-26T00:00:00.000Z",
    },
  };
  try {
    await page.route("**/api/auth/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith("/sign-in/email")) {
        authenticated = true;
        await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
        return;
      }
      if (pathname.endsWith("/get-session")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(authenticated ? session : null),
        });
        return;
      }
      if (pathname.endsWith("/organization/list")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([{ id: "qa-org", name: "QA Atlas", slug: "qa-atlas" }]),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
    // #332: the Earth experience hydration read every signed-in mount issues.
    // Unstubbed it falls through to no API and logs a 500 the console assertions catch.
    await page.route("**/api/account-preferences/media-presentation", (route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({ style: "classic" }),
    }));
    await page.route("**/api/account-preferences/earth-experience", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ earthExperience: "default", revision: 0, updatedAt: null }),
    }));
    await page.route("**/api/atlases/current", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ atlas: { id: "qa-atlas", title: "QA Atlas", dedication: "同行记忆" }, role: "owner" }),
    }));
    await page.route("**/api/journeys", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ journeys }),
    }));
    await page.route("**/api/home-bases/dismissal", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ dismissals: [] }),
    }));
    await page.route("**/api/home-bases", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ periods: [] }),
    }));
    await page.goto(`${origin}/?qaState=atlas-gateway&qaLite=1`, { waitUntil: "domcontentloaded" });
    await page.locator('input[type="email"]').fill("qa@example.com");
    await page.locator('input[type="password"]').fill("password1234");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.locator(".mobile-v2__journey-chip").waitFor({ state: "visible" });
    await page.locator(".mobile-v2__account-trigger").waitFor({ state: "visible" });

    for (const [label, width, height, mobile] of [
      ["mobile-narrow", 320, 800, true],
      ["mobile-compact", 360, 800, true],
      ["mobile", 390, 844, true],
      ["tablet", 768, 1024, false],
      // The slimmed desktop header must stay clear of the pinned account dock.
      ["desktop-1280", 1280, 800, false],
      ["desktop-1440", 1440, 900, false],
      ["desktop-1920", 1920, 1080, false],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const accountTriggerSelector = mobile ? ".mobile-v2__account-trigger" : ".account-dock__tab";
      const accountPanelSelector = mobile ? ".account-sheet" : ".account-dock__panel";
      await page.locator(accountTriggerSelector).waitFor({ state: "visible" });
      const tabNavOverlap = await page.evaluate(({ selector, isMobile }) => {
        const account = document.querySelector(selector);
        const accountRect = account?.getBoundingClientRect();
        if (!account || !accountRect) return -1;
        const overlapArea = (rect) => Math.round(
          Math.max(0, Math.min(accountRect.right, rect.right) - Math.max(accountRect.left, rect.left))
          * Math.max(0, Math.min(accountRect.bottom, rect.bottom) - Math.max(accountRect.top, rect.top)),
        );
        if (isMobile) {
          const obstacles = [
            document.querySelector(".mobile-v2__brand"),
            ...document.querySelectorAll(".mobile-v2__header nav button"),
          ].filter((element) => element && element !== account);
          return obstacles.reduce((maxOverlap, element) => (
            Math.max(maxOverlap, overlapArea(element.getBoundingClientRect()))
          ), 0);
        }
        const nav = document.querySelector(".living-atlas__header nav")?.getBoundingClientRect();
        return nav ? overlapArea(nav) : -1;
      }, { selector: accountTriggerSelector, isMobile: mobile });
      // The full owner header (account, 记录新旅程, 更多) at its narrowest:
      // at most three icon controls beside the wordmark, none under 44px.
      const compactHeader = mobile ? await page.evaluate(() => {
        const targets = [...document.querySelectorAll(".mobile-v2__header button")].map((element) => {
          const rect = element.getBoundingClientRect();
          return Math.min(rect.width, rect.height);
        });
        return {
          headerIconControls: document.querySelectorAll(".mobile-v2__header nav button").length,
          headerMinTouchTarget: targets.length > 0 ? Math.min(...targets) : null,
        };
      }) : null;
      // The account trigger is a 44px circle on desktop and on phones alike.
      const accountTrigger = await page.locator(accountTriggerSelector).evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          radius: Number.parseFloat(getComputedStyle(element).borderTopLeftRadius),
        };
      });
      record(`account-${label}-closed`, await scanButtons(page, ".living-atlas"), {
        tabNavOverlap,
        accountTrigger,
        ...(compactHeader ?? {}),
        failed: tabNavOverlap !== 0
          || accountTrigger.width < 44
          || accountTrigger.height < 44
          || accountTrigger.radius < accountTrigger.height / 2
          || (compactHeader !== null && (
            compactHeader.headerIconControls > 3
            || compactHeader.headerMinTouchTarget === null
            || compactHeader.headerMinTouchTarget < 44
          )),
      });

      await page.locator(accountTriggerSelector).click();
      const panel = page.locator(accountPanelSelector);
      await panel.waitFor({ state: "visible" });
      const panelMetrics = await panel.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          viewportOverflowX: Math.max(0, Math.round(rect.right - innerWidth)) + Math.max(0, Math.round(-rect.left)),
          viewportOverflowY: Math.max(0, Math.round(rect.bottom - innerHeight)) + Math.max(0, Math.round(-rect.top)),
          overflowX: element.scrollWidth - element.clientWidth,
          overflowY: element.scrollHeight - element.clientHeight,
          buttons: [...element.querySelectorAll(
            element.classList.contains("account-sheet")
              ? ".account-sheet__actions button, .account-sheet__form button, .account-sheet__drill-header > button"
              : "button",
          )].map((button) => {
            const buttonRect = button.getBoundingClientRect();
            return { width: Math.round(buttonRect.width), height: Math.round(buttonRect.height) };
          }),
          // The sheet's grabber is a 44px tap-to-close box.
          handleHeight: (() => {
            const handle = element.querySelector(".account-sheet__handle");
            return handle ? Math.round(handle.getBoundingClientRect().height) : null;
          })(),
        };
      });
      // Every account action keeps a 44px box on the desktop dock too.
      const minimumButtonHeight = 43;
      const invalidPanel = panelMetrics.viewportOverflowX > 0
        || panelMetrics.viewportOverflowY > 0
        || panelMetrics.overflowX > 0
        || panelMetrics.overflowY > 0
        || panelMetrics.buttons.some((button) => button.height < minimumButtonHeight)
        || (mobile && (panelMetrics.handleHeight === null || panelMetrics.handleHeight < 44));
      results.push({
        name: `account-${label}-panel`,
        ...panelMetrics,
        minimumButtonHeight,
        failed: invalidPanel,
      });
      if (invalidPanel) failed = true;

      if (mobile) {
        await page.locator(".account-sheet__handle").click();
      } else {
        await page.locator(accountTriggerSelector).click();
      }
      await panel.waitFor({ state: "hidden" });
    }

    await page.goto(`${origin}/?qaState=globe-controls-gateway&qaLite=1`, { waitUntil: "domcontentloaded" });
    const globeControls = page.locator(".living-atlas-globe__controls");
    await globeControls.waitFor({ state: "visible" });
    // This focused globe-control preview does not render the Mobile V2 account
    // slot, so AuthGateway intentionally falls back to the standalone dock at
    // every viewport size. Keep this scenario on that fallback contract.
    await page.locator(".account-dock__tab").waitFor({ state: "visible" });

    for (const [label, width, height, mobile] of [
      ["mobile-narrow", 320, 800, true],
      ["mobile-compact", 360, 800, true],
      ["mobile", 390, 844, true],
      ["tablet", 768, 1024, false],
    ]) {
      await page.setViewportSize({ width, height });
      // Chromium can report one-frame-stale media-query geometry immediately
      // after a viewport resize; wait for style + layout to settle.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const metrics = await page.evaluate(() => {
        const controls = document.querySelector(".living-atlas-globe__controls");
        const account = document.querySelector(".account-dock__tab");
        if (!controls || !account) return null;
        const controlsRect = controls.getBoundingClientRect();
        const accountRect = account.getBoundingClientRect();
        const overlapX = Math.max(0, Math.min(controlsRect.right, accountRect.right) - Math.max(controlsRect.left, accountRect.left));
        const overlapY = Math.max(0, Math.min(controlsRect.bottom, accountRect.bottom) - Math.max(controlsRect.top, accountRect.top));
        return {
          controls: {
            x: Math.round(controlsRect.x),
            y: Math.round(controlsRect.y),
            width: Math.round(controlsRect.width),
            height: Math.round(controlsRect.height),
          },
          account: {
            x: Math.round(accountRect.x),
            y: Math.round(accountRect.y),
            width: Math.round(accountRect.width),
            height: Math.round(accountRect.height),
          },
          overlapArea: Math.round(overlapX * overlapY),
          viewportOverflowX: Math.max(0, Math.round(controlsRect.right - innerWidth)) + Math.max(0, Math.round(-controlsRect.left)),
          buttons: [...controls.querySelectorAll("button:not([data-earth-dive-intent])")].map((button) => {
            const rect = button.getBoundingClientRect();
            return {
              name: (button.getAttribute("aria-label") || button.textContent || "button").trim().replace(/\s+/g, " "),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            };
          }),
          modeCount: document.querySelectorAll(".living-atlas-globe__mode").length,
          diveIntentCount: document.querySelectorAll('[data-earth-dive-intent="true"]').length,
          compactPickVisible: getComputedStyle(document.querySelector(".living-atlas-globe__pick-label-compact")).display !== "none",
          overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth),
          overflowY: Math.max(0, document.documentElement.scrollHeight - innerHeight),
        };
      });
      const minimumButtonHeight = mobile ? 43 : 35;
      const invalidControls = !metrics
        || metrics.overlapArea > 0
        || metrics.viewportOverflowX > 0
        || metrics.overflowX > 0
        || metrics.overflowY > 0
        || metrics.buttons.some((button) => button.height < minimumButtonHeight)
        || metrics.modeCount !== 0
        || metrics.diveIntentCount !== 1
        || (mobile && metrics.controls.height > 52)
        || (mobile && width > 340 && !metrics.compactPickVisible)
        || (mobile && width <= 340 && metrics.compactPickVisible);
      results.push({
        name: `globe-controls-${label}`,
        ...metrics,
        minimumButtonHeight,
        failed: invalidControls,
      });
      if (invalidControls) failed = true;
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      const pickState = document.createElement("div");
      pickState.className = "journey-composer-backdrop is-globe-picking";
      pickState.dataset.qaPickState = "true";
      document.body.append(pickState);
    });
    // Pointer blocking applies immediately; opacity follows the app's global
    // transition and needs a short settle before visual-state assertions.
    await page.waitForTimeout(150);
    const focusedPickState = await page.evaluate(() => {
      const controls = document.querySelector(".living-atlas-globe__controls");
      const account = document.querySelector(".account-dock");
      const controlsStyle = getComputedStyle(controls);
      const accountStyle = getComputedStyle(account);
      return {
        controlsVisibility: controlsStyle.visibility,
        controlsOpacity: controlsStyle.opacity,
        controlsPointerEvents: controlsStyle.pointerEvents,
        accountVisibility: accountStyle.visibility,
        accountOpacity: accountStyle.opacity,
        accountPointerEvents: accountStyle.pointerEvents,
      };
    });
    await page.evaluate(() => {
      const before = document.createElement("button");
      before.type = "button";
      before.dataset.qaFocusBefore = "true";
      before.textContent = "before";
      const after = document.createElement("button");
      after.type = "button";
      after.dataset.qaFocusAfter = "true";
      after.textContent = "after";
      document.body.prepend(before);
      document.body.append(after);
      before.focus();
    });
    await page.keyboard.press("Tab");
    const keyboardSkippedHiddenUtilities = await page.evaluate(() => (
      document.activeElement?.getAttribute("data-qa-focus-after") === "true"
    ));
    await page.evaluate(() => {
      document.querySelector('[data-qa-focus-before="true"]')?.remove();
      document.querySelector('[data-qa-focus-after="true"]')?.remove();
    });
    const invalidPickState = focusedPickState.controlsVisibility !== "hidden"
      || Number(focusedPickState.controlsOpacity) > 0.01
      || focusedPickState.controlsPointerEvents !== "none"
      || focusedPickState.accountVisibility !== "hidden"
      || Number(focusedPickState.accountOpacity) > 0.01
      || focusedPickState.accountPointerEvents !== "none"
      || !keyboardSkippedHiddenUtilities;
    results.push({
      name: "globe-pick-focused-state",
      ...focusedPickState,
      keyboardSkippedHiddenUtilities,
      failed: invalidPickState,
    });
    if (invalidPickState) failed = true;
    await page.evaluate(() => document.querySelector('[data-qa-pick-state="true"]')?.remove());
  } finally {
    await page.close();
  }
}

async function verifyFinalAcceptanceMobileFlow() {
  console.error("[qa-post-login] final acceptance mobile app flow");
  const onePixelGif = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";
  const tinyAudio = "data:audio/mpeg;base64,AAAA";
  const targetTitle = "FINAL ACCEPTANCE · NIGHT TRAIN";
  const targetJourney = {
    id: "fa-journey-target",
    atlasId: "qa-atlas",
    title: targetTitle,
    startedOn: "2026-08-20",
    endedOn: null,
    note: "用于最终验收的真实应用旅程。",
    lightColor: "#77c8c2",
    lightEffect: "aurora",
    coverMediaAssetId: "fa-image-1",
    revision: 1,
    createdByUserId: "qa-user",
    createdAt: "2026-08-20T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    routePoints: [
      {
        id: "fa-point-1",
        journeyId: "fa-journey-target",
        sortOrder: 0,
        latitude: 22.5431,
        longitude: 114.0579,
        label: "深圳湾起点",
        isStop: true,
        occurredAt: null,
        note: "夜色刚刚开始。",
        createdAt: "2026-08-20T00:00:00.000Z",
      },
      {
        id: "fa-point-2",
        journeyId: "fa-journey-target",
        sortOrder: 1,
        latitude: 31.2304,
        longitude: 121.4737,
        label: "上海外滩终点",
        isStop: true,
        occurredAt: null,
        note: "抵达以后风还没有停。",
        createdAt: "2026-08-20T01:00:00.000Z",
      },
    ],
    media: [
      {
        id: "fa-image-1",
        journeyId: "fa-journey-target",
        routePointId: "fa-point-1",
        storageDriver: "qa",
        storageKey: "qa/final-image.gif",
        fileName: "final-memory.gif",
        mimeType: "image/gif",
        bytes: 35,
        sortOrder: 0,
        uploadedByUserId: "qa-user",
        createdAt: "2026-08-20T00:10:00.000Z",
      },
      {
        id: "fa-image-2",
        journeyId: "fa-journey-target",
        routePointId: "fa-point-2",
        storageDriver: "qa",
        storageKey: "qa/final-image-2.gif",
        fileName: "final-route-point-2.gif",
        mimeType: "image/gif",
        bytes: 35,
        sortOrder: 1,
        uploadedByUserId: "qa-user",
        createdAt: "2026-08-20T01:10:00.000Z",
      },
      {
        id: "fa-soundtrack-1",
        journeyId: "fa-journey-target",
        routePointId: null,
        storageDriver: "qa",
        storageKey: "qa/final-soundtrack.mp3",
        fileName: "final-night-theme.mp3",
        mimeType: "audio/mpeg",
        bytes: 4,
        sortOrder: 2,
        uploadedByUserId: "qa-user",
        createdAt: "2026-08-20T00:11:00.000Z",
      },
    ],
  };
  const overBudgetJourney = {
    ...targetJourney,
    id: "fa-journey-over-budget",
    title: "FINAL ACCEPTANCE · INTERCONTINENTAL",
    coverMediaAssetId: null,
    // Sixteen intercontinental Stops with six photos each. The Stops alone
    // overrun the 45 s chapter budget at standard tempo AND at the fast tempo
    // the planner falls back to (#675), so this Journey still exercises the
    // over-budget choice surface; at ten Stops the fast fallback fits (42.8 s).
    routePoints: Array.from({ length: 16 }, (_, index) => ({
      id: `fa-over-budget-point-${index}`,
      journeyId: "fa-journey-over-budget",
      sortOrder: index,
      latitude: 18 + index * 6,
      longitude: -150 + index * 30,
      label: `跨洲停靠 ${index + 1}`,
      isStop: true,
      occurredAt: `2026-08-${String(10 + index).padStart(2, "0")}T12:00:00.000Z`,
      note: null,
      createdAt: "2026-08-10T00:00:00.000Z",
    })),
    media: Array.from({ length: 96 }, (_, index) => ({
      id: `fa-over-budget-image-${index}`,
      journeyId: "fa-journey-over-budget",
      routePointId: `fa-over-budget-point-${Math.floor(index / 6)}`,
      storageDriver: "qa",
      storageKey: `qa/over-budget-${index}.gif`,
      fileName: `over-budget-${index}.gif`,
      mimeType: "image/gif",
      bytes: 35,
      sortOrder: index,
      uploadedByUserId: "qa-user",
      createdAt: `2026-08-${String(10 + Math.floor(index / 6)).padStart(2, "0")}T12:10:00.000Z`,
    })),
  };
  const latestJourney = {
    ...makeJourney(90, "2026-08-25", "LATEST EMPTY JOURNEY", "#e8a87c", "默认最新地点"),
    id: "fa-journey-latest",
    routePoints: [{
      ...makeJourney(90, "2026-08-25", "LATEST EMPTY JOURNEY", "#e8a87c", "默认最新地点").routePoints[0],
      id: "fa-latest-point",
      journeyId: "fa-journey-latest",
    }],
  };

  const requestedViewport = process.env.QA_FINAL_VIEWPORT?.trim() ?? "";
  const viewports = [
    ["320", 320, 800],
    ["360", 360, 800],
    ["390", 390, 844],
    ["430", 430, 932],
  ].filter(([label]) => !requestedViewport || label === requestedViewport);
  if (requestedViewport && viewports.length === 0) {
    throw new Error(`Unknown QA_FINAL_VIEWPORT: ${requestedViewport}`);
  }

  for (const [viewportLabel, width, height] of viewports) {
    console.error(`[qa-post-login] final:${viewportLabel}:start`);
    // This flow checks valid signed media and an authenticated session. A
    // calendar expiry made both fixtures stale on 2026-09-27, so playback could
    // never start even though the real click and readiness checks were sound.
    const validFixtureExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    // #325: the desktop section of every iteration measures at 768x1024 (the
    // resize below), so the viewport label only names which context raced --
    // the recorded rail/target boxes are byte-identical across 320/360/390/430
    // and the failure is not width-dependent. One iteration intermittently
    // finds the desktop Journey rail
    // button unmeasurable (`visible:false`, the hit landing on the globe
    // canvas), and probing the target element alone cannot tell a rail that was
    // unmounted mid-reload from one measured mid-animation or inert. The rail is
    // therefore read in the SAME browser evaluation as the actionability fields:
    // a second evaluate would run a task later and could describe a DOM that had
    // already recovered. `recordRailState` logs that one observation, in the
    // iteration that passes as well as the one that fails.
    const prepareControl = async (locator, label, recordRailState = false) => {
      await locator.scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise((resolve) => (
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      )));
      const { journeyRailState, ...actionability } = await locator.evaluate((element, title) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const boxOf = (node) => {
          if (!node) return null;
          const box = node.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        };
        // Mirror Playwright's `hasText` filter -- whitespace-normalized and
        // case-insensitive -- so a zero count here really means the locator
        // would not have resolved either.
        const normalize = (value) => (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
        const wanted = normalize(title);
        const rail = document.querySelector(".living-atlas__journey-rail");
        const railStyle = rail ? getComputedStyle(rail) : null;
        const railButtons = [...document.querySelectorAll(".living-atlas__journey-rail li button")];
        const matching = railButtons.filter((button) => normalize(button.textContent).includes(wanted));
        const atlas = document.querySelector(".living-atlas");
        // #325 third recurrence: the recorded snapshots are mutually exclusive
        // with every declarative owner. `.living-atlas__journey-rail` itself
        // declares `visibility: visible`, and the only rules that can override
        // it (`.living-atlas.is-playback` / `.is-globe-picking`) also declare
        // `opacity: 0` and pair with `inert` on the same node -- yet the failing
        // snapshots report opacity 1, no atlas lifecycle class and no inert.
        // Read the three remaining sources of authority in this same
        // evaluation: the rail's own inline declaration, the tree it actually
        // belongs to, and the cascade rules that really match it.
        const railInlineStyle = rail?.getAttribute("style") ?? null;
        const ancestorChain = [];
        for (let node = rail?.parentElement; node && ancestorChain.length < 8; node = node.parentElement) {
          const nodeStyle = getComputedStyle(node);
          ancestorChain.push({
            tag: node.tagName,
            class: node.getAttribute("class"),
            visibility: nodeStyle.visibility,
            opacity: nodeStyle.opacity,
            display: nodeStyle.display,
            contentVisibility: nodeStyle.contentVisibility ?? null,
            inlineStyle: node.getAttribute("style"),
          });
        }
        // Every rule that declares `visibility` and matches the rail, with the
        // media condition it sits under, so a cascade winner is named rather
        // than inferred.
        const matchedVisibilityRules = [];
        const collectVisibilityRules = (rules, mediaText, mediaMatches, depth) => {
          if (!rail || depth > 4) return;
          for (const rule of rules) {
            if (rule.media) {
              collectVisibilityRules(
                rule.cssRules ?? [],
                rule.media.mediaText,
                mediaMatches && window.matchMedia(rule.media.mediaText).matches,
                depth + 1,
              );
              continue;
            }
            if (!rule.selectorText || !rule.style) continue;
            const declared = rule.style.getPropertyValue("visibility");
            if (!declared) continue;
            let selectorMatches = false;
            try { selectorMatches = rail.matches(rule.selectorText); } catch { continue; }
            if (!selectorMatches) continue;
            matchedVisibilityRules.push({
              selector: rule.selectorText,
              visibility: declared,
              opacity: rule.style.getPropertyValue("opacity") || null,
              media: mediaText,
              mediaMatches,
            });
          }
        };
        for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
          try { collectVisibilityRules(sheet.cssRules ?? [], null, true, 0); } catch { /* opaque sheet */ }
        }
        // #325 fourth recurrence: the cascade read above now excludes every
        // declarative owner, so the remaining authorities are the ones that
        // never appear in a matched rule -- an animation effect on the rail
        // (a CSS animation, a CSS transition whose `transition-delay` parks the
        // pre-change value, or a WAAPI animation) -- and the possibility that
        // the rail measured here is not the rail that owns the target button.
        // Read both in this same evaluation.
        const timingOf = (animation) => {
          try { return animation.effect?.getTiming?.() ?? null; } catch { return null; }
        };
        const summarizeAnimation = (animation) => ({
          kind: animation.constructor?.name ?? null,
          name: animation.animationName ?? animation.transitionProperty ?? null,
          playState: animation.playState,
          currentTime: animation.currentTime,
          fill: timingOf(animation)?.fill ?? null,
          delay: timingOf(animation)?.delay ?? null,
          pseudoElement: animation.effect?.pseudoElement ?? null,
          targetClass: animation.effect?.target?.getAttribute?.("class") ?? null,
        });
        const railAnimations = rail?.getAnimations
          ? rail.getAnimations({ subtree: false }).map(summarizeAnimation)
          : null;
        const documentAnimations = document.getAnimations
          ? document.getAnimations().slice(0, 12).map(summarizeAnimation)
          : null;
        return {
          visible: rect.width > 0
            && rect.height > 0
            && style.display !== "none"
            && style.visibility !== "hidden"
            && Number(style.opacity) > 0.01,
          enabled: !(element instanceof HTMLButtonElement) || !element.disabled,
          pointerEvents: style.pointerEvents,
          hitOwned: hit === element || element.contains(hit),
          hitTag: hit?.tagName ?? null,
          hitClass: hit instanceof Element ? hit.getAttribute("class") : null,
          journeyRailState: {
            railPresent: Boolean(rail),
            railDisplay: railStyle?.display ?? null,
            railVisibility: railStyle?.visibility ?? null,
            railOpacity: railStyle?.opacity ?? null,
            railBox: boxOf(rail),
            railInert: rail ? (Boolean(rail.inert) || rail.closest("[inert]") !== null) : null,
            railButtons: railButtons.length,
            matchingButtons: matching.length,
            atlasClass: atlas?.getAttribute("class") ?? null,
            atlasMobileV2: atlas?.getAttribute("data-mobile-v2") ?? null,
            targetBox: boxOf(element),
            railInlineStyle,
            atlasCount: document.querySelectorAll(".living-atlas").length,
            railInMeasuredAtlas: atlas && rail ? atlas.contains(rail) : null,
            railConnected: rail ? rail.isConnected : null,
            ancestorChain,
            matchedVisibilityRules,
            railClass: rail?.getAttribute("class") ?? null,
            railCount: document.querySelectorAll(".living-atlas__journey-rail").length,
            railOwnsTarget: rail ? rail.contains(element) : null,
            railCheckVisibility: rail?.checkVisibility
              ? rail.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })
              : null,
            railAnimationName: railStyle?.animationName ?? null,
            railAnimationPlayState: railStyle?.animationPlayState ?? null,
            railAnimationFillMode: railStyle?.animationFillMode ?? null,
            railTransitionProperty: railStyle?.transitionProperty ?? null,
            railTransitionDuration: railStyle?.transitionDuration ?? null,
            railTransitionDelay: railStyle?.transitionDelay ?? null,
            railContentVisibility: railStyle?.contentVisibility ?? null,
            railAnimations,
            documentAnimations,
          },
        };
      }, targetTitle);
      if (recordRailState) {
        console.error(
          `[qa-post-login] final:${viewportLabel}:journey-rail-state `
          + JSON.stringify(journeyRailState),
        );
      }
      if (
        !actionability.visible
        || !actionability.enabled
        || actionability.pointerEvents === "none"
        || !actionability.hitOwned
      ) {
        throw new Error(
          `${label} is not actionable: ${JSON.stringify(actionability)}`
          + ` journey-rail-state ${JSON.stringify(journeyRailState)}`,
        );
      }
    };
    const activateControl = async (locator, label, recordRailState = false) => {
      await prepareControl(locator, label, recordRailState);
      await locator.evaluate((element) => element.click());
    };
    const pressStoryPlayback = async (locator, label, touch) => {
      await prepareControl(locator, label);
      if (touch) {
        const box = await locator.boundingBox();
        if (!box) throw new Error(`${label} has no touch target`);
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      } else {
        await locator.click();
      }
    };
    const enterStoryQuickRecap = async (touch) => {
      const primary = page.locator('.journey-story [data-story-primary-playback="quick-recap"]');
      await pressStoryPlayback(primary, "Story Quick Recap primary control", touch);
      await page.waitForFunction(() => Boolean(
        document.querySelector(".journey-playback")
        || document.querySelector('.journey-story [data-story-playback-state="ready"]')
        || document.querySelector('.journey-story [data-story-playback-state="error"]')
        || document.querySelector('.journey-story [data-story-playback-state="over-budget"]'),
      ), null, { timeout: 8_000 });
      const status = page.locator('.journey-story [data-story-playback-state]');
      const state = await status.count() ? await status.getAttribute("data-story-playback-state") : null;
      if (state === "error" || state === "over-budget") {
        throw new Error(`Story Quick Recap could not start: ${state}`);
      }
      if (state === "ready") {
        if (!await page.locator(".journey-story").isVisible()) {
          throw new Error("Story vanished while Quick Recap was pending");
        }
        await pressStoryPlayback(status.locator('[data-story-playback-continue="true"]'),
          "Story Quick Recap continuation", touch);
      }
      await page.locator('.journey-playback[data-playback-mode="quick-recap"]')
        .waitFor({ state: "visible", timeout: 8_000 });
      if (await page.locator(".journey-story").count() !== 0) {
        throw new Error("Story kept presentation ownership after Quick Recap opened");
      }
    };
    const commitQuickRecapReturnFrame = async (touch) => {
      // Return follows the last presented Playback position. An immediate exit
      // races its autoplay clock and cannot always assume the old Story asset.
      // Pause through the real transport, seek the rendered final chapter, and
      // present the second photograph before checking its return identity.
      const playback = page.locator(".journey-playback");
      if (!await playback.evaluate((element) => element.classList.contains("is-paused"))) {
        await pressStoryPlayback(playback.locator('button[aria-label="暂停播放"]'),
          "pause Quick Recap before return witness", touch);
      }
      await page.waitForFunction(() => document.querySelector(".journey-playback")?.classList.contains("is-paused"));
      const ticks = playback.locator(".journey-playback__progress-chapters i");
      if (await ticks.count() !== targetJourney.routePoints.length) {
        throw new Error("Quick Recap return chapter count drifted");
      }
      const fraction = await ticks.last().evaluate((marker) => Number.parseFloat(marker.style.left) / 100);
      if (!Number.isFinite(fraction)) throw new Error("Quick Recap return chapter lacks a plan fraction");
      const progress = playback.locator('input[aria-label="播放进度"]');
      await progress.focus();
      await progress.evaluate((input, fraction) => {
        const min = Number(input.min || "0"), max = Number(input.max || "1000");
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (!setter) throw new Error("Quick Recap progress value setter unavailable");
        setter.call(input, String(Math.min(max, Math.ceil(min + (max - min) * fraction))));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, fraction);
      await page.waitForFunction((label) => document.querySelector(".journey-playback")?.getAttribute("data-playback-phase") === "stop"
        && document.querySelector(".journey-playback__stop h3")?.textContent?.trim() === label,
      targetJourney.routePoints.at(-1)?.label ?? "", { timeout: 5_000 });
      await pressStoryPlayback(playback.locator('button[aria-label="下一个章节"]'),
        "Quick Recap return photograph after final chapter", touch);
      await page.waitForFunction(() => {
        const playback = document.querySelector(".journey-playback");
        const stage = playback?.querySelector('.journey-playback__media[data-requested-asset="fa-image-2"]');
        return playback?.classList.contains("is-paused")
          && stage?.getAttribute("data-presented-asset") === "fa-image-2"
          && stage?.getAttribute("data-media-presentation") === "settled"
          && playback.getAttribute("data-playback-presentation-hold") === "none";
      }, null, { timeout: 5_000 });
    };
    const editStoryJourney = async (touch) => {
      const story = page.locator(".journey-story");
      await pressStoryPlayback(story.getByRole("button", {
        name: touch ? "管理旅程" : "编辑故事", exact: true,
      }), "Story management before editing", touch);
      await page.waitForFunction(() => document.querySelector(".journey-story")?.getAttribute("data-story-editing") === "true");
      await pressStoryPlayback(story.getByRole("button", { name: "编辑旅程", exact: true }),
        "Edit Journey supersedes Story playback preparation", touch);
      const composer = page.locator(".journey-composer");
      await composer.waitFor({ state: "visible", timeout: 5_000 });
      if (await story.count() !== 0 || await page.locator(".journey-playback").count() !== 0) {
        throw new Error("Editing did not replace Story without starting Playback");
      }
      await pressStoryPlayback(composer.getByRole("button", { name: "关闭旅程编辑器", exact: true }),
        "Close editor without restoring the superseded playback intent", touch);
      await composer.waitFor({ state: "detached", timeout: 5_000 });
    };
    const setInputValue = async (locator, value, label) => {
      await locator.evaluate((element) => {
        element.scrollIntoView({ block: "center", inline: "center" });
      });
      await page.evaluate(() => new Promise((resolve) => (
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      )));
      const actionability = await locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const input = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
        return {
          input,
          visible: rect.width > 0
            && rect.height > 0
            && style.display !== "none"
            && style.visibility !== "hidden"
            && Number(style.opacity) > 0.01,
          enabled: input && !element.disabled,
          editable: input && !element.readOnly,
          pointerEvents: style.pointerEvents,
          hitOwned: hit === element || element.contains(hit),
          hitTag: hit?.tagName ?? null,
          hitClass: hit instanceof Element ? hit.getAttribute("class") : null,
        };
      });
      if (
        !actionability.input
        || !actionability.visible
        || !actionability.enabled
        || !actionability.editable
        || actionability.pointerEvents === "none"
        || !actionability.hitOwned
      ) {
        throw new Error(`${label} is not editable: ${JSON.stringify(actionability)}`);
      }
      const appliedValue = await locator.evaluate((element, nextValue) => {
        const prototype = element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
        const valueSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
        if (!valueSetter) throw new Error("native input value setter is unavailable");
        element.focus({ preventScroll: true });
        valueSetter.call(element, nextValue);
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
        return element.value;
      }, value);
      if (appliedValue !== value) {
        throw new Error(`${label} value did not apply`);
      }
    };
    const readDocumentLayout = () => page.evaluate(() => ({
      overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      overflowY: Math.max(0, document.documentElement.scrollHeight - innerHeight),
    }));
    let authenticated = false;
    let signInRequests = 0;
    let sessionRequests = 0;
    let stateJourneys = [overBudgetJourney, targetJourney, latestJourney];
    let createdJourney = null;
    let uploadSequence = 0;
    const uploadMetadata = new Map();
    let journeyPostCount = 0;
    let uploadStartCount = 0;
    let uploadPartUrlCount = 0;
    let uploadPartPutCount = 0;
    let uploadCompleteCount = 0;
    let playbackLayout = null;
    let composerLayout = null;
    let holdStorySoundtrackRead = true;
    const heldStorySoundtrackRoutes = [];
    // This fixture has no external road engine. Composer globe picks now expose
    // nearby-point assistance, so model disabled routing instead of hitting Vite.
    await page.route("**/api/journey-route-segments/availability", (route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({ profiles: [] }),
    }));
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("requestfailed", (request) => {
      failedRequests.push(`${request.method()} ${request.url()} :: ${request.failure()?.errorText ?? "unknown"}`);
    });

    const session = {
      session: {
        id: "fa-session",
        userId: "qa-user",
        token: "fa-token",
        expiresAt: validFixtureExpiry,
        createdAt: "2026-08-26T00:00:00.000Z",
        updatedAt: "2026-08-26T00:00:00.000Z",
        activeOrganizationId: "qa-org",
      },
      user: {
        id: "qa-user",
        name: "QA Traveler",
        email: "qa@example.com",
        emailVerified: true,
        createdAt: "2026-08-26T00:00:00.000Z",
        updatedAt: "2026-08-26T00:00:00.000Z",
      },
    };

    try {
      await page.route("**/api/auth/**", async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname.endsWith("/sign-in/email")) {
          signInRequests += 1;
          authenticated = true;
          await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
          return;
        }
        if (pathname.endsWith("/get-session")) {
          sessionRequests += 1;
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(authenticated ? session : null),
          });
          return;
        }
        if (pathname.endsWith("/organization/list")) {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify([{ id: "qa-org", name: "QA Atlas", slug: "qa-atlas" }]),
          });
          return;
        }
        await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      });
      // #332: the Earth experience hydration read every signed-in mount issues.
      // Unstubbed it falls through to no API and logs a 500 the console assertions catch.
      await page.route("**/api/account-preferences/media-presentation", (route) => route.fulfill({
        status: 200, contentType: "application/json", body: JSON.stringify({ style: "classic" }),
      }));
      await page.route("**/api/account-preferences/earth-experience", (route) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ earthExperience: "default", revision: 0, updatedAt: null }),
      }));
      // The Atlas reads the command-bar capability on every desktop owner mount.
      // Unstubbed it falls through to no API and logs a 500 the console assertions catch.
      await page.route("**/api/intents/capabilities", (route) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          share: { configured: false, mediaFilter: false },
          routeOrder: { configured: false },
        }),
      }));
      await page.route("**/api/atlases/current", (route) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          atlas: { id: "qa-atlas", title: "QA Atlas", dedication: "Final acceptance" },
          role: "owner",
        }),
      }));
      await page.route("**/api/home-bases/dismissal", (route) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ dismissals: [] }),
      }));
      await page.route("**/api/home-bases", (route) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ periods: [] }),
      }));
      // Editing an existing Journey reads its recorded tracks on mount. This
      // fixture has none; keep the read inside the authenticated QA API surface.
      await page.route("**/api/journey-recorded-tracks/*", (route) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ recordedTracks: [] }),
      }));
      await page.route("**/api/media-evidence/*", (route) => {
        const assetId = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1) ?? "qa-media");
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            evidence: {
              mediaAssetId: assetId,
              revision: 0,
              recorded: {
                spatial: { source: "unknown", granularity: "unknown", latitude: null, longitude: null, accuracyMeters: null, label: null },
                captureTime: { source: "unknown", timezone: "unknown", local: null, instant: null, offsetMinutes: null },
              },
              display: { hidden: false, correction: null },
              effective: null,
              updatedAt: null,
            },
          }),
        });
      });
      await page.route("**/api/journeys", async (route) => {
        const request = route.request();
        if (request.method() === "POST") {
          journeyPostCount += 1;
          const input = request.postDataJSON();
          const journeyId = `fa-created-${viewportLabel}`;
          const createdAt = "2026-08-27T00:00:00.000Z";
          createdJourney = {
            id: journeyId,
            atlasId: "qa-atlas",
            title: input.title,
            startedOn: input.startedOn,
            endedOn: input.endedOn ?? null,
            note: input.note ?? null,
            lightColor: input.lightColor,
            lightEffect: input.lightEffect ?? null,
            coverMediaAssetId: null,
            revision: 1,
            createdByUserId: "qa-user",
            createdAt,
            updatedAt: createdAt,
            routePoints: input.routePoints.map((point, index) => ({
              id: `fa-created-point-${viewportLabel}-${index}`,
              journeyId,
              sortOrder: index,
              latitude: point.latitude,
              longitude: point.longitude,
              label: point.label ?? null,
              isStop: point.isStop,
              occurredAt: point.occurredAt ?? null,
              note: point.note ?? null,
              createdAt,
            })),
            media: [],
          };
          stateJourneys = [...stateJourneys, createdJourney];
          await route.fulfill({
            status: 201,
            contentType: "application/json",
            body: JSON.stringify({ journey: createdJourney }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ journeys: stateJourneys }),
        });
      });
      const storyMediaRead = (assetId) => ({
        url: assetId === "fa-soundtrack-1" ? tinyAudio : onePixelGif,
        expiresAt: validFixtureExpiry,
      });
      await page.route("**/api/uploads/assets/read-urls", (route) => {
        const { assetIds } = route.request().postDataJSON();
        // Let the photo warm reads settle. Quick Recap makes its own
        // soundtrack read, which remains gated until the scenario releases it.
        const available = assetIds.filter((id) => id !== "fa-soundtrack-1" || !holdStorySoundtrackRead);
        return route.fulfill({ json: { reads: Object.fromEntries(available.map((id) => [id, storyMediaRead(id)])) } });
      });
      await page.route("**/api/uploads/assets/*/read-url", (route) => {
        const assetId = new URL(route.request().url()).pathname.split("/").at(-2);
        if (assetId === "fa-soundtrack-1" && holdStorySoundtrackRead) {
          heldStorySoundtrackRoutes.push(route);
          return;
        }
        return route.fulfill({ json: storyMediaRead(assetId) });
      });
      await page.route("**/api/locations/search?*", (route) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          results: [{
            id: "fa:search-place",
            label: "FINAL QA SEARCH PLACE",
            labelLocal: "最终验收搜索地点",
            labelEnglish: "FINAL QA SEARCH PLACE",
            context: "QA City",
            countryCode: "QA",
            latitude: 22.2819,
            longitude: 114.1589,
          }],
          attribution: { label: "FINAL QA GEO", url: "https://example.com/qa-geo" },
        }),
      }));
      await page.route("**/api/locations/reverse?*", (route) => {
        const url = new URL(route.request().url());
        const latitude = Number(url.searchParams.get("latitude"));
        const longitude = Number(url.searchParams.get("longitude"));
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            result: {
              id: "fa:globe-place",
              label: "FINAL QA GLOBE PICK",
              context: "QA Globe",
              countryCode: "QA",
              latitude,
              longitude,
            },
            attribution: { label: "FINAL QA REVERSE", url: "https://example.com/qa-reverse" },
          }),
        });
      });
      await page.route("**/api/uploads/start", async (route) => {
        uploadStartCount += 1;
        const metadata = route.request().postDataJSON();
        const uploadId = `fa-upload-${viewportLabel}-${++uploadSequence}`;
        uploadMetadata.set(uploadId, metadata);
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ uploadId, partSize: 1_048_576, partCount: 1 }),
        });
      });
      await page.route("**/api/uploads/*/parts/*", async (route) => {
        uploadPartUrlCount += 1;
        const parts = new URL(route.request().url()).pathname.split("/");
        const uploadId = parts.at(-3);
        const partNumber = parts.at(-1);
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            url: `${origin}/qa-upload/${uploadId}/${partNumber}`,
            headers: {},
          }),
        });
      });
      await page.route("**/qa-upload/**", (route) => {
        if (route.request().method() === "PUT") uploadPartPutCount += 1;
        return route.fulfill({
          status: 200,
          headers: { etag: '"fa-etag"' },
          body: "",
        });
      });
      await page.route("**/api/uploads/*/complete", async (route) => {
        uploadCompleteCount += 1;
        const pathname = new URL(route.request().url()).pathname;
        const uploadId = pathname.split("/").at(-2);
        const metadata = uploadMetadata.get(uploadId) ?? {};
        const asset = {
          id: `fa-created-media-${viewportLabel}-${uploadCompleteCount}`,
          journeyId: createdJourney?.id ?? metadata.journeyId,
          routePointId: metadata.routePointId ?? null,
          storageDriver: "qa",
          storageKey: `qa/${uploadId}`,
          fileName: metadata.fileName ?? "final-upload.png",
          mimeType: metadata.mimeType ?? "image/png",
          bytes: metadata.bytes ?? 1,
          sortOrder: createdJourney?.media.length ?? 0,
          uploadedByUserId: "qa-user",
          createdAt: "2026-08-27T00:05:00.000Z",
        };
        if (createdJourney) {
          createdJourney = { ...createdJourney, media: [...createdJourney.media, asset] };
          stateJourneys = stateJourneys.map((journey) => (
            journey.id === createdJourney.id ? createdJourney : journey
          ));
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ asset }),
        });
      });
      console.error(`[qa-post-login] final:${viewportLabel}:routes-ready`);

      await page.goto(`${origin}/?qaState=final-acceptance&qaPhase=ready`, {
        waitUntil: "commit",
        timeout: 10_000,
      });
      try {
        await page.locator(".auth-card--login-v3.is-ready").waitFor({ state: "visible", timeout: 20_000 });
      } catch (error) {
        const loginReadyDebug = await page.evaluate(() => ({
          href: location.href,
          readyState: document.readyState,
          rootChildren: document.querySelector("#root")?.childElementCount ?? null,
          bodyText: document.body.innerText.slice(0, 500),
          viteOverlay: document.querySelector("vite-error-overlay")?.shadowRoot?.textContent?.slice(0, 1_000) ?? null,
          scripts: [...document.scripts].map((script) => script.src || "inline"),
        }));
        throw new Error(`Final acceptance login did not become ready: ${JSON.stringify({ loginReadyDebug, failedRequests })}`, { cause: error });
      }
      console.error(`[qa-post-login] final:${viewportLabel}:login-ready`);
      await setInputValue(page.locator('input[type="email"]'), "qa@example.com", "login email input");
      await setInputValue(page.locator('input[type="password"]'), "password1234", "login password input");
      console.error(`[qa-post-login] final:${viewportLabel}:login-inputs-ready`);
      const loginButton = page.getByRole("button", { name: "登录", exact: true });
      const loginHit = await loginButton.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return {
          visible: rect.width > 0 && rect.height > 0 && getComputedStyle(button).visibility !== "hidden",
          enabled: !(button instanceof HTMLButtonElement) || !button.disabled,
          pointerEvents: getComputedStyle(button).pointerEvents,
          hitOwned: hit === button || button.contains(hit),
        };
      });
      if (!loginHit.visible || !loginHit.enabled || loginHit.pointerEvents === "none" || !loginHit.hitOwned) {
        throw new Error(`login control is not actionable: ${JSON.stringify(loginHit)}`);
      }
      const signInRequest = page.waitForRequest((request) => (
        new URL(request.url()).pathname.endsWith("/sign-in/email")
      ), { timeout: 8_000 });
      await loginButton.evaluate((button) => button.click());
      await signInRequest;
      console.error(`[qa-post-login] final:${viewportLabel}:login-request`);
      const signalPage = await context.newPage();
      try {
        await signalPage.route("**/api/auth/get-session", (route) => route.fulfill({
          status: 200,
          contentType: "application/json",
          body: "null",
        }));
        await signalPage.goto(`${origin}/?qaState=login-v3&qaPhase=ready&qaLite=1`, {
          waitUntil: "domcontentloaded",
          timeout: 8_000,
        });
        await signalPage.evaluate(() => {
          localStorage.setItem("better-auth.message", JSON.stringify({
            event: "session",
            data: { trigger: "qa-final-acceptance-session-gain" },
            clientId: "qa-final-acceptance-signal-page",
            timestamp: Math.floor(Date.now() / 1_000),
          }));
        });
      } finally {
        await signalPage.close();
      }
      console.error(`[qa-post-login] final:${viewportLabel}:session-refresh`);
      try {
        await page.locator(".auth-continuity.is-released").waitFor({ state: "visible", timeout: 15_000 });
      } catch (error) {
        const loginDebug = await page.evaluate(() => ({
          continuityClass: document.querySelector(".auth-continuity")?.className ?? null,
          authCardClass: document.querySelector(".auth-card--login-v3")?.className ?? null,
          alert: document.querySelector("[role=alert]")?.textContent?.trim() ?? null,
        }));
        throw new Error(`final acceptance login did not release: ${JSON.stringify({ signInRequests, sessionRequests, authenticated, loginDebug })}`, { cause: error });
      }
      await page.locator(".living-atlas").waitFor({ state: "visible", timeout: 8_000 });
      await page.waitForFunction(() => (
        document.querySelector("[data-persistent-earth-host]")?.getAttribute("data-stage") === "atlas"
        && window.__particleEarthDebug?.().quality === "high"
        && window.__particleEarthDebug?.().canvases === 1
      ), null, { timeout: 20_000 });
      console.error(`[qa-post-login] final:${viewportLabel}:atlas-ready`);
      const mobileV2 = await page.locator(".living-atlas").getAttribute("data-mobile-v2");
      if (mobileV2 !== "on") {
        throw new Error(`Final acceptance expected Mobile V2 at ${viewportLabel}px, got ${mobileV2}`);
      }
      const persistentBeforeResponsive = await page.evaluate(() => {
        const canvas = document.querySelector('canvas[data-three-scene="particle-earth"]');
        window.__qaFinalAcceptanceCanvas = canvas;
        window.__qaFinalAcceptanceDebug = window.__particleEarthDebug;
        return { canvas: Boolean(canvas), debug: Boolean(window.__particleEarthDebug) };
      });
      if (!persistentBeforeResponsive.canvas || !persistentBeforeResponsive.debug) {
        throw new Error(`Final acceptance persistent Earth missing before Mobile V2 flow: ${JSON.stringify(persistentBeforeResponsive)}`);
      }

      // An owner's header keeps 全部旅程 in the 更多 sheet; both controls are
      // held to the same actionability contract as every other step.
      await activateControl(
        page.locator('.mobile-v2__header [data-atlas-more-trigger="true"]'),
        "Mobile V2 more control",
      );
      const moreSheet = page.locator(".mobile-v2__more-sheet");
      await moreSheet.waitFor({ state: "visible" });
      await activateControl(
        moreSheet.locator('[data-atlas-more-action="journeys"]'),
        "Mobile V2 journey picker row",
      );
      const picker = page.locator(".mobile-v2__picker");
      await picker.waitFor({ state: "visible" });
      await activateControl(
        picker.locator("li button").filter({ hasText: targetTitle }),
        "Mobile V2 target journey control",
      );
      await picker.waitFor({ state: "detached" });
      const mobileChip = page.locator(".mobile-v2__journey-chip");
      await mobileChip.waitFor({ state: "visible" });
      const chipText = await mobileChip.textContent();
      if (!String(chipText).includes(targetTitle)) {
        throw new Error(`Mobile V2 picker selected the wrong journey: ${chipText}`);
      }
      await activateControl(mobileChip, "Mobile V2 journey chip");
      const mobileSheet = page.locator(".mobile-v2__sheet");
      await mobileSheet.waitFor({ state: "visible" });
      await activateControl(
        mobileSheet.locator(".mobile-v2__sheet-actions .is-primary"),
        "Mobile V2 open story control",
      );
      await page.locator(".journey-story").waitFor({ state: "visible" });
      const storyTitle = await page.locator(".journey-story h2").first().textContent();
      if (!String(storyTitle).includes(targetTitle)) {
        throw new Error(`Story continuity selected the wrong journey: ${storyTitle}`);
      }
      const storyLayout = await page.locator(".journey-story").getAttribute("data-story-layout");
      const desktopEditControls = await page.locator(".journey-story .journey-story__edit-toggle").count();
      if (storyLayout !== "mobile" || desktopEditControls !== 0) {
        throw new Error(`Mobile Story inherited desktop editing chrome: ${JSON.stringify({ storyLayout, desktopEditControls })}`);
      }
      console.error(`[qa-post-login] final:${viewportLabel}:story-ready`);
      // #245: establish a logical observation different from the entry cover.
      // Mobile image tap owns fullscreen; its existing next-media control moves
      // the Story observation from Route Point 1 / image 1 to Route Point 2 /
      // image 2 without inventing a DOM index contract.
      await page.locator('.journey-story [data-shared-media-id="fa-image-1"]').first().click();
      const storyFullscreen = page.locator(".journey-story-fullscreen");
      await storyFullscreen.waitFor({ state: "visible", timeout: 5_000 });
      // Mobile fullscreen chrome is intentionally idle-hidden. Exercise its
      // existing keyboard owner rather than forcing a hidden button actionable.
      // #555: the sheet's "打开故事" is a whole-Journey open, so Story starts on
      // the Journey cover opening. Its cover (fa-image-1) is also canonical
      // entry 0, so the first Next is a page change between two pages of that
      // picture, into Route Point 1, and the second reaches image 2.
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => Boolean(
        document.querySelector('.journey-story__route-points button[data-route-point-id="fa-point-1"][aria-pressed="true"]')
        && document.querySelector('.journey-story-fullscreen [data-media-page="current"][data-media-presentation-id="fa-image-1"]'),
      ), null, { timeout: 5_000 }).catch(async (error) => {
        // #555 diagnostic: what the fullscreen stage holds when the step off the
        // Journey cover opening does not land.
        const stage = await page.evaluate(() => ({
          pressed: [...document.querySelectorAll('.journey-story__route-points button[aria-pressed="true"]')]
            .map((button) => button.getAttribute("data-route-point-id") ?? "all"),
          presentation: document.querySelector(".journey-story-fullscreen [data-story-media-pages]")
            ?.getAttribute("data-media-presentation") ?? null,
          pages: [...document.querySelectorAll(".journey-story-fullscreen .story-media-pages__page")]
            .map((node) => [node.getAttribute("data-media-page"), node.getAttribute("data-media-presentation-id"),
              node.getAttribute("data-media-page-ready"), node.getAttribute("data-media-incoming")].join("/")),
          requested: document.querySelector(".journey-story__media")?.getAttribute("data-media-requested") ?? null,
        }));
        throw new Error(`${error instanceof Error ? error.message : String(error)} :: ${JSON.stringify(stage)}`);
      });
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => Boolean(
        document.querySelector('.journey-story-fullscreen [data-shared-media-id="fa-image-2"]'),
      ), null, { timeout: 5_000 });
      await page.keyboard.press("Escape");
      await storyFullscreen.waitFor({ state: "hidden", timeout: 5_000 });
      await page.waitForFunction(() => Boolean(
        document.querySelector('.journey-story [data-media-page="current"][data-media-page-id="fa-image-2"]'),
      ), null, { timeout: 5_000 });
      await revealStoryViewingOptions(page);
      const mobileAutobrowse = page.locator('.journey-story__mobile-autobrowse');
      if (!await mobileAutobrowse.isVisible()
        || await mobileAutobrowse.getAttribute("aria-label") !== "自动浏览当前媒体") {
        throw new Error("Mobile Story local autoplay is not a labeled secondary action");
      }
      await pressStoryPlayback(
        page.locator('.journey-story [data-story-primary-playback="quick-recap"]'),
        "Story Quick Recap while soundtrack is held", true,
      );
      const storyPending = page.locator('.journey-story [data-story-playback-state="preparing"]');
      await storyPending.waitFor({ state: "visible", timeout: 5_000 });
      if (await page.locator(".journey-playback").count() !== 0
        || !await page.locator('.journey-story [data-media-page="current"][data-media-page-id="fa-image-2"]')
          .count()) {
        throw new Error("Story lost its media while soundtrack preparation was pending");
      }
      if (viewportLabel !== "320" && viewportLabel !== "360") {
        if (viewportLabel === "390") {
          await editStoryJourney(true);
        } else {
          await storyPending.getByRole("button", { name: "取消准备" }).click();
        }
      }
      holdStorySoundtrackRead = false;
      await Promise.all(heldStorySoundtrackRoutes.splice(0).map((route) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: viewportLabel === "360" ? '{"url":' : JSON.stringify({
          url: tinyAudio, expiresAt: validFixtureExpiry,
        }),
      })));
      if (viewportLabel === "320") {
        const ready = page.locator('.journey-story [data-story-playback-state="ready"]');
        await ready.waitFor({ state: "visible", timeout: 5_000 });
        await pressStoryPlayback(ready.locator('[data-story-playback-continue="true"]'),
          "Story Quick Recap continuation after soundtrack preparation", true);
        await page.locator('.journey-playback[data-playback-mode="quick-recap"]')
          .waitFor({ state: "visible", timeout: 8_000 });
      } else if (viewportLabel === "360") {
        const errorState = page.locator('.journey-story [data-story-playback-state="error"]');
        await errorState.waitFor({ state: "visible", timeout: 5_000 });
        if (!String(await errorState.textContent()).includes("配乐暂时无法准备")
          || await page.locator(".journey-playback").count() !== 0
          || !await page.locator('.journey-story [data-media-page="current"][data-media-page-id="fa-image-2"]')
            .count()) {
          throw new Error("Failed Story soundtrack read displaced the current media");
        }
        await pressStoryPlayback(errorState.locator('[data-story-playback-continue="true"]'),
          "Story Quick Recap retry after soundtrack failure", true);
        const ready = page.locator('.journey-story [data-story-playback-state="ready"]');
        await ready.waitFor({ state: "visible", timeout: 5_000 });
        await pressStoryPlayback(ready.locator('[data-story-playback-continue="true"]'),
          "Story Quick Recap continuation after retry", true);
        await page.locator('.journey-playback[data-playback-mode="quick-recap"]')
          .waitFor({ state: "visible", timeout: 8_000 });
      } else {
        await storyPending.waitFor({ state: "detached", timeout: 5_000 });
        if (await page.locator(".journey-playback").count() !== 0) {
          throw new Error("Cancelled Story preparation opened Playback after its read resolved");
        }
        if (viewportLabel === "390") {
          if (await page.locator(".journey-story").count() !== 0
            || await page.getByRole("button", { name: /继续快速回顾/ }).count() !== 0) {
            throw new Error("Edited Story preparation survived its late soundtrack response");
          }
          await pressStoryPlayback(page.locator(".mobile-v2__journey-chip"),
            "Reopen Journey details after editing", true);
          await pressStoryPlayback(page.locator(".mobile-v2__sheet-actions .is-primary"),
            "Reopen Story after editing", true);
          await page.locator(".journey-story").waitFor({ state: "visible", timeout: 5_000 });
          if (await page.locator('.journey-story [data-story-playback-state]').count() !== 0) {
            throw new Error("Reopened Story retained the superseded preparation");
          }
          await page.locator('.journey-story [data-shared-media-id="fa-image-1"]').first().click();
          await storyFullscreen.waitFor({ state: "visible", timeout: 5_000 });
          // #555: a reopen from the sheet is a new whole-Journey open, so it
          // starts on the cover opening again (see the first open above).
          await page.keyboard.press("ArrowRight");
          await page.waitForFunction(() => Boolean(
            document.querySelector('.journey-story__route-points button[data-route-point-id="fa-point-1"][aria-pressed="true"]'),
          ), null, { timeout: 5_000 });
          await page.keyboard.press("ArrowRight");
          await page.waitForFunction(() => Boolean(
            document.querySelector('.journey-story-fullscreen [data-shared-media-id="fa-image-2"]'),
          ), null, { timeout: 5_000 });
          await page.keyboard.press("Escape");
          await storyFullscreen.waitFor({ state: "hidden", timeout: 5_000 });
          await page.waitForFunction(() => Boolean(
            document.querySelector('.journey-story [data-media-page="current"][data-media-page-id="fa-image-2"]'),
          ), null, { timeout: 5_000 });
          results.push({ name: `story-quick-recap-edit-pending-${viewportLabel}`,
            lateResponseDidNotRestoreIntent: true, reopenedPreparation: "idle", failed: false });
        }
        await enterStoryQuickRecap(true);
      }
      if (await page.locator(".journey-story").count() !== 0) {
        throw new Error("Mobile Story still owns presentation after Quick Recap opened");
      }
      if (await page.locator(".mobile-v2__sheet-layer").count() !== 0) {
        throw new Error("Journey detail sheet still covers mobile Quick Recap");
      }
      await commitQuickRecapReturnFrame(true);
      await activateControl(page.locator('.journey-playback button[aria-label="退出播放"]'),
        "close Story Quick Recap after touch entry");
      await page.locator(".journey-story").waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForFunction(() => Boolean(
        document.querySelector('.journey-story [data-media-page="current"][data-media-page-id="fa-image-2"]'),
      ), null, { timeout: 5_000 });
      results.push({ name: `story-quick-recap-touch-${viewportLabel}`, playbackOwned: true,
        returnedAsset: "fa-image-2", localAutobrowseLabeled: true, failed: false });
      await activateControl(page.locator(".journey-story__close"), "story close control");
      await page.locator(".journey-story").waitFor({ state: "detached" });
      console.error(`[qa-post-login] final:${viewportLabel}:story-closed-at-second-route-point`);

      // #43's cinematic playback surface remains a desktop contract. Cross the
      // responsive boundary on the same authenticated page and require the
      // persistent Earth canvas/controller to survive before exercising it.
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.waitForFunction(() => (
        document.querySelector(".living-atlas")?.getAttribute("data-mobile-v2") === "off"
        && Boolean(document.querySelector(".living-atlas__header"))
        && Boolean(document.querySelector(".living-atlas__journey-rail"))
      ), null, { timeout: 5_000 });
      const responsiveDesktop = await page.evaluate(() => {
        const canvas = document.querySelector('canvas[data-three-scene="particle-earth"]');
        return {
          sameCanvas: window.__qaFinalAcceptanceCanvas === canvas,
          sameControllerDebug: window.__qaFinalAcceptanceDebug === window.__particleEarthDebug,
          mobileV2: document.querySelector(".living-atlas")?.getAttribute("data-mobile-v2") ?? null,
          canvases: document.querySelectorAll('canvas[data-three-scene="particle-earth"]').length,
        };
      });
      if (!responsiveDesktop.sameCanvas || !responsiveDesktop.sameControllerDebug || responsiveDesktop.canvases !== 1) {
        throw new Error(`Final acceptance responsive desktop handoff failed: ${JSON.stringify(responsiveDesktop)}`);
      }

      await activateControl(
        page.locator(".living-atlas__journey-rail li button").filter({ hasText: overBudgetJourney.title }),
        "desktop over-budget journey control",
      );
      await page.waitForFunction((expectedTitle) => (
        document.querySelector(".living-atlas__active h2")?.textContent?.includes(expectedTitle) ?? false
      ), overBudgetJourney.title, { timeout: 5_000 });
      const overBudgetPlayButton = page.locator(".living-atlas__active-play");
      await activateControl(overBudgetPlayButton, "over-budget playback mode chooser control");
      const overBudgetMenu = page.locator(".living-atlas__playback-mode-menu");
      await overBudgetMenu.waitFor({ state: "visible", timeout: 5_000 });
      const overBudgetQuickRecapOption = overBudgetMenu.locator('[data-playback-mode-option="quick-recap"]');
      await overBudgetQuickRecapOption.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => (
        Boolean(document.querySelector('[data-quick-recap-fallback-message="over-budget"]'))
        && !document.querySelector(".journey-playback")
      ), null, { timeout: 5_000 });
      const overBudgetDecision = await page.evaluate(() => ({
        message: document.querySelector('[data-quick-recap-fallback-message="over-budget"]')?.textContent?.trim() ?? "",
        fullAction: document.querySelector('[data-quick-recap-fallback="over-budget"]')?.getAttribute("aria-label") ?? "",
        fullActionFocused: document.activeElement === document.querySelector('[data-quick-recap-fallback="over-budget"]'),
        playbackMounted: Boolean(document.querySelector(".journey-playback")),
        fullModeMounted: Boolean(document.querySelector('.journey-playback[data-playback-mode="full"]')),
      }));
      if (
        !overBudgetDecision.message.includes("放不下所有必要的旅程点")
        || overBudgetDecision.fullAction !== "完整播放"
        || !overBudgetDecision.fullActionFocused
        || overBudgetDecision.playbackMounted
        || overBudgetDecision.fullModeMounted
      ) {
        throw new Error(`Quick Recap over-budget choice surface failed: ${JSON.stringify(overBudgetDecision)}`);
      }
      await activateControl(
        overBudgetMenu.locator('[data-quick-recap-fallback="over-budget"]'),
        "explicit Full Playback action after over-budget Quick Recap",
      );
      const overBudgetPlayback = page.locator('.journey-playback[data-playback-mode="full"]');
      await overBudgetPlayback.waitFor({ state: "visible", timeout: 8_000 });
      const overBudgetPlaybackTitle = await overBudgetPlayback.locator("h2").first().textContent();
      if (!overBudgetPlaybackTitle?.includes(overBudgetJourney.title)) {
        throw new Error(`Explicit Full Playback started the wrong Journey: ${overBudgetPlaybackTitle ?? "missing"}`);
      }
      await activateControl(
        overBudgetPlayback.locator('button[aria-label="退出播放"]'),
        "close over-budget Full Playback",
      );
      await overBudgetPlayback.waitFor({ state: "detached", timeout: 5_000 });
      const overBudgetReturnedStory = page.locator(".journey-story");
      await overBudgetReturnedStory.waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForFunction(() => Boolean(
        document.querySelector('.journey-story [data-media-page="current"][data-media-page-id]'),
      ), null, { timeout: 5_000 });
      let overBudgetStoryAsset = await overBudgetReturnedStory
        .locator('[data-media-page="current"]').first().getAttribute("data-media-page-id");
      const storyOverBudgetChoice = overBudgetReturnedStory.locator('[data-story-playback-state="over-budget"]');
      const storyFullAction = storyOverBudgetChoice.locator('[data-story-playback-fallback="full"]');
      for (const [layout, touch, entryWidth, entryHeight] of [
        ["desktop", false, 768, 1024],
        ["mobile", true, width, height],
      ]) {
        await page.setViewportSize({ width: entryWidth, height: entryHeight });
        await page.waitForFunction((expected) => (
          document.querySelector(".journey-story")?.getAttribute("data-story-layout") === expected
        ), layout, { timeout: 5_000 });
        await pressStoryPlayback(
          overBudgetReturnedStory.locator('[data-story-primary-playback="quick-recap"]'),
          `Story media-heavy Quick Recap ${layout}`, touch,
        );
        await storyOverBudgetChoice.waitFor({ state: "visible", timeout: 5_000 });
        // The panel mounts before Story's passive focus handoff completes.
        // Grade the existing focus owner only once its observable handoff settles.
        await page.waitForFunction(() => {
          const action = document.querySelector('[data-story-playback-state="over-budget"] [data-story-playback-fallback="full"]');
          return action !== null && document.activeElement === action;
        }, null, { timeout: 5_000 }).catch(async (error) => {
          const focus = await page.evaluate(() => ({
            layout: document.querySelector(".journey-story")?.getAttribute("data-story-layout"),
            active: document.activeElement?.outerHTML.slice(0, 500),
            actions: [...document.querySelectorAll('[data-story-playback-state="over-budget"] [data-story-playback-fallback="full"]')]
              .map((action) => ({ html: action.outerHTML, rect: action.getBoundingClientRect().toJSON(),
                inert: Boolean(action.closest("[inert]")), visibility: getComputedStyle(action).visibility })),
          }));
          throw new Error(`Story over-budget focus did not settle: ${JSON.stringify({ layout, focus })}`, { cause: error });
        });
        // Reproduce the late shell-focus retarget observed after touch activation.
        // Redirect only shell focus: the alternative action must remain selectable.
        const focusOwnership = await storyFullAction.evaluate((button) => {
          const story = button.closest(".journey-story");
          story.focus({ preventScroll: true });
          const recoveredShellFocus = document.activeElement === button;
          const stay = button.parentElement.querySelector("button:last-of-type");
          stay.focus({ preventScroll: true });
          const retainedAlternativeFocus = document.activeElement === stay;
          button.focus({ preventScroll: true });
          return { recoveredShellFocus, retainedAlternativeFocus };
        });
        if (!focusOwnership.recoveredShellFocus || !focusOwnership.retainedAlternativeFocus) {
          throw new Error(`Story over-budget focus ownership failed: ${JSON.stringify(focusOwnership)}`);
        }
        const decision = await storyFullAction.evaluate((button) => {
          const panel = button.closest("[data-story-playback-state]");
          const entry = button.closest("[data-story-playback-entry]");
          const bounds = panel.getBoundingClientRect();
          const viewer = entry?.closest(".journey-story__media")?.getBoundingClientRect();
          const action = button.getBoundingClientRect();
          const hit = document.elementFromPoint(action.x + action.width / 2, action.y + action.height / 2);
          return {
            entry: entry?.getAttribute("data-story-playback-entry") ?? null,
            withinViewerControls: Boolean(entry?.closest(".journey-story__media-nav, .journey-story__mobile-media-actions")),
            contained: bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight,
            withinViewer: Boolean(viewer && bounds.left >= viewer.left && bounds.top >= viewer.top
              && bounds.right <= viewer.right && bounds.bottom <= viewer.bottom),
            bounds: { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom },
            viewer: viewer ? { left: viewer.left, top: viewer.top, right: viewer.right, bottom: viewer.bottom } : null,
            actionWidth: action.width, actionHeight: action.height,
            actionHit: hit?.closest("button") === button,
            focused: document.activeElement === button,
          };
        });
        if (decision.entry !== layout || !decision.withinViewerControls || !decision.contained || !decision.withinViewer
          || decision.actionWidth < 44 || decision.actionHeight < 44 || !decision.actionHit || !decision.focused
          || await overBudgetReturnedStory.locator('[data-media-page="current"]').first().getAttribute("data-media-page-id") !== overBudgetStoryAsset) {
          throw new Error(`Story media-heavy decision lost placement/focus/observation: ${JSON.stringify(decision)}`);
        }
        await pressStoryPlayback(storyFullAction, `Story explicit Full Playback ${layout}`, touch);
        await overBudgetPlayback.waitFor({ state: "visible", timeout: 8_000 });
        const activeOwnership = await page.evaluate(() => ({
          playbackCount: document.querySelectorAll(".journey-playback").length,
          storyCount: document.querySelectorAll(".journey-story").length,
          fallbackCount: document.querySelectorAll('[data-story-playback-state="over-budget"], [data-quick-recap-fallback-message="over-budget"]').length,
          staleMessage: (document.querySelector(".journey-playback")?.textContent ?? "").includes("快速回顾无法容纳"),
        }));
        if (activeOwnership.playbackCount !== 1 || activeOwnership.storyCount !== 0
          || activeOwnership.fallbackCount !== 0 || activeOwnership.staleMessage) {
          throw new Error(`Story Full Playback kept the consumed fallback: ${JSON.stringify(activeOwnership)}`);
        }
        // Reach the later part through the real transport, then require a
        // presented media commit before Close. Mounting the overlay alone
        // cannot prove its return identity or the consumed decision's lifetime.
        await pressStoryPlayback(overBudgetPlayback.locator('button[aria-label="暂停播放"]'),
          `Pause media-heavy Full Playback ${layout}`, touch);
        const progress = overBudgetPlayback.locator('input[aria-label="播放进度"]');
        // The native range is an intentionally transparent hit layer over the
        // visible progress strip; grade the strip's visibility and owned hit.
        await prepareControl(overBudgetPlayback.locator(".journey-playback__progress"),
          `Seek later Full Playback ${layout}`);
        const progressBox = await progress.boundingBox();
        if (!progressBox) throw new Error("Full Playback progress has no target");
        const seekX = progressBox.x + progressBox.width * 0.8;
        const seekY = progressBox.y + progressBox.height / 2;
        const priorStep = await overBudgetPlayback.getAttribute("data-playback-step");
        if (touch) await page.touchscreen.tap(seekX, seekY);
        else await page.mouse.click(seekX, seekY);
        await page.waitForFunction((previous) => (
          document.querySelector(".journey-playback")?.getAttribute("data-playback-step") !== previous
        ), priorStep, { timeout: 5_000 });
        // A time-scaled scrub can land on the adjacent travel/arrival beat.
        // While paused, ordinary Next reaches that chapter's media without a
        // timer racing the interaction or a synthetic director command.
        for (let advance = 0; advance < 2
          && await overBudgetPlayback.getAttribute("data-playback-phase") !== "media"; advance += 1) {
          await pressStoryPlayback(overBudgetPlayback.locator('button[aria-label="下一个章节"]'),
            `Reach later media ${layout}`, touch);
        }
        await page.waitForFunction(() => {
          const playback = document.querySelector(".journey-playback");
          const stage = playback?.querySelector(".journey-playback__media");
          return playback?.getAttribute("data-playback-phase") === "media"
            && playback.classList.contains("is-paused")
            && stage?.getAttribute("data-presented-asset") !== null
            && stage?.getAttribute("data-presented-asset") === stage?.getAttribute("data-requested-asset")
            && stage?.getAttribute("data-media-presentation") === "settled"
            && playback.getAttribute("data-playback-presentation-hold") === "none";
        }, null, { timeout: 5_000 });
        const laterPosition = await overBudgetPlayback.evaluate((playback) => ({
          assetId: playback.querySelector(".journey-playback__media")?.getAttribute("data-presented-asset"),
          step: Number(playback.getAttribute("data-playback-step")),
          steps: Number(playback.getAttribute("data-playback-steps")),
          fallbackCount: document.querySelectorAll('[data-story-playback-state], [data-quick-recap-fallback-message="over-budget"]').length,
        }));
        const laterAsset = overBudgetJourney.media.find((candidate) => candidate.id === laterPosition.assetId);
        if (!laterAsset || laterAsset.sortOrder < overBudgetJourney.media.length / 2
          || laterPosition.step < laterPosition.steps / 2 || laterPosition.fallbackCount !== 0) {
          throw new Error(`Full Playback did not reach clean later media: ${JSON.stringify(laterPosition)}`);
        }
        overBudgetStoryAsset = laterAsset.id;
        await pressStoryPlayback(overBudgetPlayback.locator('button[aria-label="退出播放"]'),
          `Close Story Full Playback ${layout}`, touch);
        await overBudgetReturnedStory.waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForFunction((assetId) => (
          document.querySelector('.journey-story [data-media-page="current"]')?.getAttribute("data-media-page-id") === assetId
        ), overBudgetStoryAsset, { timeout: 5_000 });
        const returned = await page.evaluate(() => ({
          title: document.querySelector("#journey-story-title")?.textContent ?? "",
          stateCount: document.querySelectorAll('[data-story-playback-state], [data-story-playback-continue], .living-atlas__playback-mode-menu').length,
          playbackCount: document.querySelectorAll(".journey-playback").length,
          primaryCount: document.querySelectorAll('[data-story-primary-playback="quick-recap"]').length,
          primaryEnabled: document.querySelector('[data-story-primary-playback="quick-recap"]')?.disabled === false,
        }));
        if (returned.title !== overBudgetJourney.title || returned.stateCount !== 0 || returned.playbackCount !== 0
          || returned.primaryCount !== 1 || !returned.primaryEnabled) {
          throw new Error(`Story return resurrected a fallback or pending intent: ${JSON.stringify(returned)}`);
        }
        // Only a fresh request may show the decision again; cancelling it must
        // leave the same observation with an idle, enabled primary action.
        await pressStoryPlayback(overBudgetReturnedStory.locator('[data-story-primary-playback="quick-recap"]'),
          `Fresh Story Quick Recap ${layout}`, touch);
        await storyOverBudgetChoice.waitFor({ state: "visible", timeout: 5_000 });
        await pressStoryPlayback(storyOverBudgetChoice.getByRole("button", { name: "留在故事", exact: true }),
          `Cancel Story over-budget choice ${layout}`, touch);
        await storyOverBudgetChoice.waitFor({ state: "detached", timeout: 5_000 });
        if (await page.locator(".journey-playback").count() !== 0
          || !await overBudgetReturnedStory.locator('[data-story-primary-playback="quick-recap"]').isEnabled()
          || await overBudgetReturnedStory.locator('[data-media-page="current"]').first().getAttribute("data-media-page-id") !== overBudgetStoryAsset) {
          throw new Error("Cancelled overflow decision left a pending intent or changed Story media");
        }
        results.push({ name: `story-over-budget-consumed-${layout}-${viewportLabel}`,
          mediaCount: overBudgetJourney.media.length, ...decision, claimedOwnership: activeOwnership, laterPosition,
          returnedAsset: overBudgetStoryAsset, returnedState: returned, cancelIdle: true, failed: false });
      }
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.waitForFunction(() => document.querySelector(".journey-story")?.getAttribute("data-story-layout") === "desktop",
        null, { timeout: 5_000 });
      if (viewportLabel === "390") {
        await pressStoryPlayback(
          overBudgetReturnedStory.locator('[data-story-primary-playback="quick-recap"]'),
          "Story over-budget choice before editing", false,
        );
        await storyOverBudgetChoice.waitFor({ state: "visible", timeout: 5_000 });
        await editStoryJourney(false);
        if (await page.locator(".living-atlas__playback-mode-menu").count() !== 0
          || await page.locator(".journey-story, .journey-playback").count() !== 0) {
          throw new Error("Editing retained the over-budget playback choice");
        }
        await pressStoryPlayback(page.getByRole("button", {
          name: `打开旅程：${overBudgetJourney.title}`, exact: true,
        }).first(), "Reopen Story after editing its over-budget choice", false);
        await overBudgetReturnedStory.waitFor({ state: "visible", timeout: 5_000 });
        if (await overBudgetReturnedStory.locator('[data-story-playback-state]').count() !== 0) {
          throw new Error("Reopened Story retained the superseded over-budget choice");
        }
        results.push({ name: `story-quick-recap-edit-over-budget-${viewportLabel}`,
          reopenedPreparation: "idle", failed: false });
      }
      await activateControl(
        overBudgetReturnedStory.locator(".journey-story__close"),
        "close Story returned from over-budget Full Playback",
      );
      await overBudgetReturnedStory.waitFor({ state: "detached", timeout: 5_000 });
      results.push({
        name: `quick-recap-over-budget-explicit-full-${viewportLabel}`,
        ...overBudgetDecision,
        explicitFullPlaybackStarted: true,
        failed: false,
      });

      await activateControl(
        page.locator(".living-atlas__journey-rail li button").filter({ hasText: targetTitle }),
        "desktop target journey control",
        // #325: record the rail here unconditionally, so the passing iterations
        // supply the healthy baseline the intermittent 430 one is read against.
        true,
      );
      await page.waitForFunction((expectedTitle) => (
        document.querySelector(".living-atlas__active h2")?.textContent?.includes(expectedTitle) ?? false
      ), targetTitle, { timeout: 5_000 });
      await page.waitForFunction(() => {
        const scene = document.querySelector(".particle-earth-scene");
        return scene?.getAttribute("data-route-focus-phase") !== "idle"
          && Boolean(scene?.getAttribute("data-route-focus-lat"));
      }, null, { timeout: 5_000 });
      console.error(`[qa-post-login] final:${viewportLabel}:desktop-journey-ready`);
      const playButton = page.locator(".living-atlas__active-play");
      await playButton.waitFor({ state: "visible" });
      await activateControl(playButton, "playback mode chooser control");
      const playbackModeMenu = page.locator(".living-atlas__playback-mode-menu");
      await playbackModeMenu.waitFor({ state: "visible", timeout: 5_000 });
      const quickRecapOption = playbackModeMenu.locator('[data-playback-mode-option="quick-recap"]');
      const fullPlaybackOption = playbackModeMenu.locator('[data-playback-mode-option="full"]');
      await quickRecapOption.waitFor({ state: "visible" });
      await fullPlaybackOption.waitFor({ state: "visible" });
      const chooser = await playbackModeMenu.evaluate((menu) => ({
        quickRecap: menu.querySelector('[data-playback-mode-option="quick-recap"]')?.textContent?.trim() ?? "",
        full: menu.querySelector('[data-playback-mode-option="full"]')?.textContent?.trim() ?? "",
      }));
      if (!chooser.quickRecap.includes("快速回顾") || !chooser.full.includes("完整播放")) {
        throw new Error(`Playback mode chooser missing expected options: ${JSON.stringify(chooser)}`);
      }
      await activateControl(fullPlaybackOption, "full playback mode option");
      if (await page.locator(".journey-playback").count() === 0) {
        await page.waitForFunction(() => {
          const button = document.querySelector(".living-atlas__active-play");
          return button instanceof HTMLButtonElement && !button.disabled;
        }, null, { timeout: 8_000 });
        await activateControl(playButton, "playback start control after soundtrack prefetch");
      }
      await page.locator('.journey-playback[data-playback-mode="full"]').waitFor({ state: "visible", timeout: 8_000 });
      await page.locator(".journey-playback__soundtrack").waitFor({ state: "attached", timeout: 5_000 });
      try {
        await page.waitForFunction(() => {
          const chromeIsolated = [
            ".account-dock",
            ".living-atlas__header",
            ".living-atlas__active",
            ".living-atlas-globe__controls",
          ].every((selector) => {
            const element = document.querySelector(selector);
            if (!(element instanceof HTMLElement)) return false;
            const style = getComputedStyle(element);
            return style.visibility === "hidden"
              && Number.parseFloat(style.opacity) === 0
              && style.pointerEvents === "none";
          });
          // #325: Playback isolates the Journey Rail with `inert` plus opacity and
          // pointer-events, and deliberately does not own its `visibility`, so the
          // released Atlas never has to be handed that property back. The rail is
          // therefore required to read `visible` here - the product's claim is that
          // no lifecycle state ever takes that property over - on top of the
          // isolation marker, `inert`, opacity and pointer-events. That is a strict
          // superset of what the old rail clause asserted, not a replacement.
          const rail = document.querySelector(".living-atlas__journey-rail");
          if (!(rail instanceof HTMLElement)) return false;
          const railStyle = getComputedStyle(rail);
          return chromeIsolated
            && rail.inert
            && (rail.dataset.railIsolation ?? "").split(" ").includes("playback")
            && Number.parseFloat(railStyle.opacity) === 0
            && railStyle.pointerEvents === "none"
            && railStyle.visibility === "visible";
        }, null, { timeout: 5_000 });
      } catch (error) {
        // #325: the predicate above is a conjunction over the Atlas root state, the
        // chrome isolation and five rail properties, and a bare timeout names none
        // of them. Report the observed state once, then rethrow the original
        // failure unchanged. This adds no retry, no polling and no extra waiting
        // time: it runs after the same 5s budget has already expired.
        const isolationState = await page.evaluate(() => {
          const rail = document.querySelector(".living-atlas__journey-rail");
          const railStyle = rail instanceof HTMLElement ? getComputedStyle(rail) : null;
          const ruleSelectors = [];
          for (const sheet of Array.from(document.styleSheets)) {
            let rules;
            try {
              rules = Array.from(sheet.cssRules ?? []);
            } catch {
              ruleSelectors.push("<cross-origin sheet>");
              continue;
            }
            for (const rule of rules) {
              const selector = rule.selectorText;
              if (typeof selector === "string" && selector.includes("data-rail-isolation")) {
                ruleSelectors.push(`${selector} { ${rule.style?.cssText ?? ""} }`);
              }
            }
          }
          return {
            atlasClass: document.querySelector(".living-atlas")?.className ?? null,
            playbackMode: document.querySelector(".journey-playback")?.getAttribute("data-playback-mode") ?? null,
            railPresent: rail instanceof HTMLElement,
            railInert: rail instanceof HTMLElement ? rail.inert : null,
            railIsolationAttribute: rail instanceof HTMLElement ? rail.getAttribute("data-rail-isolation") : null,
            railOpacity: railStyle?.opacity ?? null,
            railPointerEvents: railStyle?.pointerEvents ?? null,
            railVisibility: railStyle?.visibility ?? null,
            railInlineStyle: rail instanceof HTMLElement ? rail.getAttribute("style") : null,
            chrome: [
              ".account-dock",
              ".living-atlas__header",
              ".living-atlas__active",
              ".living-atlas-globe__controls",
            ].map((selector) => {
              const element = document.querySelector(selector);
              if (!(element instanceof HTMLElement)) return { selector, present: false };
              const style = getComputedStyle(element);
              return {
                selector,
                present: true,
                visibility: style.visibility,
                opacity: style.opacity,
                pointerEvents: style.pointerEvents,
              };
            }),
            isolationRules: ruleSelectors,
          };
        });
        console.error(`[qa-post-login] final:${viewportLabel}:playback-isolation-state ${JSON.stringify(isolationState)}`);
        throw error;
      }
      await page.mouse.move(Math.floor(width / 2), Math.floor(height / 2));
      await page.waitForFunction(() => !(
        document.querySelector(".journey-playback")?.classList.contains("is-controls-hidden")
      ), null, { timeout: 2_000 });
      const cinematic = await page.evaluate(() => {
        const atlas = document.querySelector(".living-atlas");
        const auth = document.querySelector(".auth-continuity");
        const account = document.querySelector(".account-dock");
        const header = document.querySelector(".living-atlas__header");
        const rail = document.querySelector(".living-atlas__journey-rail");
        const active = document.querySelector(".living-atlas__active");
        const controls = document.querySelector(".living-atlas-globe__controls");
        const playback = document.querySelector(".journey-playback");
        const playbackAudio = playback?.querySelector("audio");
        const soundtrackStrip = document.querySelector(".journey-playback__soundtrack");
        const hidden = (element) => {
          if (!(element instanceof HTMLElement)) return false;
          const style = getComputedStyle(element);
          return style.visibility === "hidden"
            && Number.parseFloat(style.opacity) === 0
            && style.pointerEvents === "none";
        };
        const hitControl = (element) => {
          if (!(element instanceof HTMLElement)) return false;
          const rect = element.getBoundingClientRect();
          if (rect.width < 24 || rect.height < 24) return false;
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return hit === element || Boolean(hit && element.contains(hit));
        };
        const mapInteractive = playback?.getAttribute("data-map-interactive") === "true";
        const canvas = document.querySelector('canvas[data-three-scene="particle-earth"]');
        const globeHit = (() => {
          if (!mapInteractive || !(canvas instanceof HTMLCanvasElement)) return null;
          const rect = canvas.getBoundingClientRect();
          for (let radius = 0; radius <= 240; radius += 30) {
            for (let arm = 0; arm < 8; arm += 1) {
              const angle = arm * Math.PI / 4;
              const x = rect.left + rect.width / 2 + Math.cos(angle) * radius;
              const y = rect.top + rect.height / 2 + Math.sin(angle) * radius;
              if (x < 8 || y < 8 || x >= innerWidth - 8 || y >= innerHeight - 8) continue;
              const hit = document.elementFromPoint(x, y);
              if (hit === canvas || (hit instanceof Element && hit.closest(".detailed-earth-map"))) return true;
            }
          }
          return false;
        })();
        const playbackCloseHit = hitControl(playback?.querySelector(".journey-playback__close"));
        const playbackNavHit = playback?.classList.contains("is-controls-hidden")
          ? null : hitControl(playback?.querySelector('.journey-playback__controls button[aria-label="下一个章节"]'));
        return {
          atlasPlayback: atlas?.classList.contains("is-playback") ?? false,
          authCinematic: auth?.classList.contains("is-cinematic") ?? false,
          accountInert: account instanceof HTMLElement ? account.inert : null,
          accountHidden: hidden(account),
          headerInert: header instanceof HTMLElement ? header.inert : null,
          headerHidden: hidden(header),
          railInert: rail instanceof HTMLElement ? rail.inert : null,
          railIsolation: rail instanceof HTMLElement ? rail.dataset.railIsolation ?? null : null,
          railIsolated: rail instanceof HTMLElement
            && rail.inert
            && (rail.dataset.railIsolation ?? "").split(" ").includes("playback")
            && Number.parseFloat(getComputedStyle(rail).opacity) === 0
            && getComputedStyle(rail).pointerEvents === "none"
            && getComputedStyle(rail).visibility === "visible",
          activeInert: active instanceof HTMLElement ? active.inert : null,
          activeHidden: hidden(active),
          controlsHidden: hidden(controls),
          playbackInteractive: playbackCloseHit && (playbackNavHit !== false)
            && (mapInteractive ? globeHit === true : playback && getComputedStyle(playback).pointerEvents !== "none"),
          playbackCloseHit,
          playbackNavHit,
          mapInteractive,
          globeHit,
          soundtrackUsable: playbackAudio instanceof HTMLAudioElement
            && Boolean(playbackAudio.currentSrc || playbackAudio.src)
            && playbackAudio.loop,
          soundtrackPlaying: soundtrackStrip?.classList.contains("is-playing") ?? false,
          particleCanvases: document.querySelectorAll('canvas[data-three-scene="particle-earth"]').length,
          soundtrack: document.querySelector(".journey-playback__soundtrack small")?.textContent?.trim() ?? "",
        };
      });
      const cinematicFailed = !cinematic.atlasPlayback
        || !cinematic.authCinematic
        || cinematic.accountInert !== true
        || !cinematic.accountHidden
        || cinematic.headerInert !== true
        || !cinematic.headerHidden
        || cinematic.railInert !== true
        || !cinematic.railIsolated
        || cinematic.activeInert !== true
        || !cinematic.activeHidden
        || !cinematic.controlsHidden
        || !cinematic.playbackInteractive
        || !cinematic.soundtrackUsable
        || !cinematic.soundtrackPlaying
        || cinematic.particleCanvases !== 1
        || cinematic.soundtrack !== "final-night-theme";
      if (cinematicFailed) {
        throw new Error(`Playback cinematic isolation failed: ${JSON.stringify(cinematic)}`);
      }
      playbackLayout = await readDocumentLayout();
      if (playbackLayout.overflowX > 0 || playbackLayout.overflowY > 0) {
        throw new Error(`Playback document overflow: ${JSON.stringify(playbackLayout)}`);
      }
      console.error(`[qa-post-login] final:${viewportLabel}:cinematic-verified`);
      console.error(`[qa-post-login] final:${viewportLabel}:playback-ready`);
      const historyLengthBeforePlaybackReturn = await page.evaluate(() => window.history.length);
      const progress = page.locator('.journey-playback__progress input[aria-label="播放进度"]');
      // #245 return evidence needs a deterministic committed media beat, but its
      // elapsed-time fraction is not a product contract. Read Playback's rendered
      // chapter marker for the fixture's final Route Point: those markers come
      // from the active plan's arrival segments, so tempo/budget changes move the
      // seek target with the plan instead of invalidating a hard-coded fraction.
      const routePointChapterTicks = page.locator(".journey-playback__progress-chapters i");
      const routePointChapterCount = await routePointChapterTicks.count();
      if (routePointChapterCount !== targetJourney.routePoints.length) {
        throw new Error(`Playback chapter marker count drifted: expected ${targetJourney.routePoints.length}, got ${routePointChapterCount}`);
      }
      const finalRoutePointFraction = await routePointChapterTicks.last().evaluate((marker) => {
        const leftPercent = Number.parseFloat(marker.style.left);
        if (!Number.isFinite(leftPercent)) throw new Error("Playback chapter marker lacks a plan fraction");
        return leftPercent / 100;
      });
      await progress.focus();
      await progress.evaluate((input, fraction) => {
        if (!(input instanceof HTMLInputElement)) throw new Error("Playback progress input missing");
        const min = Number(input.min || "0");
        const max = Number(input.max || "1000");
        // Round forward so a marker that falls between scrubber units lands
        // inside its arrival segment rather than one unit before it.
        const value = Math.min(max, Math.ceil(min + (max - min) * fraction));
        const nativeValueSetter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set;
        if (!nativeValueSetter) throw new Error("Playback progress value setter unavailable");
        nativeValueSetter.call(input, String(value));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, finalRoutePointFraction);
      await page.waitForFunction((expectedLabel) => (
        document.querySelector(".journey-playback")?.getAttribute("data-playback-phase") === "stop"
        && document.querySelector(".journey-playback__stop h3")?.textContent?.trim() === expectedLabel
      ), targetJourney.routePoints.at(-1)?.label ?? "", { timeout: 2_000 });
      // Keep this witness playing while preparing the ordinary transport.
      // Autoplay can leave stop during those browser round trips, so the old
      // stop observation cannot authorize a later unconditional Next click.
      await progress.blur();
      const playbackPausedAtReturnSeek = await page.locator(".journey-playback").evaluate((playback) => (
        playback.classList.contains("is-paused")
      ));
      if (playbackPausedAtReturnSeek) {
        throw new Error("Playback return witness unexpectedly paused before semantic transport advance");
      }
      await page.mouse.move(Math.floor(width / 2), Math.floor(height / 2));
      await page.waitForFunction(() => !(
        document.querySelector(".journey-playback")?.classList.contains("is-controls-hidden")
      ), null, { timeout: 2_000 });
      await prepareControl(
        page.locator('.journey-playback__controls button[aria-label="下一个章节"]'),
        "Playback next chapter from asserted Route Point",
      );
      const playbackReturnAdvance = await page.evaluate(({ expectedLabel, expectedPointIndex, expectedAssetId }) => {
        const playback = document.querySelector(".journey-playback");
        const media = playback?.querySelector(".journey-playback__media");
        const snapshot = {
          phase: playback?.getAttribute("data-playback-phase") ?? null,
          step: playback?.getAttribute("data-playback-step") ?? null,
          intent: playback?.getAttribute("data-playback-intent") ?? null,
          chapterPoint: playback?.querySelector("[data-chapter-point]")?.getAttribute("data-chapter-point") ?? null,
          label: playback?.querySelector(".journey-playback__stop h3")?.textContent?.trim() ?? null,
          paused: playback?.classList.contains("is-paused") ?? null,
          controlsHidden: playback?.classList.contains("is-controls-hidden") ?? null,
          requested: media?.getAttribute("data-requested-asset") ?? null,
          current: media?.querySelector('[data-media-asset][aria-hidden="false"]')?.getAttribute("data-media-asset") ?? null,
          presented: media?.getAttribute("data-presented-asset") ?? null,
        };
        if (!playback || snapshot.paused || snapshot.controlsHidden
          || snapshot.chapterPoint !== String(expectedPointIndex)) {
          throw new Error(`Playback return position changed before transport: ${JSON.stringify(snapshot)}`);
        }
        if (snapshot.phase === "media" && snapshot.requested === expectedAssetId) {
          return { action: "autoplay-reached-target", ...snapshot };
        }
        if (snapshot.phase !== "stop" || snapshot.label !== expectedLabel) {
          throw new Error(`Playback return expected the final stop or target media: ${JSON.stringify(snapshot)}`);
        }
        const next = playback.querySelector('.journey-playback__controls button[aria-label="下一个章节"]');
        if (!(next instanceof HTMLButtonElement) || next.disabled) {
          throw new Error(`Playback next control disappeared: ${JSON.stringify(snapshot)}`);
        }
        // A stale stop read is still possible: an autoplay `advance` the timer
        // already queued may not have rendered yet, and React then rebases Next
        // on top of it (stop -> media -> outro). Record every committed root
        // state from before the click so the wait below reads where Next's own
        // intent revision landed instead of waiting for a state that may have
        // been passed. `advance` never bumps the intent; Next always does.
        const commits = [];
        const observer = new MutationObserver(() => {
          const stage = playback.querySelector(".journey-playback__media");
          commits.push({
            intent: playback.getAttribute("data-playback-intent"),
            step: playback.getAttribute("data-playback-step"),
            phase: playback.getAttribute("data-playback-phase"),
            requested: stage?.getAttribute("data-requested-asset") ?? null,
          });
        });
        observer.observe(playback, {
          attributes: true,
          attributeFilter: ["data-playback-intent", "data-playback-step", "data-playback-phase"],
        });
        window.__qaPlaybackReturnCommits = { commits, observer };
        next.click();
        return { action: "next-from-final-stop", ...snapshot };
      }, {
        expectedLabel: targetJourney.routePoints.at(-1)?.label ?? "",
        expectedPointIndex: targetJourney.routePoints.length - 1,
        expectedAssetId: "fa-image-2",
      });
      if (playbackReturnAdvance.action === "next-from-final-stop") {
        // Wait for Next's own commit, then classify it; a landing anywhere but
        // fa-image-2 is a skipped target, not a slow one.
        const nextIntent = String(Number(playbackReturnAdvance.intent) + 1);
        const nextLanding = await (await page.waitForFunction((intent) => {
          const commits = window.__qaPlaybackReturnCommits?.commits ?? [];
          const index = commits.findIndex((entry) => Number(entry.intent) >= Number(intent));
          return index < 0 ? null : { index, ...commits[index], commits };
        }, nextIntent, { timeout: 2_000 })).jsonValue();
        if (nextLanding.intent !== nextIntent
          || nextLanding.phase !== "media" || nextLanding.requested !== "fa-image-2") {
          throw new Error(
            `Playback Next from final stop skipped fa-image-2: intent ${nextLanding.intent}`
            + ` (expected ${nextIntent}) committed ${nextLanding.phase} step ${nextLanding.step};`
            + ` commits ${JSON.stringify(nextLanding.commits)} before ${JSON.stringify(playbackReturnAdvance)}`,
          );
        }
        // Hold the landing until the presentation owner settles it; any later
        // step commit (e.g. a rebased autoplay advance) means the transport
        // advanced past the target after Next landed on it.
        const settledLanding = await (await page.waitForFunction((landingIndex) => {
          const commits = window.__qaPlaybackReturnCommits?.commits ?? [];
          const landing = commits[landingIndex];
          const passed = commits.slice(landingIndex + 1).find((entry) => entry.step !== landing.step);
          if (passed) return { passed, commits };
          const stage = document.querySelector('.journey-playback__media[data-requested-asset="fa-image-2"]');
          return stage?.getAttribute("data-presented-asset") === "fa-image-2"
            && stage?.getAttribute("data-media-presentation") === "settled"
            && document.querySelector(".journey-playback")?.getAttribute("data-playback-presentation-hold") === "none"
            ? { passed: null, commits }
            : null;
        }, nextLanding.index, { timeout: 5_000 })).jsonValue();
        await page.evaluate(() => {
          window.__qaPlaybackReturnCommits?.observer.disconnect();
          delete window.__qaPlaybackReturnCommits;
        });
        if (settledLanding.passed) {
          throw new Error(
            `Playback advanced past fa-image-2 after Next landed on it: committed ${settledLanding.passed.phase}`
            + ` step ${settledLanding.passed.step}; commits ${JSON.stringify(settledLanding.commits)}`,
          );
        }
      }
      const returnedMediaStage = page.locator('.journey-playback__media[data-requested-asset="fa-image-2"]');
      await returnedMediaStage.waitFor({ state: "visible", timeout: 5_000 });
      // PlaybackMediaStage is the presentation owner. Require the requested
      // semantic destination to become the successfully presented/settled frame
      // before exit; a failed or merely requested asset is not a return commit.
      await page.waitForFunction(() => {
        const stage = document.querySelector('.journey-playback__media[data-requested-asset="fa-image-2"]');
        return stage?.getAttribute("data-presented-asset") === "fa-image-2"
          && stage?.getAttribute("data-media-presentation") === "settled"
          && document.querySelector(".journey-playback")?.getAttribute("data-playback-presentation-hold") === "none";
      }, null, { timeout: 5_000 });
      // Freeze the now-presented beat before exiting so the autoplay clock cannot
      // advance after the presentation owner has committed the return identity.
      const pauseControl = page.locator('.journey-playback__controls button[aria-label="暂停播放"]');
      if (await pauseControl.count()) {
        await pauseControl.evaluate((button) => button.click());
        await page.waitForFunction(() => Boolean(
          document.querySelector('.journey-playback__controls button[aria-label="继续播放"]'),
        ), null, { timeout: 2_000 });
      }
      await page.waitForFunction(() => (
        document.querySelector(".journey-playback")?.getAttribute("data-playback-presentation-hold") === "none"
      ), null, { timeout: 5_000 });
      await page.keyboard.press("Escape");
      await page.locator(".journey-playback").waitFor({ state: "detached" });
      const returnedStory = page.locator(".journey-story");
      await returnedStory.waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForFunction(() => Boolean(
        document.querySelector('.journey-story [data-media-page="current"][data-media-page-id="fa-image-2"]'),
      ), null, { timeout: 5_000 });
      const playbackReturnState = await page.evaluate((historyLengthBefore) => {
        const story = document.querySelector(".journey-story");
        const active = document.activeElement;
        const media = [...document.querySelectorAll("audio, video")];
        const activeVisible = active instanceof HTMLElement
          && story?.contains(active)
          && active.matches('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')
          && active.getClientRects().length > 0
          && getComputedStyle(active).visibility !== "hidden";
        return {
          currentAssetId: story?.querySelector('[data-media-page="current"]')?.getAttribute("data-media-page-id") ?? null,
          focusInsideVisibleStoryControl: Boolean(activeVisible),
          historyLengthBefore,
          historyLengthAfter: window.history.length,
          playingMedia: media.filter((element) => !element.paused && !element.ended).length,
          playbackStillMounted: Boolean(document.querySelector(".journey-playback")),
        };
      }, historyLengthBeforePlaybackReturn);
      if (
        playbackReturnState.currentAssetId !== "fa-image-2"
        || !playbackReturnState.focusInsideVisibleStoryControl
        || playbackReturnState.historyLengthAfter !== playbackReturnState.historyLengthBefore
        || playbackReturnState.playingMedia !== 0
        || playbackReturnState.playbackStillMounted
      ) {
        throw new Error(`Story Playback return handoff failed: ${JSON.stringify(playbackReturnState)}`);
      }
      results.push({ name: "story-full-playback-return", advance: playbackReturnAdvance, ...playbackReturnState, failed: false });
      if (!await returnedStory.locator('.journey-story__media-autobrowse').isVisible()) {
        throw new Error("Desktop Story local autoplay is not a visible secondary action");
      }
      await enterStoryQuickRecap(false);
      await commitQuickRecapReturnFrame(false);
      await activateControl(page.locator('.journey-playback button[aria-label="退出播放"]'),
        "close Story Quick Recap after pointer entry");
      await returnedStory.waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForFunction(() => Boolean(
        document.querySelector('.journey-story [data-media-page="current"][data-media-page-id="fa-image-2"]'),
      ), null, { timeout: 5_000 });
      results.push({ name: `story-quick-recap-pointer-${viewportLabel}`, playbackOwned: true,
        returnedAsset: "fa-image-2", localAutobrowseLabeled: true, failed: false });
      await activateControl(returnedStory.locator(".journey-story__close"), "returned Story close control");
      await returnedStory.waitFor({ state: "detached" });
      await page.waitForFunction(() => {
        const account = document.querySelector(".account-dock");
        const header = document.querySelector(".living-atlas__header");
        return account instanceof HTMLElement
          && header instanceof HTMLElement
          && !account.inert
          && !header.inert
          && getComputedStyle(account).visibility !== "hidden";
      });
      await page.setViewportSize({ width, height });
      await page.waitForFunction(() => (
        document.querySelector(".living-atlas")?.getAttribute("data-mobile-v2") === "on"
        && Boolean(document.querySelector(".mobile-v2__header"))
        && Boolean(document.querySelector(".mobile-v2__journey-chip"))
      ), null, { timeout: 5_000 });
      const responsiveMobile = await page.evaluate(() => {
        const canvas = document.querySelector('canvas[data-three-scene="particle-earth"]');
        return {
          sameCanvas: window.__qaFinalAcceptanceCanvas === canvas,
          sameControllerDebug: window.__qaFinalAcceptanceDebug === window.__particleEarthDebug,
          mobileV2: document.querySelector(".living-atlas")?.getAttribute("data-mobile-v2") ?? null,
          canvases: document.querySelectorAll('canvas[data-three-scene="particle-earth"]').length,
        };
      });
      if (!responsiveMobile.sameCanvas || !responsiveMobile.sameControllerDebug || responsiveMobile.canvases !== 1) {
        throw new Error(`Final acceptance responsive mobile restore failed: ${JSON.stringify(responsiveMobile)}`);
      }
      console.error(`[qa-post-login] final:${viewportLabel}:playback-exited`);

      await activateControl(
        page.locator('.mobile-v2__header button[aria-label="记录新旅程"]'),
        "create journey control",
      );
      await page.locator(".journey-composer").waitFor({ state: "visible" });
      composerLayout = await readDocumentLayout();
      if (composerLayout.overflowX > 0 || composerLayout.overflowY > 0) {
        throw new Error(`Composer document overflow: ${JSON.stringify(composerLayout)}`);
      }
      console.error(`[qa-post-login] final:${viewportLabel}:composer-ready`);
      await page.getByLabel("旅程标题").fill(`FINAL CREATED ${viewportLabel}`);
      // #375: the date is contextual on compact mobile - it is reached through
      // Journey info and the flow returns to the primary surface afterwards.
      await openComposerTask(page, "journey-info");
      await page.getByLabel("开始日期").fill("2026-08-27");
      await leaveComposerTask(page);
      const locationSearch = page.getByPlaceholder("建筑、景点、街道、街区或城市");
      await locationSearch.fill("final qa");
      await activateControl(
        page.getByRole("button", { name: "搜索", exact: true }),
        "location search control",
      );
      console.error(`[qa-post-login] final:${viewportLabel}:search-ready`);
      await activateControl(
        page.getByRole("button", { name: /FINAL QA SEARCH PLACE/ }),
        "location search result",
      );
      await page.waitForFunction(() => (
        document.querySelectorAll(".journey-route-draft > li:not(.is-empty)").length === 1
      ));
      console.error(`[qa-post-login] final:${viewportLabel}:search-result-added`);

      // #375: the globe pick is entered from Location details on compact mobile.
      await openComposerTask(page, "location");
      const globePick = page.getByRole("button", { name: /直接在地球上取点/ });
      await activateControl(globePick, "globe pick control");
      await page.waitForFunction(() => (
        document.querySelector(".living-atlas")?.classList.contains("is-globe-picking")
        && document.querySelector(".particle-earth-scene")?.getAttribute("data-globe-point-pick") === "true"
      ));
      try {
        await page.waitForFunction(() => {
          const backdrop = document.querySelector(".journey-composer-backdrop.is-globe-picking");
          const composer = document.querySelector(".journey-composer");
          return backdrop instanceof HTMLElement
            && composer instanceof HTMLElement
            && getComputedStyle(backdrop).pointerEvents === "none"
            && getComputedStyle(composer).visibility === "hidden";
        }, null, { timeout: 5_000 });
      } catch (error) {
        const pickState = await page.evaluate(() => {
          const backdrop = document.querySelector(".journey-composer-backdrop.is-globe-picking");
          const composer = document.querySelector(".journey-composer");
          const state = (element) => element instanceof HTMLElement ? {
            className: element.className,
            visibility: getComputedStyle(element).visibility,
            opacity: getComputedStyle(element).opacity,
            pointerEvents: getComputedStyle(element).pointerEvents,
            transitionProperty: getComputedStyle(element).transitionProperty,
            transitionDuration: getComputedStyle(element).transitionDuration,
          } : null;
          return { backdrop: state(backdrop), composer: state(composer) };
        });
        throw new Error(`Globe pick isolation did not settle: ${JSON.stringify(pickState)}`, { cause: error });
      }
      console.error(`[qa-post-login] final:${viewportLabel}:globe-pick-ready`);
      const particleCanvas = page.locator('canvas[data-three-scene="particle-earth"]');
      const canvasPick = await particleCanvas.evaluate((canvas) => {
        const rect = canvas.getBoundingClientRect();
        const clientX = rect.left + rect.width / 2;
        const clientY = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(clientX, clientY);
        const hitOwned = hit === canvas || canvas.contains(hit);
        if (hitOwned) {
          canvas.dispatchEvent(new PointerEvent("pointerup", {
            bubbles: true,
            cancelable: true,
            clientX,
            clientY,
            button: 0,
            buttons: 0,
            isPrimary: true,
            pointerId: 4242,
            pointerType: "mouse",
          }));
        }
        return {
          hitOwned,
          width: rect.width,
          height: rect.height,
          hitTag: hit?.tagName ?? null,
          hitClass: hit instanceof Element ? hit.getAttribute("class") : null,
          hitId: hit instanceof Element ? hit.id : null,
          hitParentClass: hit?.parentElement?.getAttribute("class") ?? null,
        };
      });
      if (!canvasPick.hitOwned || canvasPick.width <= 0 || canvasPick.height <= 0) {
        throw new Error(`Final acceptance globe canvas is not pickable: ${JSON.stringify(canvasPick)}`);
      }
      console.error(`[qa-post-login] final:${viewportLabel}:globe-pick-hit`);
      // The pick returns to the Location task it was started from; the Route
      // Point list it added to lives on the primary surface, so the flow goes
      // back there before reading it.
      await page.waitForFunction(() => (
        !document.querySelector(".living-atlas")?.classList.contains("is-globe-picking")
      ), null, { timeout: 8_000 });
      await leaveComposerTask(page);
      await page.waitForFunction(() => (
        document.querySelectorAll(".journey-route-draft > li:not(.is-empty)").length === 2
      ), null, { timeout: 8_000 });
      await page.getByText("已根据坐标识别为「FINAL QA GLOBE PICK」，可继续修改。").waitFor({
        state: "visible",
        timeout: 5_000,
      });
      console.error(`[qa-post-login] final:${viewportLabel}:reverse-geocode-ready`);
      // #375: whole-journey media is organised in the media task on compact
      // mobile; the save action stays reachable from every task.
      await openComposerTask(page, "media");
      await page.locator(".journey-media-picker input[type=file]").setInputFiles({
        name: `final-${viewportLabel}.png`,
        mimeType: "image/png",
        buffer: Buffer.from(`final-acceptance-${viewportLabel}`),
      });
      await leaveComposerTask(page);
      console.error(`[qa-post-login] final:${viewportLabel}:upload-started`);
      await activateControl(
        page.getByRole("button", { name: "保存到星球" }),
        "save journey control",
      );
      await page.locator(".journey-composer").waitFor({ state: "detached", timeout: 15_000 });
      if (
        uploadStartCount !== 1
        || uploadPartUrlCount !== 1
        || uploadPartPutCount !== 1
        || uploadCompleteCount !== 1
      ) {
        throw new Error(`Multipart upload chain failed: ${JSON.stringify({ uploadStartCount, uploadPartUrlCount, uploadPartPutCount, uploadCompleteCount })}`);
      }
      console.error(`[qa-post-login] final:${viewportLabel}:upload-complete`);
      await page.getByText("旅程已抵达你的私人图谱。").waitFor({ state: "visible", timeout: 5_000 });
      console.error(`[qa-post-login] final:${viewportLabel}:journey-saved`);
      await page.waitForFunction((expectedTitle) => (
        document.querySelector(".mobile-v2__journey-chip")?.textContent?.includes(expectedTitle) ?? false
      ), `FINAL CREATED ${viewportLabel}`, { timeout: 8_000 });
      console.error(`[qa-post-login] final:${viewportLabel}:active-journey-verified`);

      const finalState = await page.evaluate(() => ({
        overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth),
        overflowY: Math.max(0, document.documentElement.scrollHeight - innerHeight),
        particleCanvases: document.querySelectorAll('canvas[data-three-scene="particle-earth"]').length,
        earthStage: document.querySelector("[data-persistent-earth-host]")?.getAttribute("data-stage") ?? null,
        activeTitle: document.querySelector(".mobile-v2__journey-copy strong")?.textContent?.trim() ?? "",
      }));
      const unexpectedErrors = [...consoleErrors, ...pageErrors].filter((message) => (
        !message.includes("favicon")
        && !message.includes("play()")
      ));
      const flowFailed = journeyPostCount !== 1
        || uploadStartCount !== 1
        || uploadPartUrlCount !== 1
        || uploadPartPutCount !== 1
        || uploadCompleteCount !== 1
        || !createdJourney
        || createdJourney.routePoints.length !== 2
        || createdJourney.media.length !== 1
        || finalState.overflowX > 0
        || finalState.overflowY > 0
        || finalState.particleCanvases !== 1
        || finalState.earthStage !== "atlas"
        || finalState.activeTitle !== `FINAL CREATED ${viewportLabel}`
        || unexpectedErrors.length > 0;
      results.push({
        name: `final-acceptance-mobile-${viewportLabel}`,
        cinematic,
        playbackLayout,
        composerLayout,
        journeyPostCount,
        uploadStartCount,
        uploadPartUrlCount,
        uploadPartPutCount,
        uploadCompleteCount,
        createdJourney: createdJourney ? {
          id: createdJourney.id,
          title: createdJourney.title,
          routePointCount: createdJourney.routePoints.length,
          mediaCount: createdJourney.media.length,
        } : null,
        finalState,
        errors: unexpectedErrors,
        failed: flowFailed,
      });
      if (flowFailed) failed = true;
      else console.error(`[qa-post-login] final:${viewportLabel}:final-pass`);
    } catch (error) {
      failed = true;
      const playbackSnapshot = await page.evaluate(() => {
        const playback = document.querySelector(".journey-playback");
        const media = playback?.querySelector(".journey-playback__media");
        return {
          phase: playback?.getAttribute("data-playback-phase") ?? null,
          step: playback?.getAttribute("data-playback-step") ?? null,
          intent: playback?.getAttribute("data-playback-intent") ?? null,
          chapterPoint: playback?.querySelector("[data-chapter-point]")?.getAttribute("data-chapter-point") ?? null,
          paused: playback?.classList.contains("is-paused") ?? null,
          requested: media?.getAttribute("data-requested-asset") ?? null,
          current: media?.querySelector('[data-media-asset][aria-hidden="false"]')?.getAttribute("data-media-asset") ?? null,
          presented: media?.getAttribute("data-presented-asset") ?? null,
          presentation: media?.getAttribute("data-media-presentation") ?? null,
          hold: playback?.getAttribute("data-playback-hold") ?? null,
          presentationHold: playback?.getAttribute("data-playback-presentation-hold") ?? null,
        };
      }).catch((snapshotError) => ({ error: String(snapshotError) }));
      results.push({
        name: `final-acceptance-mobile-${viewportLabel}`,
        failed: true,
        error: error instanceof Error ? error.stack ?? error.message : String(error),
        playbackSnapshot,
        consoleErrors,
        pageErrors,
        failedRequests,
      });
    } finally {
      await context.close();
    }
  }
}

async function verifyTransientJourneyFocus() {
  console.error("[qa-post-login] transient journey focus");
  const runCase = async (animated) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    try {
      const suffix = animated ? "&qaMotion=animate" : "";
      await page.goto(`${origin}/?qaState=journey-routes${suffix}`, { waitUntil: "domcontentloaded" });
      const host = page.locator('[data-scene-ready="true"]');
      await host.waitFor({ timeout: 20_000 });
      await page.waitForFunction(() => {
        const debug = window.__particleEarthDebug?.();
        return debug
          && Math.abs(debug.positionX - 0.7) < 0.001
          && Math.abs(debug.positionY + 0.23) < 0.001;
      }, null, { timeout: 8_000 });
      const positionBefore = await page.evaluate(() => {
        const debug = window.__particleEarthDebug?.();
        return { x: debug?.positionX ?? 0, y: debug?.positionY ?? 0 };
      });
      await page.locator('[data-qa-route="qa-route-night-train"]').click();
      await page.waitForFunction(() => (
        document.querySelector(".particle-earth-scene")?.getAttribute("data-route-focus-phase") === "settled"
      ), null, { timeout: 12_000 });
      const arrived = await page.evaluate(() => {
        const scene = document.querySelector(".particle-earth-scene");
        const debug = window.__particleEarthDebug?.();
        return {
          arrivalX: Number(scene?.getAttribute("data-focus-arrival-x")),
          arrivalY: Number(scene?.getAttribute("data-focus-arrival-y")),
          centerX: Number(scene?.getAttribute("data-focus-arrival-center-x")),
          centerY: Number(scene?.getAttribute("data-focus-arrival-center-y")),
          targetX: Number(scene?.getAttribute("data-focus-target-x")),
          targetY: Number(scene?.getAttribute("data-focus-target-y")),
          positionX: debug?.positionX ?? 0,
          positionY: debug?.positionY ?? 0,
          rotationX: debug?.rotationX ?? 0,
          rotationY: debug?.rotationY ?? 0,
        };
      });
      const arrivalError = Math.hypot(
        arrived.arrivalX - arrived.centerX,
        arrived.arrivalY - arrived.centerY,
      );
      const positionArrivalDelta = Math.hypot(
        arrived.positionX - positionBefore.x,
        arrived.positionY - positionBefore.y,
      );
      if (arrivalError > 4 || positionArrivalDelta > 0.002 || pageErrors.length > 0) {
        throw new Error(`Transient focus arrival failed: ${JSON.stringify({ arrivalError, positionArrivalDelta, pageErrors })}`);
      }
      let release = null;
      if (animated) {
        // The arrival should stay still during the intentional inactivity hold.
        await page.waitForTimeout(5_000);
        const held = await page.evaluate(() => {
          const debug = window.__particleEarthDebug?.();
          return {
            rotationX: debug?.rotationX ?? 0,
            rotationY: debug?.rotationY ?? 0,
            positionX: debug?.positionX ?? 0,
            positionY: debug?.positionY ?? 0,
          };
        });
        const holdRotationDelta = Math.hypot(
          held.rotationX - arrived.rotationX,
          held.rotationY - arrived.rotationY,
        );
        const holdPositionDelta = Math.hypot(
          held.positionX - arrived.positionX,
          held.positionY - arrived.positionY,
        );
        if (holdRotationDelta > 0.01 || holdPositionDelta > 0.002) {
          throw new Error(`Transient focus hold failed: ${JSON.stringify({ held, arrived, holdPositionDelta, holdRotationDelta })}`);
        }

        // After the 20s hold, X recovery and Y idle rotation must enter through
        // one shared release phase. Sample the angular-velocity vector while the
        // globe is still tilted so QA catches any axis-only ownership handoff.
        await page.waitForFunction(({ startRotationX, startRotationY }) => {
          const debug = window.__particleEarthDebug?.();
          return Boolean(
            debug
            && Math.abs(debug.rotationX - startRotationX) > 0.01
            && Math.abs(debug.rotationY - startRotationY) > 0.001,
          );
        }, {
          startRotationX: held.rotationX,
          startRotationY: held.rotationY,
        }, { timeout: 20_000 });
        const releaseSamples = [];
        for (let sampleIndex = 0; sampleIndex < 8; sampleIndex += 1) {
          releaseSamples.push(await page.evaluate(() => {
            const debug = window.__particleEarthDebug?.();
            return {
              at: performance.now(),
              rotationX: debug?.rotationX ?? 0,
              rotationY: debug?.rotationY ?? 0,
            };
          }));
          await page.waitForTimeout(120);
        }
        const releaseVelocities = releaseSamples.slice(1).map((sample, index) => {
          const previous = releaseSamples[index];
          const seconds = Math.max(0.001, (sample.at - previous.at) / 1_000);
          return {
            x: (sample.rotationX - previous.rotationX) / seconds,
            y: (sample.rotationY - previous.rotationY) / seconds,
          };
        });
        for (const velocity of releaseVelocities) {
          // X recovery may legitimately reach upright before this sampling
          // window begins (especially when the frozen arrival composition is
          // already close to upright). The wait above already proves that X
          // and Y both participated in the shared release. From here, require
          // the continuing idle Y motion without treating completed X recovery
          // as an axis-ownership regression.
          if (Math.abs(velocity.y) < 0.001) {
            throw new Error(`Transient focus release lost idle motion: ${JSON.stringify({ releaseSamples, releaseVelocities })}`);
          }
        }
        for (let velocityIndex = 1; velocityIndex < releaseVelocities.length; velocityIndex += 1) {
          const previous = releaseVelocities[velocityIndex - 1];
          const current = releaseVelocities[velocityIndex];
          const previousAngle = Math.atan2(previous.y, previous.x);
          const currentAngle = Math.atan2(current.y, current.x);
          const angleDelta = Math.abs(Math.atan2(
            Math.sin(currentAngle - previousAngle),
            Math.cos(currentAngle - previousAngle),
          ));
          const previousSpeed = Math.hypot(previous.x, previous.y);
          const currentSpeed = Math.hypot(current.x, current.y);
          if (angleDelta > Math.PI / 5 || Math.abs(currentSpeed - previousSpeed) > 0.12) {
            throw new Error(`Transient focus angular velocity was discontinuous: ${JSON.stringify({ releaseSamples, releaseVelocities, velocityIndex, angleDelta, previousSpeed, currentSpeed })}`);
          }
        }

        // CI can render this anti-jump release at a low frame rate; each frame
        // intentionally advances by at most 50ms, so preserve the same motion
        // contract while allowing enough wall-clock time for convergence.
        // The same release must eventually converge to the upright 2°/s idle orbit.
        await page.waitForFunction(() => {
          const debug = window.__particleEarthDebug?.();
          return Boolean(
            debug
            && Math.abs(debug.rotationX) < 0.002
            && debug.idleReleasePhase >= 0.99,
          );
        }, null, { timeout: 20_000 });
        const upright = await page.evaluate(() => {
          const debug = window.__particleEarthDebug?.();
          return {
            at: performance.now(),
            rotationY: debug?.rotationY ?? 0,
            positionX: debug?.positionX ?? 0,
            positionY: debug?.positionY ?? 0,
          };
        });
        await page.waitForTimeout(1_000);
        const idleSample = await page.evaluate(() => {
          const debug = window.__particleEarthDebug?.();
          return {
            at: performance.now(),
            rotationY: debug?.rotationY ?? 0,
          };
        });
        const idleSeconds = Math.max(0.001, (idleSample.at - upright.at) / 1_000);
        const idleRateDegrees = Math.abs(
          (idleSample.rotationY - upright.rotationY) * 180 / Math.PI / idleSeconds,
        );
        if (idleRateDegrees < 1.5 || idleRateDegrees > 2.5) {
          throw new Error(`Transient focus idle convergence failed: ${JSON.stringify({ upright, idleSample, idleRateDegrees })}`);
        }
        release = await page.evaluate(() => {
          const scene = document.querySelector(".particle-earth-scene");
          const debug = window.__particleEarthDebug?.();
          return {
            targetX: Number(scene?.getAttribute("data-focus-target-x")),
            targetY: Number(scene?.getAttribute("data-focus-target-y")),
            positionX: debug?.positionX ?? 0,
            positionY: debug?.positionY ?? 0,
            rotationY: debug?.rotationY ?? 0,
          };
        });
        const releaseDrift = Math.hypot(
          release.targetX - arrived.arrivalX,
          release.targetY - arrived.arrivalY,
        );
        const releasePositionDelta = Math.hypot(
          release.positionX - arrived.positionX,
          release.positionY - arrived.positionY,
        );
        if (
          releaseDrift < 5
          || releasePositionDelta > 0.002
          || Math.abs(release.rotationY - upright.rotationY) <= 0.02
        ) {
          throw new Error(`Transient focus release failed: ${JSON.stringify({ releaseDrift, releasePositionDelta, arrived, upright, release })}`);
        }
      }
      results.push({
        name: animated ? "transient-journey-focus-animated" : "transient-journey-focus-reduced-motion",
        arrivalError,
        positionArrivalDelta,
        release,
        failed: false,
      });
    } catch (error) {
      failed = true;
      results.push({
        name: animated ? "transient-journey-focus-animated" : "transient-journey-focus-reduced-motion",
        failed: true,
        error: error instanceof Error ? error.stack ?? error.message : String(error),
        pageErrors,
      });
    } finally {
      await page.close();
    }
  };
  await runCase(false);
  await runCase(true);
}

try {
  if (finalAcceptanceOnly) {
    await verifyFinalAcceptanceMobileFlow();
  } else if (atlasShellOnly) {
    await verifyAtlasShell();
  } else {
    await verifyAtlasShell();
    await verifyMobileV2InteractionContract();
    await verifyMobileJourneySheetHandle();
    await verifyMobileStoryInertOwnership();
    await verifyComposerMediaActions();
    await verifyComposerGlobeRoundTrip();
    await verifyTransientJourneyFocus();
    await verifyAccountDock();
  }
} catch (error) {
  // The accumulated results are this lane's only diagnostic record; a thrown
  // step must not take them down with it (#439). Print first, then rethrow so
  // the original failure and the non-zero exit are unchanged.
  console.log(JSON.stringify(results, null, 2));
  throw error;
} finally {
  await browser.close();
}

console.log(JSON.stringify(results, null, 2));
if (failed) process.exitCode = 1;
