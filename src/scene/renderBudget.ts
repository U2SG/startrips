export const QUALITY_PROFILE = {
  low: { particleCount: 12_000, maxDpr: 1, maxDrawingBufferPixels: 1_500_000 },
  high: { particleCount: 28_000, maxDpr: 2, maxDrawingBufferPixels: 4_000_000 },
} as const;

export type RenderQualityBudget = {
  maxDpr: number;
  maxDrawingBufferPixels: number;
};

export type RenderBudgetInput = {
  viewportWidth: number;
  viewportHeight: number;
  deviceDpr: number;
  qualityProfile: RenderQualityBudget;
};

export type ResolvedRenderBudget = {
  effectiveDpr: number;
  drawingBufferPixels: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
};

const finitePositive = (value: number, fallback: number) => (
  Number.isFinite(value) && value > 0 ? value : fallback
);

/** #247: one finite owner for both DPR and viewport-area render cost. */
export function resolveRenderBudget({
  viewportWidth,
  viewportHeight,
  deviceDpr,
  qualityProfile,
}: RenderBudgetInput): ResolvedRenderBudget {
  const width = Math.max(1, finitePositive(viewportWidth, 1));
  const height = Math.max(1, finitePositive(viewportHeight, 1));
  const maxDpr = finitePositive(qualityProfile.maxDpr, 1);
  const viewportArea = width * height;
  const maxPixels = finitePositive(qualityProfile.maxDrawingBufferPixels, Math.min(Number.MAX_VALUE, viewportArea));
  if (maxPixels < 1) {
    return { effectiveDpr: 0, drawingBufferPixels: 0, drawingBufferWidth: 0, drawingBufferHeight: 0 };
  }
  const requestedDpr = Math.min(finitePositive(deviceDpr, 1), maxDpr);
  const areaDpr = Number.isFinite(viewportArea)
    ? Math.sqrt(maxPixels / viewportArea)
    : Math.sqrt(maxPixels) / Math.sqrt(width) / Math.sqrt(height);
  // The area budget is authoritative even when it requires sub-0.5 DPR on a
  // very large viewport. A visual-quality floor here would make the advertised
  // pixel cap false exactly on the expensive screens this resolver protects.
  // Clamping either side to at least one pixel also bounds the other side by the entire cap.
  let effectiveDpr = Math.min(requestedDpr, areaDpr, maxPixels / Math.max(width, height));
  // Three.js floors drawing-buffer dimensions after applying pixel ratio. Mirror
  // that contract so the published pixel count cannot round above maxPixels.
  let drawingBufferWidth = Math.max(1, Math.floor(width * effectiveDpr));
  let drawingBufferHeight = Math.max(1, Math.floor(height * effectiveDpr));
  if (drawingBufferWidth * drawingBufferHeight > maxPixels) {
    // Leave a few ulps of headroom when the divisions and products round up.
    effectiveDpr *= 1 - 8 * Number.EPSILON;
    drawingBufferWidth = Math.max(1, Math.floor(width * effectiveDpr));
    drawingBufferHeight = Math.max(1, Math.floor(height * effectiveDpr));
  }
  return {
    effectiveDpr,
    drawingBufferPixels: drawingBufferWidth * drawingBufferHeight,
    drawingBufferWidth,
    drawingBufferHeight,
  };
}
