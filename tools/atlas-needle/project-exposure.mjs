// Run at the repository root with Sculta 0.5.1 on PATH:
// node tools/atlas-needle/project-exposure.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import sharp from "sharp";

function stations() {
  const dir = mkdtempSync(join(tmpdir(), "atlas-exposure-"));
  try {
    const obj = join(dir, "strip.obj");
    execFileSync("sculta", ["eval", "--scene", "tools/atlas-needle/exposure.sculta", "-o", obj]);
    const vertices = readFileSync(obj, "utf8").split("\n").filter(line => line.startsWith("v "))
      .map(line => line.slice(2).split(" ").map(Number));
    if (vertices.length !== 260) throw Error("Expected 65 rectangular stations");
    return Array.from({ length: 65 }, (_, i) => {
      const [a, b, c, d] = vertices.slice(4 * i, 4 * i + 4);
      return [(a[0] + c[0]) / 2, (b[0] - a[0] + c[0] - d[0]) / 4, (b[1] - a[1]) / 2, a[2]];
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const mesh = stations();
let seed = 164;
const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
const scatter = () => (random() + random() + random() - 1.5);
const canvas = createCanvas(1024, 704);
const ctx = canvas.getContext("2d");
ctx.fillStyle = ctx.strokeStyle = "#fff";

// Origin (0, 512), portrait (1024, 512). Project the folds before
// baking so the browser only needs one masked plane and its rigid transform.
function sample(t, strand) {
  const index = Math.min(63, Math.floor(t * 64));
  const [rise, width, depth, along] = mesh[index].map((v, i) =>
    v + (mesh[index + 1][i] - v) * (t * 64 - index));
  const scale = 290 / (290 - depth * strand);
  return [along * 10.24, 512 + (rise + width * strand) * scale * 10.24, scale];
}

for (let i = 0; i < 140; i++) {
  const strand = scatter() * 0.9;
  ctx.beginPath();
  for (let j = 0; j <= 160; j++) {
    const [x, y] = sample(j / 160, strand);
    ctx.lineTo(x, y);
  }
  ctx.globalAlpha = i < 12 ? 0.014 : 0.04 + 0.075 * random();
  ctx.lineWidth = i < 12 ? 16 + random() * 38 : 0.4 + random();
  ctx.stroke();
}

for (let i = 0; i < 26000; i++) {
  const t = random();
  const [x, y, scale] = sample(t, scatter());
  const spread = (i < 4000 ? 95 : 22) * Math.sin(Math.PI * t);
  const radius = (0.25 + 1.15 * random() ** 3) * scale;
  ctx.globalAlpha = 0.16 + random() ** 2 * 0.84;
  ctx.beginPath();
  ctx.arc(x + scatter() * spread, y + scatter() * spread, radius, 0, 2 * Math.PI);
  ctx.fill();
}

await sharp(canvas.toBuffer("image/png")).webp({ quality: 65, alphaQuality: 48, effort: 6 })
  .toFile("src/scene/journey-exposure.webp");
