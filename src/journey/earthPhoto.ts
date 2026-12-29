import { onMotionPreferenceChange, prefersReducedMotion } from "../motion/preferences";
import { motionTokens } from "../motion/tokens";
import { sampleEarthGrains } from "../scene/earthGrains";
import { dimensions, surface, type MemorySurface } from "./memoryFrame";
import { gaussianAtlas, splatGrid, tile } from "./memorySplat";

type Box = Pick<DOMRect, "width" | "height" | "top" | "left">;
type Flight = "first" | "sheet" | "open" | "return" | "leave";

function ramp(t: number) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

// The very same sensor cells travel both ways. Sampling is bounded by
// destination area, not by the resolution of the original photograph.
export function photoCrop(w: number, h: number, box: Box) {
  const scale = Math.max(box.width / w, box.height / h);
  const width = box.width / scale, height = box.height / scale;
  return { x: (w - width) / 2, y: (h - height) / 2, width, height };
}

export function flyEarthPhoto(source: MemorySurface, box: Box, direction: Flight, photo?: HTMLElement) {
  const [w, h] = dimensions(source);
  const vw = window.innerWidth, vh = window.innerHeight;
  if (!w || !h || !vw || !vh || box.width < 2 || box.height < 2 || document.hidden || prefersReducedMotion()) return;
  const small = navigator.hardwareConcurrency <= 4;
  // Use larger pre-coloured stamps during camera travel. The same number
  // of pinholes now takes fewer canvas calls while the route is moving.
  const home = direction === "first";
  const departure = home ? document.querySelector('[data-earth-photo="leave"]') : null;
  const group = home || direction === "leave" ? 5 : 3;
  const limit = direction === "leave" ? 16 : home ? 30 : 80;
  const { cols: across, rows: down } = splatGrid(box.width, box.height, small ? Math.ceil(limit / 2) : limit);
  const cols = across * group, rows = down * group;
  const pixels = surface(cols, rows);
  if (!pixels) return;
  const crop = photoCrop(w, h, box);
  try {
    pixels.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, cols, rows);
  } catch { return; }
  const atlas = gaussianAtlas(pixels.canvas, cols, rows, group);
  pixels.canvas.width = 0;
  if (!atlas) return;
  const reverse = direction === "return" || direction === "leave";
  const duration = home && !departure ? motionTokens.tiers.journey
    : direction === "leave" ? motionTokens.tiers.ui : motionTokens.tiers.content + motionTokens.tiers.instant;
  let context: CanvasRenderingContext2D | null = null;
  // Keep a cold decode from flashing the complete photo before the globe
  // has published its first visible geometry. Interrupts always reveal it.
  let fade = home ? photo?.animate([{ opacity: 0 }, { opacity: 0 }], { duration, fill: "both" }) : undefined;
  let reveal: Animation | undefined;
  let stopped = false;
  let id = 0;
  let start = 0;
  const landing = document.querySelector<HTMLElement>(".mobile-horizon [data-landing]")?.dataset.landing;
  const deadline = performance.now() + (home ? motionTokens.tiers.journey : motionTokens.tiers.instant);
  const off = onMotionPreferenceChange(stop);
  const events = ["pointerdown", "wheel", "keydown", "visibilitychange", "pagehide"];
  for (const name of events) window.addEventListener(name, stop, true);
  window.addEventListener("resize", stop);
  function stop() {
    if (stopped) return;
    stopped = true;
    window.removeEventListener("resize", stop);
    cancelAnimationFrame(id);
    for (const name of events) window.removeEventListener(name, stop, true);
    off();
    fade?.cancel();
    reveal?.cancel();
    atlas!.width = 0;
    if (context) {
      context.canvas.remove();
      context.canvas.width = 0;
    }
  }
  function begin(now: number) {
    // The incoming and outgoing photos share one screen-sized buffer budget.
    if (departure?.isConnected && now < deadline) {
      id = requestAnimationFrame(begin);
      return;
    }
    const points = sampleEarthGrains(across * down);
    if (points?.length === 0) { stop(); return; }
    if (!points) {
      if (now < deadline) id = requestAnimationFrame(begin);
      else stop();
      return;
    }
    // Order the stream in depth. Points start on actual projected land and
    // finish in cells of the photo's centred, object-fit crop.
    const anchor = landing ? document.querySelector<SVGElement>(
      `.particle-earth-route__point[data-route-point-id="${CSS.escape(landing)}"]`,
    ) : null;
    const mark = anchor?.getBoundingClientRect();
    const ax = mark ? mark.left + mark.width / 2 : 0, ay = mark ? mark.top + mark.height / 2 : 0;
    const linked = mark?.width && ax > 0 && ax < vw && ay > 0 && ay < vh;
    const pivotX = linked ? ax : vw * .5, pivotY = linked ? ay : vh * .48;
    const resolution = Math.min(1.25, window.devicePixelRatio, Math.sqrt((small ? 255000 : 400000) / (vw * vh)));
    const ctx = context = surface(vw * resolution, vh * resolution);
    if (!ctx) { stop(); return; }
    ctx.scale(resolution, resolution);
    const canvas = ctx.canvas;
    canvas.setAttribute("aria-hidden", "true");
    canvas.dataset.earthPhoto = direction;
    canvas.className = "earth-photo-flight";
    document.body.appendChild(canvas);
    start = now;
    fade?.cancel();
    if (photo && (direction === "open" || direction === "return")) {
      fade = photo.animate([{ opacity: 1 }, { opacity: .04, offset: .22 },
        { opacity: .04, offset: .49 }, { opacity: 1, offset: .86 }, { opacity: 1 }],
        { duration, direction: reverse ? "reverse" : "normal" });
      const chrome = document.querySelector<HTMLElement>(reverse ? ".mobile-v2__sheet" : ".journey-story");
      if (chrome) reveal = chrome.animate([{ opacity: 0 }, { opacity: .06, offset: .46 }, { opacity: 1 }], { duration });
    } else if (photo && !reverse) {
      fade = photo.animate([{ opacity: 0 }, { opacity: 0, offset: home ? .44 : .28 }, { opacity: 1, offset: .88 }, { opacity: 1 }], { duration });
    }
    const stamp = group * tile;
    const path = Array.from({ length: across * down }, (_, i) => {
      const col = i % across, row = Math.floor(i / across);
      const u = (col + .5) / across, v = (row + .5) / down;
      const z = i * .618033989 % 1;
      const k = 2 * i % points.length;
      const x = points[k], y = points[k + 1];
      const tx = box.left + u * box.width, ty = box.top + v * box.height;
      const arc = Math.sin((u - .5) * Math.PI);
      const mx = pivotX + (u - .5) * vw * .42 + (z - .5) * 22;
      const my = pivotY + arc * 48 + (v - .5) * 32;
      const delay = .13 * z + .13 * v;
      return { x, y, tx, ty, mx, my, delay, z, sx: col * stamp, sy: row * stamp };
    });
    const cell = Math.max(box.width / cols, box.height / rows);
    function draw(time: number) {
      const elapsed = Math.max(0, (time - start) / duration);
      if (!ctx || !atlas || elapsed >= 1 || document.hidden || (photo && !photo.isConnected)) { stop(); return; }
      const t = reverse ? 1 - elapsed : elapsed;
      ctx.clearRect(0, 0, vw, vh);
      ctx.globalAlpha = ramp(t * 8) * ramp((1 - t) * 4.8);
      for (const a of path) {
        const p = ramp((t - a.delay) / .6);
        const gather = ramp(p * 1.84), spread = ramp((p - .34) / .66);
        const x = (a.x + (a.mx - a.x) * gather) * (1 - spread) + a.tx * spread;
        const y = (a.y + (a.my - a.y) * gather) * (1 - spread) + a.ty * spread;
        const size = group * (3 + 2.5 * a.z + gather * (2 + 4 * a.z) + cell * spread * spread);
        ctx.drawImage(atlas, a.sx, a.sy, stamp, stamp, x - size / 2, y - size / 2, size, size);
      }
      id = requestAnimationFrame(draw);
    }
    draw(now);
  }
  id = requestAnimationFrame(begin);
  return stop;
}
