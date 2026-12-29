import { launchQaBrowser } from "./qa-browser.mjs";
import { setParticleZoom } from "./qa-particle-zoom.mjs";

const baseUrl = process.env.QA_BASE_URL ?? "http://127.0.0.1:4173";
const focus = { lat: 22.3193, lon: 114.1694 }; // Hong Kong / Shenzhen regional view.
const qaUrl = new URL(
  `/?qaState=journey-routes&qaQuality=high&qaFocusLat=${focus.lat}&qaFocusLon=${focus.lon}`,
  baseUrl,
).toString();
const browser = await launchQaBrowser({
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

async function debug(page) {
  return page.evaluate(() => window.__particleEarthDebug?.() ?? null);
}

function setZoom(page, targetZoom) {
  return setParticleZoom(page, targetZoom);
}

async function waitForRefinement(page, minimumCount) {
  await page.waitForFunction((minimum) => {
    const state = window.__particleEarthDebug?.();
    return Boolean(
      state
      && state.particleRefinementCount >= minimum
      && ["ready", "cached"].includes(state.particleRefinementBuild),
    );
  }, minimumCount, { timeout: 20_000 });
  return debug(page);
}

const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
});
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
const earthRequests = new Set();
page.on("request", (request) => {
  const { pathname } = new URL(request.url());
  if (pathname.startsWith("/earth/")) earthRequests.add(pathname);
});
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => pageErrors.push(error.message));
await page.route("**/api/auth/get-session", (route) => route.fulfill({
  status: 200,
  contentType: "application/json",
  body: "null",
}));

