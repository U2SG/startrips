/** Place the baked strip between the visible stop and the cover. Its tangent
 * leaves the Earth at (0, 512) and ends inside the portrait at (1024, 512).
 * Coordinates are local to the globe host, already clipped by the projection. */
export function journeyExposureTransform(
  stop: { x: number; y: number },
  card: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  tip?: { x: number; y: number },
) {
  if (stop.x > card.left - 36) return null;
  const dx = (tip?.x ?? card.left + (card.right - card.left) * 0.5) - stop.x;
  const dy = (tip?.y ?? card.top + (card.bottom - card.top) * 0.28) - stop.y;
  const a = dx / 1024;
  const b = dy / 1024;
  return `matrix(${a},${b},${-b},${a},${stop.x},${stop.y})`;
}
