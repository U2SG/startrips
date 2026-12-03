import { GEOGRAPHIC_SURFACE_RADIUS, buildSeededSpherePoints, latLonToVector3 } from "./geo";

export const PARTICLE_BASE_LAND_SOURCE = {
  path: "/earth/ne_110m_land.geojson",
  vectorScale: "110m",
  maskWidth: 720,
  maskHeight: 360,
  maskDegreesPerPixel: 0.5,
} as const;

export const PARTICLE_REFINEMENT_LAND_SOURCE = {
  path: "/earth/ne_50m_land.geojson",
  vectorScale: "50m",
  maskWidth: 1440,
  maskHeight: 720,
  maskDegreesPerPixel: 0.25,
} as const;

export const COASTLINE_LOD_VERTEX_BUDGET = { far: 20_000, mid: 32_000, near: 52_000 } as const;

type LandPolygon = number[][][];
type LandCollection = {
  features: Array<{
    geometry: { type: "Polygon"; coordinates: LandPolygon }
      | { type: "MultiPolygon"; coordinates: LandPolygon[] }
      | null;
  }>;
};

export function readLandPolygons(collection: LandCollection): LandPolygon[] {
  return collection.features.flatMap(({ geometry }) => {
    if (!geometry) return [];
    return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  });
}

function unwrapRing(ring: number[][], width: number) {
  const points: Array<[number, number]> = [];
  let previousX: number | null = null;
  let offset = 0;

  ring.forEach(([lon, lat]) => {
    let x = ((lon + 180) / 360) * width + offset;
    if (previousX !== null && x - previousX > width / 2) {
      offset -= width;
      x -= width;
    } else if (previousX !== null && previousX - x > width / 2) {
      offset += width;
      x += width;
    }
    points.push([x, ((90 - lat) / 180) * (width / 2)]);
    previousX = x;
  });

  return points;
}

function drawPolygonMask(
  context: Pick<CanvasRenderingContext2D, "beginPath" | "moveTo" | "lineTo" | "closePath" | "fill">,
  polygon: number[][][],
  width: number,
) {
  for (const shift of [-width, 0, width]) {
    context.beginPath();
    polygon.forEach((ring) => {
      const points = unwrapRing(ring, width);
      points.forEach(([x, y], index) => {
        if (index === 0) context.moveTo(x + shift, y);
        else context.lineTo(x + shift, y);
      });
      context.closePath();
    });
    context.fill("evenodd");
  }
}

export function rasterizeLandMask(
  context: CanvasRenderingContext2D,
  polygons: LandPolygon[],
  width: number,
  height: number,
) {
  context.fillStyle = "#fff";
  for (const polygon of polygons) drawPolygonMask(context, polygon, width);

  // The sampler only observes whether alpha reaches 128. Store that one bit
  // per cell in row-major order instead of shipping four channels per pixel.
  const rgba = context.getImageData(0, 0, width, height).data;
  const mask = new Uint8Array(Math.ceil(width * height / 8));
  for (let cell = 0; cell < width * height; cell += 1) {
    if (rgba[cell * 4 + 3] >= 128) mask[cell >> 3] |= 1 << (cell & 7);
  }
  return mask;
}

export function isParticleLand(mask: Uint8Array, width: number, height: number, lat: number, lon: number) {
  const longitudeUnit = (((lon + 180) % 360) + 360) % 360 / 360;
  const x = Math.min(width - 1, Math.floor(longitudeUnit * width));
  const y = Math.min(height - 1, Math.max(0, Math.floor(((90 - lat) / 180) * height)));
  const cell = y * width + x;
  return (mask[cell >> 3] & (1 << (cell & 7))) !== 0;
}

export function sampleGlobalLandPositions(mask: Uint8Array, width: number, height: number, count: number) {
  const points = new Float32Array(count * 3);
  let accepted = 0;

  let attempt = 1;
  for (; accepted < count && attempt < count * 80; attempt += 1) {
    const longitudeUnit = (attempt * 0.7548776662466927 + 0.1387) % 1;
    const latitudeUnit = (attempt * 0.5698402909980532 + 0.4173) % 1;
    const lon = longitudeUnit * 360 - 180;
    const sphereY = latitudeUnit * 2 - 1;
    const lat = (Math.asin(sphereY) * 180) / Math.PI;
    if (!isParticleLand(mask, width, height, lat, lon)) continue;
    latLonToVector3(lat, lon, GEOGRAPHIC_SURFACE_RADIUS).toArray(points, accepted * 3);
    accepted += 1;
  }

  if (accepted < count) {
    const fallback = buildSeededSpherePoints(count - accepted, 7201);
    for (let index = 0; index < fallback.length; index += 1) {
      points[accepted * 3 + index] = fallback[index] * GEOGRAPHIC_SURFACE_RADIUS;
    }
  }

  return { positions: points, attempts: attempt - 1 };
}
