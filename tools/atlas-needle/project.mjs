// Optional authoring step, run from the checkout root with Sculta 0.5.1.
// node tools/atlas-needle/project.mjs > src/journey/AtlasNeedle.tsx
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "atlas-needle-"));
try {
  const obj = join(dir, "needle.obj");
  execFileSync("sculta", ["eval", "tools/atlas-needle/needle.sculta", "-o", obj]);
  const rows = readFileSync(obj, "utf8").split("\n");
  const vertices = rows.filter(row => row.startsWith("v ")).map(row => row.split(" ").slice(1).map(Number));
  const front = rows.filter(row => row.startsWith("f ")).map(row =>
    row.split(" ").slice(1).map(ref => vertices[parseInt(ref, 10) - 1])
  ).filter(face => face.some(([, , z]) => z > 0));
  if (front.length !== 5) throw Error("Expected four angled facets and a hub");
  // Orthographic projection. Use fixed light values so the needle inherits
  // the actual journey hue and needs no shaders, textures or frame callbacks.
  const paths = front.map(face => {
    const [x, y] = [0, 1].map(i => face.reduce((n, v) => n + v[i], 0));
    const alpha = y > 0 ? (x < 0 ? 1 : 0.7) : y < 0 ? (x < 0 ? 0.52 : 0.32) : 1;
    const d = "M" + face.map(([x,y]) => x + " " + -y).join("L") + "Z";
    const highlight = y > 0 && x < 0 ? ' fill="var(--needle-highlight, currentColor)"' : "";
    return '      <path d="' + d + '"' + highlight + ' opacity="' + alpha + '" />';
  });
  console.log(`// Projected offline by tools/atlas-needle/project.mjs. Decorative only.
export function AtlasNeedle({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} width="28" height="28" viewBox="-15 -15 30 30" fill="currentColor">
      <circle r="11" fill="none" stroke="currentColor" opacity=".38" />
${paths.join("\n")}
    </svg>
  );
}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
