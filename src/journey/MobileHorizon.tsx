import { useLayoutEffect, useRef, useState } from "react";
import { IconArrowUpRight } from "@tabler/icons-react";
import { flyEarthPhoto } from "./earthPhoto";
import type { Journey, JourneyMediaAsset, MediaPreviewRead } from "./types";
import { useJourneyChipSwipe } from "./useJourneyChipSwipe";

// Older journeys can predate the preview pipeline. Never pull a large
// original or start a video decoder just to decorate the globe.
function smallPhoto(asset: JourneyMediaAsset) {
  return asset.mimeType.startsWith("image/") && asset.bytes <= 900_000
    && (asset.displayWidth ?? 0) * (asset.displayHeight ?? 0) <= 4_000_000;
}

export function canPreviewCover(asset?: JourneyMediaAsset | null) {
  return !!asset && (asset.previewState === "ready" || smallPhoto(asset));
}

export function releaseHorizon() {
  const source = document.querySelector<HTMLImageElement>(
    '.mobile-horizon[data-visible="true"][data-developed="true"] img',
  );
  if (source && getComputedStyle(source).visibility === "visible") {
    return flyEarthPhoto(source, source.getBoundingClientRect(), "leave");
  }
}

export function scatterStoryPhoto(source: HTMLElement, picture: DOMRect, opening: boolean, plane: HTMLElement) {
  if (!(source instanceof HTMLImageElement || source instanceof HTMLCanvasElement || source instanceof HTMLVideoElement)
    || document.querySelector("[data-cover-reveal-phase]")) return;
  return flyEarthPhoto(source, picture, opening ? "open" : "return", plane);
}

export function MobileHorizon({ journey, asset, read, sheet, story, onOpen, onStep }: {
  journey: Journey;
  asset: JourneyMediaAsset;
  read: { status: string; url?: string; preview?: MediaPreviewRead };
  sheet: boolean;
  story: boolean;
  onOpen: () => void;
  onStep: (direction: -1 | 1) => void;
}) {
  const src = read.status === "ready"
    ? read.preview?.url ?? (smallPhoto(asset) ? read.url : undefined) : undefined;
  const [loaded, setLoaded] = useState<string>();
  const image = useRef<HTMLImageElement>(null);
  const visible = !sheet && !story;
  const ready = !!src && loaded === src;
  const swipe = useJourneyChipSwipe(onStep, onOpen, visible && ready);
  const developed = useRef(false);
  const previousSheet = useRef(sheet);
  useLayoutEffect(() => {
    const changed = previousSheet.current !== sheet;
    previousSheet.current = sheet;
    const photo = image.current;
    if (!ready || !photo || story) return;
    if (!sheet) {
      if (!changed && developed.current) return;
      developed.current = true;
      return flyEarthPhoto(photo, photo.getBoundingClientRect(), "first", photo);
    }
    if (!changed) return;
    // Measure the final crop before the sheet finishes sliding up.
    const target = document.querySelector<HTMLElement>(".mobile-v2__sheet-cover");
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const panel = target.closest<HTMLElement>(".mobile-v2__sheet");
    if (panel) rect.y -= new DOMMatrixReadOnly(getComputedStyle(panel).transform).m42;
    return flyEarthPhoto(photo, rect, "sheet", target.querySelector("figure") ?? undefined);
  }, [sheet, ready, loaded, story]);

  return (
    <div className="mobile-horizon" data-visible={visible} data-developed={ready}
      aria-hidden={!visible || undefined} inert={!visible || undefined}>
      {src ? (
        <div className="mobile-horizon__frame">
          <img ref={image} key={src} data-atlas-cover-id={asset.id} data-landing={asset.routePointId ?? ""} src={src} alt=""
            draggable={false} decoding="async" onLoad={() => setLoaded(src)}
            onError={() => setLoaded(undefined)} />
        </div>
      ) : null}
      {ready && visible ? (
        <button type="button" {...swipe.handlers} aria-label={`打开旅程故事：${journey.title}`}>
          <span ref={swipe.copyRef}>故事 <IconArrowUpRight size={15} stroke={1.6} aria-hidden="true" /></span>
        </button>
      ) : null}
    </div>
  );
}
