import type { PlaybackMarker } from "./mobilePlaybackFlight";
import type { Journey, RoutePoint } from "./types";

export function visibleAssetId(element: HTMLElement) {
  const owner = element.closest<HTMLElement>("[data-opening-asset], [data-media-asset]");
  return owner?.dataset.openingAsset ?? owner?.dataset.mediaAsset;
}

// Recap can move the cover and unassigned media into the first chapter.
// A folded chapter can also include another point's photos in Full Playback.
// Only the original media owner can authorize a flight to a specific point.
export function playbackMediaMarker(
  source: Pick<Journey, "id" | "media"> | null | undefined,
  point: Pick<RoutePoint, "id" | "journeyId">,
  assetId: string | undefined,
  locate: PlaybackMarker,
) {
  const original = source?.id === point.journeyId && assetId
    ? source.media.find((asset) => asset.id === assetId) : null;
  if (original?.routePointId !== point.id) return "overview" as const;
  return locate(point.journeyId, point.id);
}
