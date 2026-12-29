import { describe, expect, it } from "vitest";
import { splatGrid } from "./memorySplat";

describe("memory projection budget", () => {
  it.each([[390, 844], [844, 390], [2, 4096], [4096, 2]])(
    "bounds both the sample count and the atlas dimensions at %i × %i", (width, height) => {
      for (const budget of [216, 480]) {
        const { cols, rows } = splatGrid(width, height, budget);
        expect(cols * rows).toBeLessThanOrEqual(budget);
        expect(Math.min(cols, rows)).toBeGreaterThan(0);
        expect(Math.max(cols, rows) * 16).toBeLessThanOrEqual(2048);
        expect(cols > rows).toBe(width > height);
      }
    },
  );
});
