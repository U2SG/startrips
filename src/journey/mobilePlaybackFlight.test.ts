import { describe, expect, it } from "vitest";
import { flightOrigin } from "./mobilePlaybackFlight";

describe("mobile playback flight", () => {
  const frame = { left: 30, top: 210, width: 330, height: 240 };
  const viewport = { innerWidth: 390, innerHeight: 844 };
  it("lands the media center on the projected marker, even with a letterboxed aperture", () => {
    const marker = { left: 130, top: 400, width: 10, height: 12 };
    expect(flightOrigin(marker, frame, viewport)).toContain("translate3d(-60px, 76px, 0px)");
  });

  it("never invents an origin for a hidden or off-screen point", () => {
    for (const marker of [null, { ...frame, width: 0 }, { ...frame, top: 850 }, { ...frame, left: NaN }]) {
      expect(flightOrigin(marker, frame, viewport)).toBeNull();
    }
  });
});
