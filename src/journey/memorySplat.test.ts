import { describe, expect, it, vi } from "vitest";
import { playMemorySplat, splatGrid } from "./memorySplat";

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

describe("deferred aperture pixels", () => {
  it.each(["step", "pointerdown", "wheel", "keydown", "resize", "pagehide"])(
    "does not start a late arrival after %s", (reason) => {
      const view = Object.assign(new EventTarget(), { matchMedia: () => new EventTarget() });
      class PendingImage extends EventTarget {
        get complete(): boolean { return false; }
      }
      vi.stubGlobal("window", view);
      vi.stubGlobal("HTMLImageElement", PendingImage);
      try {
        const picture = new PendingImage();
        const connected = vi.fn(() => true);
        const aperture = { get isConnected() { return connected(); } } as HTMLElement;
        const flight = playMemorySplat(aperture, {
          element: picture as HTMLImageElement,
          rect: { left: 0, top: 0, width: 360, height: 240 },
        }, "arrive", undefined, aperture);
        expect(flight).toBeDefined();
        if (reason === "step") flight?.cancel();
        else view.dispatchEvent(new Event(reason));
        picture.dispatchEvent(new Event("load"));
        expect(connected).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});
