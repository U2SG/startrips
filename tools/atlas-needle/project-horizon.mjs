// Run at the repository root with Sculta 0.5.1 on PATH.
// node tools/atlas-needle/project-horizon.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import sharp from "sharp";

function horizon() {
  const dir = mkdtempSync(join(tmpdir(), "atlas-horizon-"));
  try {
    const file = join(dir, "horizon.obj");
    execFileSync("sculta", ["eval", "--scene", "tools/atlas-needle/horizon.sculta", "-o", file]);
    const vertices = readFileSync(file, "utf8").split("\n").filter(row => row.startsWith("v "))
      .map(row => row.slice(2).split(" ").map(Number));
    if (vertices.length !== 260) throw Error("Expected 65 horizon sections");
    return Array.from({ length: 65 }, (_, i) => {
      const [a, b, c] = vertices.slice(i * 4, i * 4 + 3);
      return [(a[0] + c[0]) / 2, (b[0] - a[0]) / 2, (b[1] - a[1]) / 2];
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const sections = horizon();
const width = 640, height = 384;
const ctx = createCanvas(width, height).getContext("2d");
let seed = 913;
const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
function project(t, lane) {
  const i = Math.min(63, Math.floor(t * 64));
  const [h, y, z] = sections[i].map((v, j) => v + (sections[i + 1][j] - v) * (64 * t - i));
  return (h + y * lane) * 6.4 * 150 / (150 - lane * z);
}
for (let x = 0; x < width; x++) {
  const y = project(x / width, 0);
  const fade = ctx.createLinearGradient(0, y - 50, 0, height);
  for (const [p, alpha] of [[0, 0], [.15, .06], [.36, .84], [.52, 1], [.73, .86], [1, 0]]) {
    fade.addColorStop(p, `rgba(255,255,255,${alpha})`);
  }
  ctx.fillStyle = fade;
  ctx.fillRect(x, 0, 1, height);
}
ctx.fillStyle = "#fff";
for (let i = 0; i < 11600; i++) {
  const x = random();
  const lane = random() + random() + random() - 1.1;
  const y = project(x, lane) + 26 * (random() - .4);
  ctx.globalAlpha = Math.min(1, Math.max(0, .54 + lane * .38)) * (.4 + .6 * random());
  ctx.beginPath();
  ctx.arc(x * width, y, .48 + 1.32 * random() ** 3, 0, Math.PI * 2);
  ctx.fill();
}
await sharp(ctx.canvas.toBuffer("image/png")).webp({ alphaQuality: 55 }).toFile("src/journey/horizon.webp");
