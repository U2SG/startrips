import { writeFile } from "node:fs/promises";

const DEFAULT_ORIGIN = "http://127.0.0.1:4173";

export function qaOrigin(...envKeys) {
  for (const key of envKeys.length ? envKeys : ["QA_ORIGIN"]) {
    if (process.env[key] !== undefined) return process.env[key];
  }
  return DEFAULT_ORIGIN;
}

export const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800, compact: false },
  { name: "portrait-phone", width: 390, height: 844, compact: true },
  { name: "phone-landscape", width: 932, height: 430, compact: true },
];

export const CLASSIC_PREFERENCES = {
  "media-presentation": { style: "classic" },
  "earth-experience": { earthExperience: "default", revision: 0, updatedAt: null },
};

export const ONE_PIXEL_GIF = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";
export const ONE_PIXEL_SVG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/%3E";

export function fixtureJourney({ id, title, startedOn, routePoints, ...fields }) {
  const midnight = `${startedOn}T00:00:00.000Z`;
  return {
    id,
    atlasId: "qa-atlas",
    title,
    startedOn,
    endedOn: null,
    note: "",
    lightColor: "#77c8c2",
    lightEffect: null,
    coverMediaAssetId: null,
    revision: 1,
    createdByUserId: "qa-user",
    createdAt: midnight,
    updatedAt: midnight,
    routePoints,
    media: [],
    ...fields,
  };
}

const API_ROUTES = {
  session: "auth/get-session",
  journeys: "journeys",
  assets: "uploads/assets/*/read-url",
  atlas: "atlases/current",
  capabilities: "intents/capabilities",
};

/**
 * Install only the supplied page-level stubs, in the order supplied. A payload
 * factory runs for each request. Lanes can still register their own Playwright
 * handlers for method branching, delays, errors, or narrower URL patterns.
 */
export async function stubApi(page, options) {
  const json = (path, value, key) => page.route(`**/api/${path}`, (route) => {
    const payload = typeof value === "function" ? value(route) : value;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(key ? { [key]: payload } : payload),
    });
  });

  for (const [key, value] of Object.entries(options)) {
    if (key === "preferences") {
      for (const [name, payload] of Object.entries(value)) {
        await json(`account-preferences/${name}`, payload);
      }
    } else if (key === "homeBases") {
      for (const [field, payload] of Object.entries(value)) {
        await json(field === "periods" ? "home-bases" : "home-bases/dismissal", payload, field);
      }
    } else {
      await json(API_ROUTES[key], value, key === "journeys" ? "journeys" : undefined);
    }
  }
}

async function printEvidence(evidence) {
  return new Promise((resolve, reject) => {
    process.stdout.write(`${JSON.stringify(evidence(), null, 2)}\n`, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

/** Run a scenario with a live check array and preserve partial evidence on failure. */
export async function runLane(name, fn, {
  browser,
  checks = [],
  evidence = () => checks,
  evidencePath,
  beforeClose,
  reportOnSuccess = true,
}) {
  let stepFailed = false;
  try {
    await fn(checks);
  } catch (error) {
    stepFailed = true;
    await printEvidence(evidence).catch((reportError) => console.error(`[${name}] evidence:`, reportError));
    throw error;
  } finally {
    try {
      try {
        if (evidencePath) await writeFile(evidencePath, JSON.stringify(evidence(), null, 2));
        await beforeClose?.();
      } finally {
        await browser.close();
      }
    } catch (cleanupError) {
      if (!stepFailed) {
        await printEvidence(evidence).catch((reportError) => console.error(`[${name}] evidence:`, reportError));
        throw cleanupError;
      }
      console.error(`[${name}] cleanup:`, cleanupError);
    }
  }
  if (reportOnSuccess) await printEvidence(evidence);
}
