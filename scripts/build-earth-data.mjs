import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";
import {
  COASTLINE_LOD_VERTEX_BUDGET,
  PARTICLE_BASE_LAND_SOURCE,
  PARTICLE_REFINEMENT_LAND_SOURCE,
  rasterizeLandMask,
  readLandPolygons,
  sampleGlobalLandPositions,
} from "../src/scene/earthLandData.ts";
import { GEOGRAPHIC_SURFACE_RADIUS, buildSphericalRingSegments } from "../src/scene/geo.ts";
import { QUALITY_PROFILE } from "../src/scene/renderBudget.ts";

const directory = "/earth/generated/";
const manifestId = "virtual:earth-assets";
const resolvedManifestId = "\0" + manifestId;

function encodeRings(rings) {
  // Float64 preserves the source coordinates for the existing regional
  // clipping and vertex selection. This larger asset loads only on zoom.
  const words = 1 + rings.length + rings.reduce((sum, ring) => sum + ring.length * 2, 0);
  const buffer = Buffer.alloc(words * 8);
  let offset = buffer.writeDoubleLE(rings.length);
  for (const ring of rings) {
    offset = buffer.writeDoubleLE(ring.length, offset);
    for (const [lon, lat] of ring) {
      offset = buffer.writeDoubleLE(lon, offset);
      offset = buffer.writeDoubleLE(lat, offset);
    }
  }
  return buffer;
}

export async function buildEarthData(root) {
  const base = PARTICLE_BASE_LAND_SOURCE;
  const refinement = PARTICLE_REFINEMENT_LAND_SOURCE;
  const readPublic = (path) => readFile(resolve(root, "public" + path));
  const [baseJson, refinementJson, cityJson] = await Promise.all([
    readPublic(base.path),
    readPublic(refinement.path),
    readPublic("/earth/cities.json"),
  ]);
  const basePolygons = readLandPolygons(JSON.parse(baseJson));
  const refinementPolygons = readLandPolygons(JSON.parse(refinementJson));

  const makeMask = (polygons, { maskWidth, maskHeight }) => rasterizeLandMask(
    createCanvas(maskWidth, maskHeight).getContext("2d"),
    polygons,
    maskWidth,
    maskHeight,
  );

  const assets = new Map();
  const emit = (name, source, extension = "bin") => {
    const hash = createHash("sha256").update(source).digest("hex").slice(0, 20);
    const path = `${directory}${name}.${hash}.${extension}`;
    if (!assets.has(path)) {
      assets.set(path, { source, gzip: gzipSync(source, { level: 9 }) });
    }
    return path;
  };

  const emitPositions = (name, positions) => {
    const source = Buffer.alloc(positions.byteLength);
    for (let index = 0; index < positions.length; index += 1) {
      source.writeFloatLE(positions[index], index * 4);
    }
    return emit(name, source);
  };

  const baseMask = makeMask(basePolygons, base);
  const particles = {};
  const attempts = {};
  for (const [quality, { particleCount }] of Object.entries(QUALITY_PROFILE)) {
    const sampled = sampleGlobalLandPositions(baseMask, base.maskWidth, base.maskHeight, particleCount);
    particles[quality] = emitPositions(`particles-${quality}`, sampled.positions);
    attempts[quality] = sampled.attempts;
  }

  const baseRings = basePolygons.flat();
  const refinementRings = refinementPolygons.flat();
  const coastlinePositions = (rings, budget) => buildSphericalRingSegments(rings, GEOGRAPHIC_SURFACE_RADIUS, budget);
  const coastline = Object.fromEntries(Object.entries(COASTLINE_LOD_VERTEX_BUDGET).map(([lod, budget]) => (
    [lod, emitPositions("coastline", coastlinePositions(baseRings, budget))]
  )));
  coastline.detailedMid = emitPositions("coastline", coastlinePositions(refinementRings, COASTLINE_LOD_VERTEX_BUDGET.mid));

  const { cities } = JSON.parse(cityJson);
  const capitals = cities.filter(({ r }) => Number.isFinite(Number(r)) && Number(r) <= 1);
  const cityCapitals = emit("city-capitals", Buffer.from(JSON.stringify({ cities: capitals })), "json");
  const coastlineRings = emit("coastline-rings", encodeRings(refinementRings));
  const refinementMask = emit("land-mask", makeMask(refinementPolygons, refinement));

  const baseline = [baseJson, refinementJson, cityJson];
  const startup = Object.fromEntries(Object.entries(particles).map(([quality, path]) => {
    const paths = new Set([path, ...Object.values(coastline), cityCapitals]);
    const payloads = [...paths].map((assetPath) => assets.get(assetPath));
    return [quality, {
      bytes: payloads.reduce((sum, { source }) => sum + source.length, 0),
      gzipBytes: payloads.reduce((sum, { gzip }) => sum + gzip.length, 0),
      landTestsRemoved: attempts[quality],
    }];
  }));

  return {
    assets,
    manifest: { particles, coastline, coastlineRings, refinementMask, cityCapitals },
    stats: {
      before: {
        bytes: baseline.reduce((sum, source) => sum + source.length, 0),
        gzipBytes: baseline.reduce((sum, source) => sum + gzipSync(source, { level: 9 }).length, 0),
      },
      after: startup,
    },
  };
}

export function earthAssetsPlugin({ publicRoot, precompressed = true } = {}) {
  let root;
  let generated;
  const getAssets = () => generated ??= buildEarthData(root);

  return {
    name: "earth-assets",
    configResolved(config) {
      root = publicRoot ?? config.root;
    },
    resolveId(id) {
      if (id === manifestId) return resolvedManifestId;
    },
    async load(id) {
      if (id !== resolvedManifestId) return;
      const { manifest } = await getAssets();
      return `export default ${JSON.stringify(manifest)};`;
    },
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const path = request.url?.split("?", 1)[0];
        if (!path?.startsWith(directory)) return next();
        try {
          const { assets } = await getAssets();
          const asset = assets.get(path);
          if (!asset) {
            response.statusCode = 404;
            return response.end();
          }
          response.setHeader("Content-Type", path.endsWith(".json") ? "application/json" : "application/octet-stream");
          response.setHeader("Content-Length", asset.source.length);
          response.end(asset.source);
        } catch (error) {
          next(error);
        }
      });
    },
    async generateBundle() {
      const { assets, stats } = await getAssets();
      for (const [path, { source, gzip }] of assets) {
        const fileName = path.slice(1);
        this.emitFile({ type: "asset", fileName, source });
        if (precompressed) this.emitFile({ type: "asset", fileName: `${fileName}.gz`, source: gzip });
      }
      this.info(`Earth startup payloads (excluding worker JS, textures, and headers): ${JSON.stringify(stats)}`);
    },
  };
}
