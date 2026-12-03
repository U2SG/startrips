import earthAssets from "virtual:earth-assets";
import type { ParticleRefinementRegion } from "./particleSpatialLod";
import type { QUALITY_PROFILE } from "./renderBudget";

export { earthAssets };

export type EarthAssetRequest =
  | { kind: "positions" | "mask"; path: string }
  | { kind: "regional"; path: string; region: ParticleRefinementRegion; quality: keyof typeof QUALITY_PROFILE };

type EarthAssetValues = {
  positions: Float32Array;
  mask: Uint8Array;
  regional: Float32Array;
};

export type EarthAssetMessage = EarthAssetRequest & { id: number };
export type EarthAssetResult = { id: number; value: EarthAssetValues[keyof EarthAssetValues] | null };

let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, (value: EarthAssetResult["value"]) => void>();

function getWorker() {
  if (worker) return worker;
  const next = new Worker(new URL("./earthAssets.worker.ts", import.meta.url), { type: "module" });
  const reset = () => {
    if (worker !== next) return;
    next.terminate();
    worker = null;
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
  };
  next.onmessage = ({ data }: MessageEvent<EarthAssetResult>) => {
    const resolve = pending.get(data.id);
    pending.delete(data.id);
    resolve?.(data.value);
  };
  next.onerror = reset;
  next.onmessageerror = reset;
  worker = next;
  return next;
}

export function loadEarthAsset<T extends EarthAssetRequest>(request: T) {
  return new Promise<EarthAssetValues[T["kind"]] | null>((resolve) => {
    const id = ++sequence;
    try {
      const active = getWorker();
      pending.set(id, (value) => resolve(value as EarthAssetValues[T["kind"]] | null));
      active.postMessage({ ...request, id } satisfies EarthAssetMessage);
    } catch {
      pending.delete(id);
      resolve(null);
    }
  });
}
