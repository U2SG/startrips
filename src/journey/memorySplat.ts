import { onMotionPreferenceChange, prefersReducedMotion } from "../motion/preferences";
import { memoryRibbon } from "./memoryRibbon";
import { motionTokens } from "../motion/tokens";
import { dimensions, surface, type MemorySurface, type MemoryFrame } from "./memoryFrame";

type Anchor = { x: number; y: number; marker?: SVGElement };
type Direction = "cover" | "arrive" | "return";

export function splatGrid(width: number, height: number, limit: number) {
  // Also cap the long edge for panoramas on small mobile canvas backends.
  const cols = Math.min(128, limit, Math.max(1, Math.round(Math.sqrt(limit * width / height))));
  return { cols, rows: Math.min(128, Math.max(1, Math.floor(limit / cols))) };
}

export const tile = 16;
// Stamp a Gaussian alpha kernel over nearest-neighbour cells. Neither this
// atlas nor its output is read back, including for cross-origin media.
export function gaussianAtlas(source: MemorySurface, cols: number, rows: number, group = 1) {
  const pixels = surface(cols, rows);
  const kernel = surface(tile, tile);
  const atlas = surface(cols * tile, rows * tile);
  if (!pixels || !kernel || !atlas) return;
  try { pixels.drawImage(source, 0, 0, cols, rows); } catch { return; }
  const radius = tile / 2;
  const gradient = kernel.createRadialGradient(radius, radius, 0, radius, radius, radius);
  for (let i = 0; i <= 8; i++) gradient.addColorStop(i / 8, `rgba(255,255,255,${i === 8 ? 0 : Math.exp(-5 * (i / 8) ** 2)})`);
  kernel.fillStyle = gradient;
  kernel.fillRect(0, 0, tile, tile);
  // A grouped stamp lets the mobile flight draw a constellation in one
  // submission. Vary the pinholes inside their own colour cells.
  const stamp = group === 1 ? kernel : surface(tile * group, tile * group);
  if (!stamp) return;
  if (group > 1) {
    for (let i = 0; i < group * group; i++) {
      const x = (i % group + .5) * tile + Math.sin(i * 19.3) * 3;
      const y = (Math.floor(i / group) + .5) * tile + Math.cos(i * 7.2) * 3;
      const size = tile * (.79 + .28 * Math.cos(i * 4.3));
      stamp.drawImage(kernel.canvas, x - size / 2, y - size / 2, size, size);
    }
  }
  atlas.imageSmoothingEnabled = false;
  atlas.drawImage(pixels.canvas, 0, 0, atlas.canvas.width, atlas.canvas.height);
  atlas.globalCompositeOperation = "destination-in";
  atlas.fillStyle = atlas.createPattern(stamp.canvas, "repeat")!;
  atlas.fillRect(0, 0, atlas.canvas.width, atlas.canvas.height);
  return atlas.canvas;
}

