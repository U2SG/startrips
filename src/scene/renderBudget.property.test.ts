import fc from "fast-check";
import { expect, it } from "vitest";
import { resolveRenderBudget } from "./renderBudget";

const positive = fc.double({ min: Number.MIN_VALUE, max: Number.MAX_VALUE, noNaN: true });
const viewportSide = fc.oneof(fc.integer({ min: 1, max: 8_000_000 }), fc.constant(1), positive);
const pixelCap = fc.oneof(fc.integer({ min: 1, max: 4_000_000 }), positive);

it("keeps the drawing buffer within its pixel cap across finite positive inputs (PR #295)", () => {
  fc.assert(fc.property(viewportSide, viewportSide, positive, positive, pixelCap,
    (viewportWidth, viewportHeight, deviceDpr, maxDpr, maxDrawingBufferPixels) => {
      const budget = resolveRenderBudget({
        viewportWidth, viewportHeight, deviceDpr,
        qualityProfile: { maxDpr, maxDrawingBufferPixels },
      });
      const { drawingBufferWidth: width, drawingBufferHeight: height } = budget;
      const minimumSide = maxDrawingBufferPixels >= 1 ? 1 : 0;
      expect(Number.isInteger(width) && width >= minimumSide).toBe(true);
      expect(Number.isInteger(height) && height >= minimumSide).toBe(true);
      expect(budget.drawingBufferPixels).toBe(width * height);
      expect(width * height).toBeLessThanOrEqual(maxDrawingBufferPixels);
      expect(budget.effectiveDpr).toBeLessThanOrEqual(Math.min(deviceDpr, maxDpr));
    }), {
    seed: 295,
    numRuns: 200,
    examples: [
      [3_000_000, 1, 1, 1, 1_500_000],
      [1, 3_000_000, 1, 1, 1_500_000],
      [Number.MAX_VALUE, Number.MAX_VALUE, 1, 1, 1_500_000],
      [1, 1, 1, 1, 0.5],
    ],
  });
});
