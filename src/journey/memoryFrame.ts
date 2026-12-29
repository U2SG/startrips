import { prefersReducedMotion } from "../motion/preferences";
import type { PlaybackBridgeRect } from "./playbackMapBridge";

export type MemorySurface = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;
export type MemoryFrame = { element: MemorySurface; rect: PlaybackBridgeRect };
export function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas.getContext("2d");
}

export function dimensions(element: MemorySurface) {
  if (element instanceof HTMLVideoElement) return [element.videoWidth, element.videoHeight];
  if (element instanceof HTMLImageElement) return [element.naturalWidth, element.naturalHeight];
  return [element.width, element.height];
}

// Keep the visible crop, not the source element, signed URL or video decoder.
export function captureCover(assetId: string | undefined, mobile: boolean): MemoryFrame | undefined {
  if (!assetId || prefersReducedMotion()) return;
  const parent = mobile ? ".mobile-v2__sheet-cover" : ".living-atlas__active-media";
  const source = document.querySelector<HTMLImageElement | HTMLVideoElement>(
    `${parent} [data-atlas-cover-id="${CSS.escape(assetId)}"].is-loaded`,
  );
  if (!source) return;
  const rect = source.getBoundingClientRect();
  const [w, h] = dimensions(source);
  if (!w || !h || !rect.width || !rect.height || rect.bottom <= 0 || rect.top >= window.innerHeight) return;
  const fit = Math.max(rect.width / w, rect.height / h);
  const snapshot = surface(rect.width, rect.height);
  if (!snapshot) return;
  try {
    snapshot.drawImage(source, (rect.width - w * fit) / 2, (rect.height - h * fit) / 2, w * fit, h * fit);
  } catch { return; }
  return { element: snapshot.canvas, rect };
}
