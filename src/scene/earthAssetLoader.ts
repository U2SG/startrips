import earthAssets from "virtual:earth-assets";
import type { ParticleRefinementRegion, RegionalLandSample } from "./particleSpatialLod";
import type { QUALITY_PROFILE } from "./renderBudget";

export { earthAssets };

export type EarthAssetRequest =
  | { kind: "positions"; path: string }
  | { kind: "land"; path: string; region: ParticleRefinementRegion; count: number }
  | { kind: "regional"; path: string; region: ParticleRefinementRegion; quality: keyof typeof QUALITY_PROFILE };

type EarthAssetValues = {
  positions: Float32Array;
  land: RegionalLandSample;
  regional: Float32Array;
};

export type EarthAssetMessage = (EarthAssetRequest | { kind: "cancel" }) & { id: number };
export type EarthAssetResult = { id: number; value: EarthAssetValues[keyof EarthAssetValues] | null };

let worker: Worker | null = null;
let sequence = 0;
// A failed worker startup must back off too. A cancelled camera target must
// never delay the next region, even if it uses the same land mask.
let retryLandAt = 0;
const pending = new Map<number, (value: EarthAssetResult["value"]) => void>();

function getWorker() {
  if (worker) return worker;
  const next = new Worker(new URL("./earthAssets.worker.ts", import.meta.url), { type: "module" });
  const reset = () => {
    if (worker !== next) return;
    next.terminate();
    worker = null;
    for (const resolve of pending.values()) resolve(null);
  };
  next.onmessage = ({ data }: MessageEvent<EarthAssetResult>) => {
    pending.get(data.id)?.(data.value);
  };
  next.onerror = reset;
  next.onmessageerror = reset;
  worker = next;
  return next;
}

export function loadEarthAsset<T extends EarthAssetRequest>(request: T, signal?: AbortSignal) {
  return new Promise<EarthAssetValues[T["kind"]] | null>((resolve) => {
    if (signal?.aborted || (request.kind === "land" && Date.now() < retryLandAt)) return resolve(null);
    const id = ++sequence;
    let cancel: (() => void) | undefined;
    const finish = (value: EarthAssetResult["value"]) => {
      pending.delete(id);
      if (request.kind === "land" && value === null && !signal?.aborted) retryLandAt = Date.now() + 5_000;
      if (cancel) signal?.removeEventListener("abort", cancel);
      resolve(value as EarthAssetValues[T["kind"]] | null);
    };
    try {
      const active = getWorker();
      pending.set(id, finish);
      if (signal) {
        cancel = () => {
          finish(null);
          active.postMessage({ kind: "cancel", id } satisfies EarthAssetMessage);
        };
        signal.addEventListener("abort", cancel, { once: true });
      }
      active.postMessage({ ...request, id } satisfies EarthAssetMessage);
    } catch {
      finish(null);
    }
  });
}
