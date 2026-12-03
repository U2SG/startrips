/// <reference lib="webworker" />
import type { EarthAssetMessage, EarthAssetResult } from "./earthAssetLoader";
import { PARTICLE_REFINEMENT_LAND_SOURCE } from "./earthLandData";

const scope = self as unknown as DedicatedWorkerGlobalScope;

async function fetchBinary(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Earth asset unavailable: ${response.status}`);
  return response.arrayBuffer();
}

let ringsRequest: Promise<number[][][]> | null = null;
let retryRingsAt = 0;

function loadRings(path: string) {
  if (ringsRequest && Date.now() >= retryRingsAt && retryRingsAt !== 0) {
    retryRingsAt = 0;
    ringsRequest = null;
  }
  ringsRequest ??= fetchBinary(path).then((buffer) => {
    const data = new DataView(buffer);
    const count = data.getFloat64(0, true);
    if (!Number.isInteger(count) || count < 1 || count > buffer.byteLength / 8) {
      throw new Error("Invalid coastline ring count");
    }
    let offset = 8;
    const rings: number[][][] = [];
    for (let index = 0; index < count; index += 1) {
      const length = data.getFloat64(offset, true);
      offset += 8;
      if (!Number.isInteger(length) || length < 0 || length > (buffer.byteLength - offset) / 16) {
        throw new Error("Invalid coastline ring length");
      }
      const ring: number[][] = [];
      for (let point = 0; point < length; point += 1) {
        ring.push([data.getFloat64(offset, true), data.getFloat64(offset + 8, true)]);
        offset += 16;
      }
      rings.push(ring);
    }
    if (offset !== buffer.byteLength) throw new Error("Invalid coastline ring buffer size");
    return rings;
  }).catch((error) => {
    retryRingsAt = Date.now() + 5_000;
    throw error;
  });
  return ringsRequest;
}

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

scope.onmessage = async ({ data }: MessageEvent<EarthAssetMessage>) => {
  const { id, path } = data;
  try {
    let value: Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>;
    if (data.kind === "regional") {
      const [rings, { buildRegionalCoastlinePositions }] = await Promise.all([
        loadRings(path),
        import("./coastlineSpatialLod"),
      ]);
      value = buildRegionalCoastlinePositions({ rings, region: data.region, quality: data.quality });
    } else {
      const buffer = await fetchBinary(path);
      if (data.kind === "mask") {
        const { maskWidth, maskHeight } = PARTICLE_REFINEMENT_LAND_SOURCE;
        if (buffer.byteLength !== Math.ceil(maskWidth * maskHeight / 8)) throw new Error("Invalid land mask size");
        value = new Uint8Array(buffer);
      } else {
        if (buffer.byteLength === 0 || buffer.byteLength % 12 !== 0) throw new Error("Invalid position buffer size");
        const positions = new Float32Array(buffer);
        if (!littleEndian) {
          const encoded = new DataView(buffer);
          for (let index = 0; index < positions.length; index += 1) {
            positions[index] = encoded.getFloat32(index * 4, true);
          }
        }
        value = positions;
      }
    }
    scope.postMessage({ id, value } satisfies EarthAssetResult, [value.buffer]);
  } catch {
    scope.postMessage({ id, value: null } satisfies EarthAssetResult);
  }
};
