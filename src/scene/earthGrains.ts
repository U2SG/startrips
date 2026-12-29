import { projectLocalPoint, type GeoProjectionFrame } from "./projection";

type Sampler = (count: number) => Float32Array | undefined;
const samplers = new WeakMap<HTMLElement, Sampler>();

export function bindEarthGrains(host: HTMLElement, sample: Sampler) {
  samplers.set(host, sample);
  return () => {
    if (samplers.get(host) === sample) samplers.delete(host);
  };
}

/** One snapshot of the visible land particles, in viewport CSS pixels. */
export function sampleEarthGrains(count: number): Float32Array | undefined {
  if (typeof document === "undefined" || document.hidden) return;
  const host = document.querySelector<HTMLElement>('.particle-earth-scene[data-scene-ready="true"]');
  return host ? samplers.get(host)?.(count) : undefined;
}

export function projectEarthGrains(
  count: number,
  positions: ArrayLike<number>,
  frame: GeoProjectionFrame,
  canvas: Pick<DOMRect, "left" | "top" | "width" | "height">,
  viewportWidth: number,
  viewportHeight: number,
  target?: ArrayLike<number>,
  morph = 0,
) {
  const { width, height } = frame.viewport;
  if (!Number.isFinite(count) || count < 1 || !width || !height || !canvas.width || !canvas.height) return;
  const grains = new Float32Array(Math.min(Math.floor(count), Math.floor(positions.length / 3)) * 2);
  const point = { x: 0, y: 0 };
  let size = 0;
  // Match the vertex shader even while the login globe is settling.
  const axis = (i: number) => target && morph ? positions[i] + (target[i] - positions[i]) * morph : positions[i];
  // sampleGlobalLandPositions emits a low-discrepancy sequence. Its prefixes
  // already span the globe, so stop as soon as we have enough visible points.
  const limit = Math.min(positions.length, 2048 * 3);
  for (let i = 0; i < limit && size < grains.length; i += 3) {
    if (!projectLocalPoint(frame, axis(i), axis(i + 1), axis(i + 2), point)) continue;
    if (point.x < 0 || point.x >= width || point.y < 0 || point.y >= height) continue;
    const x = canvas.left + point.x * canvas.width / width;
    const y = canvas.top + point.y * canvas.height / height;
    if (x < 0 || x >= viewportWidth || y < 0 || y >= viewportHeight) continue;
    grains[size++] = x;
    grains[size++] = y;
  }
  return size ? grains.subarray(0, size) : undefined;
}