function smooth(a: number, b: number, value: number) {
  const t = Math.min(1, Math.max(0, (value - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function onInterrupt(cancel: () => void) {
  const off = onMotionPreferenceChange(cancel);
  const events = ["pointerdown", "keydown", "wheel", "resize", "pagehide", "visibilitychange"];
  for (const name of events) window.addEventListener(name, cancel, true);
  return () => {
    off();
    for (const name of events) window.removeEventListener(name, cancel, true);
  };
}

// Travel along a folded band between the projected route and the picture.
// Each sample has a fixed colour and depth in both directions.
export function playMemorySplat(
  host: HTMLElement, frame: MemoryFrame, direction: Direction, anchor?: Anchor, aperture?: HTMLElement,
): { cancel: () => void } | undefined {
  const { rect, element } = frame;
  // The director has decoded the URL, but a freshly mounted <img> can
  // publish its own pixels a task later. Never hold the clock or flash a
  // fallback transform. A delayed load simply keeps the static picture.
  if (element instanceof HTMLImageElement && !element.complete && aperture) {
    let flight: ReturnType<typeof playMemorySplat>;
    const deadline = performance.now() + motionTokens.tiers.instant;
    const off = onInterrupt(cancel);
    function cancel() {
      element.removeEventListener("load", ready);
      off();
      flight?.cancel();
    }
    function ready() {
      off();
      if (aperture?.isConnected && performance.now() <= deadline) {
        flight = playMemorySplat(host, frame, direction, anchor, aperture);
      }
    }
    element.addEventListener("load", ready, { once: true });
    return { cancel };
  }
  const [w, h] = dimensions(element);
  if (!w || !h || !rect.width || !rect.height || document.hidden || prefersReducedMotion()) return;
  const vw = window.innerWidth, vh = window.innerHeight;
  if (!vw || !vh) return;
  const fit = Math.min(rect.width / w, rect.height / h);
  const width = w * fit, height = h * fit;
  const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
  const span = Math.min(vw, vh);
  const wide = host.dataset.mobileV2 === "off";
  const wideCover = wide && direction === "cover";
  const target = anchor ?? { x: vw * (wideCover ? 0.62 : 0.5), y: vh * 0.47 };
  // Quick Recap may reach a photo before the camera has stopped. Follow
  // the globe's own projection in CSS pixels without a layout read per frame.
  const marker = anchor?.marker;
  const startX = Number(marker?.dataset.anchorX), startY = Number(marker?.dataset.anchorY);
  let focusX = target.x, focusY = target.y;
  const small = navigator.hardwareConcurrency <= 4
    || !!document.querySelector('.particle-earth-scene[data-quality="low"]');
  const scale = Math.min(window.devicePixelRatio, 2, Math.sqrt((small ? 340000 : 820000) / (vw * vh)));
  const { cols, rows } = splatGrid(width, height, small ? 216 : 480);
  const atlas = gaussianAtlas(element, cols, rows);
  const ctx = surface(vw * scale, vh * scale);
  if (!ctx || !atlas) return;
  const { canvas } = ctx;
  canvas.setAttribute("aria-hidden", "true");
  canvas.className = "journey-playback-flight";
  canvas.dataset.memorySplat = direction;
  ctx.scale(scale, scale);

  let seed = 217;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const bands = small ? 96 : 160;
  const orbit = Array.from({ length: bands + 1 }, (_, i) => {
    const pos = i / bands * (memoryRibbon.length - 1);
    const index = Math.min(memoryRibbon.length - 2, Math.floor(pos));
    const [x, y, z, breadth] = memoryRibbon[index].map((v, j) =>
      v + (memoryRibbon[index + 1][j] - v) * (pos - index));
    return { x, y, z, breadth, px: 0, py: 0, hx: 0, hy: 0 };
  });
  const points = Array.from({ length: rows * cols }, (_, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    const u = (col + random()) / cols - 0.5, v = (row + random()) / rows - 0.5;
    const z = random();
    return { band: orbit[Math.round((u + 0.5) * bands)], v, z, sx: col * tile, sy: row * tile, size: 0.45 + random() ** 8 * 2.0 };
  });
  const weave = surface(bands * 4, Math.min(1024, bands * 4 * height / width));
  if (!weave) return;
  try { weave.drawImage(element, 0, 0, weave.canvas.width, weave.canvas.height); } catch { return; }
  weave.globalCompositeOperation = "destination-in";
  // Jitter the screen instead of stretching a regular halftone grid into
  // bright vertical seams when the orbit turns edge-on.
  const grain = surface(64, 64);
  if (!grain) return;
  grain.fillStyle = "rgba(0,0,0,0.04)";
  grain.fillRect(0, 0, 64, 64);
  grain.fillStyle = "white";
  const jitter = wide ? 3.8 : 1;
  for (let i = 0; i < 256; i++) {
    const x = (i % 16) * 4 + 2, y = Math.floor(i / 16) * 4 + 2;
    grain.beginPath();
    grain.arc(x + (random() - 0.5) * jitter, y + (random() - 0.5) * jitter,
      0.55 + 0.95 * random(), 0, Math.PI * 2);
    grain.fill();
  }
  weave.fillStyle = weave.createPattern(grain.canvas, "repeat")!;
  weave.fillRect(0, 0, weave.canvas.width, weave.canvas.height);
  const duration = direction === "cover" ? motionTokens.tiers.journey
    : element instanceof HTMLVideoElement ? motionTokens.tiers.content
    : motionTokens.tiers.content + motionTokens.tiers.ui;
  const arrive = direction === "arrive";
  const start = performance.now();
  const fade = aperture?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.73 }, { opacity: 1, offset: 0.94 }, { opacity: 1 }],
    { duration });
  host.appendChild(canvas);
  const backingStores = [canvas, atlas, weave.canvas];
  let raf = 0;
  const off = onInterrupt(cancel);
  function cancel() {
    if (!canvas.width) return;
    cancelAnimationFrame(raf);
    fade?.cancel();
    canvas.remove();
    // Release backing stores even if the playback step retains this cancel handle.
    for (const store of backingStores) store.width = 0;
    off();
  }
  function render(now: number) {
    const t = Math.max(0, (now - start) / duration);
    if (!ctx || !atlas || !weave || !canvas.isConnected || (aperture && !aperture.isConnected) || t >= 1) { cancel(); return; }
    const p = arrive ? t : 1 - t;
    if (p < 0.015 && arrive) {
      raf = requestAnimationFrame(render);
      return;
    }
    const bloom = smooth(0, 0.44, p);
    const settle = smooth(0.41, 0.81, p);
    const unwind = direction === "cover" ? smooth(0.41, 0.67, p) : 1;
    const twist = 1 - settle;
    if (settle < 1 && marker?.isConnected && marker.style.display !== "none") {
      const x = target.x + Number(marker.dataset.anchorX) - startX;
      const y = target.y + Number(marker.dataset.anchorY) - startY;
      if (x >= 0 && x <= vw && y >= 0 && y <= vh) {
        focusX = x;
        focusY = y;
      }
    }
    const centerX = focusX + (cx - focusX) * settle;
    const centerY = focusY + (cy - focusY) * settle;
    const radius = (wideCover ? span * 1.08 : span * 1.29) * bloom;
    const alpha = smooth(0, 0.17, p) * (1 - smooth(0.72, 0.98, p));
    ctx.clearRect(0, 0, vw, vh);
    // Briefly lower the map exposure as the photograph takes focus.
    ctx.globalAlpha = (direction === "cover" ? 0.2 : 0.38) * alpha;
    ctx.fillStyle = "#020908";
    ctx.fillRect(0, 0, vw, vh);
    if (!arrive && p > 0.73) {
      ctx.globalAlpha = smooth(0.73, 0.94, p);
      ctx.drawImage(element, cx - width / 2, cy - height / 2, width, height);
    }
    // Project the Sculta loft. The centre and the radial cross-section
    // converge on the same contain-fit rectangle as the settled media.
    ctx.globalCompositeOperation = "lighter";
    for (let j = small || twist < 0.04 ? 0 : 1; j >= 0; j--) {
      const angle = (p - 0.48) * 4 + j * (0.4 + unwind * 0.55);
      const cos = Math.cos(angle), sin = Math.sin(angle);
      ctx.globalAlpha = alpha * (j ? 0.68 * twist : 1);
      for (let i = 0; i <= bands; i++) {
        const a = orbit[i];
        const x = a.x * cos - a.y * sin, y = a.x * sin + a.y * cos;
        const lens = radius * twist * (1 + j * 0.13) / (1 - (y * 0.74 + a.z * 0.36) * twist);
        const tilt = y * 0.42 - a.z * 0.56;
        // Tilt the helix from orbit into a side view before it flattens.
        // The side view is also the shorter, directional chapter transition.
        const u = i / bands - 0.5;
        const side = unwind * radius * twist;
        const front = (1 - unwind) * lens;
        a.px = centerX + (x * 0.86 + tilt * 0.51) * front + u * (width * settle + side);
        a.py = centerY + (tilt * 0.86 - x * 0.51) * front
          + (x * 0.52 - u * 0.45) * side * (wide ? 0.74 : 1);
        a.hx = (x * 2.2 + y * 0.6) * front * a.breadth;
        a.hy = ((y * 2.1 - x * 1.25 + 0.44) * front + (1 + y) * side) * a.breadth + height * settle;
        if (wide) {
          // Taper only the free ends in flight. The landing spans the full media.
          const edge = smooth(0.36, 0.5, Math.abs(u)) * twist;
          a.hx *= 1 - edge;
          a.hy *= 1 - edge;
        }
        if (i === 0) continue;
        const prev = orbit[i - 1];
        ctx.setTransform(scale * (a.px - prev.px), scale * (a.py - prev.py), scale * a.hx, scale * a.hy,
          scale * prev.px, scale * prev.py);
        ctx.drawImage(weave.canvas, (i - 1) * 4, 0, 4, weave.canvas.height, 0, -0.5, 1.12, 1);
      }
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.globalAlpha = alpha;
    for (const a of points) {
      const b = a.band;
      const scatter = twist * a.size * radius * 0.31;
      const x = b.px + b.hx * a.v + (a.z - 0.5) * scatter;
      const y = b.py + b.hy * a.v + a.v * scatter;
      const r = (width / cols * settle * (wide ? 0.24 : 0.35) + twist * (wide ? 5.6 : 3.1)) * a.size;
      ctx.drawImage(atlas, a.sx, a.sy, tile, tile, x - r, y - r, r * 2, r * 2);
    }
    ctx.globalCompositeOperation = "source-over";
    raf = requestAnimationFrame(render);
  }
  render(start);
  return { cancel };
}