try {
  await page.goto(qaUrl, { waitUntil: "domcontentloaded" });
  await page.locator('[data-scene-ready="true"]').waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => Boolean(window.__particleEarthDebug?.()));
  await page.waitForTimeout(250);

  const one = await setZoom(page, 1);
  const startupRequests = [...earthRequests];
  if (startupRequests.some((path) => /(?:cities\.json|\.geojson|land-mask\.|coastline-rings\.)/.test(path))) {
    throw new Error(`Unexpected Earth startup requests: ${JSON.stringify(startupRequests)}`);
  }

  const twoZoom = await setZoom(page, 2);
  const twoExpected = Math.max(1, Math.floor(twoZoom.particleRefinementCap * 0.2));
  const two = await waitForRefinement(page, twoExpected);
  const threeZoom = await setZoom(page, 3);
  const threeExpected = Math.max(two.particleRefinementCount + 1, Math.floor(threeZoom.particleRefinementCap * 0.9));
  const three = await waitForRefinement(page, threeExpected);

  // Compare the generated data to the original browser Canvas pipeline.
  // Skia versions may classify a small number of antialiased boundary cells
  // differently; the source, sampling sequence, and geometry remain the same.
  const parity = await page.evaluate(async () => {
    const [
      { earthAssets, loadEarthAsset },
      {
        PARTICLE_BASE_LAND_SOURCE, PARTICLE_REFINEMENT_LAND_SOURCE, COASTLINE_LOD_VERTEX_BUDGET,
        isParticleLand, rasterizeLandMask, readLandPolygons, sampleGlobalLandPositions,
      },
      { buildSphericalRingSegments, GEOGRAPHIC_SURFACE_RADIUS },
      { QUALITY_PROFILE },
      { buildRegionalLandSample, PARTICLE_REFINEMENT_CAPS, resolveParticleRefinementRegion },
    ] = await Promise.all([
      import("/src/scene/earthAssetLoader.ts"),
      import("/src/scene/earthLandData.ts"),
      import("/src/scene/geo.ts"),
      import("/src/scene/renderBudget.ts"),
      import("/src/scene/particleSpatialLod.ts"),
    ]);
    const rasterize = async ({ path, maskWidth, maskHeight }) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`Missing reference geometry: ${path}`);
      const polygons = readLandPolygons(await response.json());
      const canvas = document.createElement("canvas");
      canvas.width = maskWidth;
      canvas.height = maskHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      return { mask: rasterizeLandMask(context, polygons, maskWidth, maskHeight), rings: polygons.flat() };
    };
    const [base, refinement, binaryMask] = await Promise.all([
      rasterize(PARTICLE_BASE_LAND_SOURCE),
      rasterize(PARTICLE_REFINEMENT_LAND_SOURCE),
      fetch(earthAssets.refinementMask).then(async (response) => {
        if (!response.ok) throw new Error("Missing refinement mask");
        return new Uint8Array(await response.arrayBuffer());
      }),
    ]);
    if (binaryMask?.length !== refinement.mask.length) throw new Error("Missing or invalid refinement mask");
    let differentCells = 0;
    for (let index = 0; index < binaryMask.length; index += 1) {
      let difference = binaryMask[index] ^ refinement.mask[index];
      while (difference) {
        difference &= difference - 1;
        differentCells += 1;
      }
    }
    const refinementCoverageDifference = differentCells / (
      PARTICLE_REFINEMENT_LAND_SOURCE.maskWidth * PARTICLE_REFINEMENT_LAND_SOURCE.maskHeight
    );

    // Both paths must produce identical particle coordinates and LOD order,
    // including after a different request for the same region is cancelled.
    const region = resolveParticleRefinementRegion({ lat: 22.3193, lon: 114.1694 });
    const { maskWidth: refinementWidth, maskHeight: refinementHeight } = PARTICLE_REFINEMENT_LAND_SOURCE;
    for (const count of Object.values(PARTICLE_REFINEMENT_CAPS)) {
      const request = { kind: "land", path: earthAssets.refinementMask, region, count };
      const controller = new AbortController();
      const stale = loadEarthAsset(request, controller.signal);
      const fresh = loadEarthAsset(request);
      controller.abort();
      if ((await stale) !== null) throw new Error("Cancelled sample was delivered");
      const actual = await fresh;
      const expected = await buildRegionalLandSample({
        region, count,
        isLand: (lat, lon) => isParticleLand(binaryMask, refinementWidth, refinementHeight, lat, lon),
        shouldContinue: () => true,
        yieldControl: async () => {},
      });
      for (const key of ["positions", "lodThresholds"]) {
        const values = actual?.[key];
        if (!values?.length || values.length !== expected[key].length
          || !values.every((value, index) => Object.is(value, expected[key][index]))) {
          throw new Error(`Worker changed ${key} at particle cap ${count}`);
        }
      }
    }

    const positionKey = (positions, index) => (
      `${positions[index].toFixed(6)}:${positions[index + 1].toFixed(6)}:${positions[index + 2].toFixed(6)}`
    );
    const particleOverlap = {};
    for (const [quality, { particleCount }] of Object.entries(QUALITY_PROFILE)) {
      const { maskWidth, maskHeight } = PARTICLE_BASE_LAND_SOURCE;
      const { positions } = sampleGlobalLandPositions(base.mask, maskWidth, maskHeight, particleCount);
      const binary = await loadEarthAsset({ kind: "positions", path: earthAssets.particles[quality] });
      if (binary?.length !== positions.length) throw new Error(`Invalid particle count for ${quality}`);
      const expected = new Set();
      for (let index = 0; index < positions.length; index += 3) expected.add(positionKey(positions, index));
      let overlap = 0;
      for (let index = 0; index < binary.length; index += 3) {
        if (expected.has(positionKey(binary, index))) overlap += 1;
      }
      particleOverlap[quality] = overlap / particleCount;
    }

    const coastlineMatch = {};
    for (const [lod, path] of Object.entries(earthAssets.coastline)) {
      const detailed = lod === "detailedMid";
      const expected = buildSphericalRingSegments(
        detailed ? refinement.rings : base.rings,
        GEOGRAPHIC_SURFACE_RADIUS,
        COASTLINE_LOD_VERTEX_BUDGET[detailed ? "mid" : lod],
      );
      const binary = await loadEarthAsset({ kind: "positions", path });
      coastlineMatch[lod] = binary?.length === expected.length
        && binary.every((value, index) => Math.abs(value - expected[index]) <= 1e-7);
    }
    return { refinementCoverageDifference, particleOverlap, coastlineMatch };
  });

  const result = {
    baseUrl,
    startupRequests,
    parity,
    focus,
    one: {
      zoom: one.zoom,
      semanticLod: one.semanticLod,
      baseCount: one.particleBaseCount,
      refinementCount: one.particleRefinementCount,
    },
    two: {
      zoom: two.zoom,
      semanticLod: two.semanticLod,
      baseCount: two.particleBaseCount,
      refinementCount: two.particleRefinementCount,
      refinementCap: two.particleRefinementCap,
      region: two.particleRefinementRegion,
      build: two.particleRefinementBuild,
    },
    three: {
      zoom: three.zoom,
      semanticLod: three.semanticLod,
      baseCount: three.particleBaseCount,
      refinementCount: three.particleRefinementCount,
      refinementCap: three.particleRefinementCap,
      region: three.particleRefinementRegion,
      build: three.particleRefinementBuild,
    },
    source: three.particleLandSource,
    consoleErrors,
    pageErrors,
  };

  const sameRegion = two.particleRefinementRegion?.key === three.particleRefinementRegion?.key;
  const regionNearFocus = three.particleRefinementRegion
    && Math.abs(three.particleRefinementRegion.center.lat - focus.lat) <= 18
    && Math.abs(three.particleRefinementRegion.center.lon - focus.lon) <= 18;
  const bounded = three.particleRefinementCap <= 9_000
    && three.particleRefinementCap < three.particleBaseCount;
  if (
    one.particleRefinementCount !== 0
    || two.particleRefinementCount <= one.particleRefinementCount
    || three.particleRefinementCount <= two.particleRefinementCount
    || three.particleRefinementCount > three.particleRefinementCap
    || !sameRegion
    || !regionNearFocus
    || !bounded
    || !three.particleLandSource.includes("ne_50m_land.geojson@50m;mask=1440x720")
    || parity.refinementCoverageDifference > 0.001
    || Object.values(parity.particleOverlap).some((overlap) => overlap < 0.995)
    || Object.values(parity.coastlineMatch).some((match) => !match)
    || consoleErrors.length > 0
    || pageErrors.length > 0
  ) {
    throw new Error(`Particle spatial LOD QA failed: ${JSON.stringify(result)}`);
  }

  console.log(JSON.stringify(result, null, 2));
} finally {
  await context.close();
  await browser.close();
}
