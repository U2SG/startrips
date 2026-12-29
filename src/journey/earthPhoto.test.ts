import { describe, expect, it } from "vitest";
import { photoCrop } from "./earthPhoto";
import { canPreviewCover } from "./MobileHorizon";
import type { JourneyMediaAsset } from "./types";

describe("mobile cover projection", () => {
  it("samples the centred cover crop in both orientations", () => {
    const box = { left: 12, top: 240, width: 200, height: 100 };
    expect(photoCrop(1200, 400, box)).toEqual({ x: 200, y: 0, width: 800, height: 400 });
    expect(photoCrop(400, 800, box)).toEqual({ x: 0, y: 300, width: 400, height: 200 });
  });

  it("only falls back to small stills when a preview is unavailable", () => {
    const photo: JourneyMediaAsset = {
      id: "asset-cover",
      journeyId: "journey-1",
      routePointId: null,
      fileName: "cover.jpg",
      mimeType: "image/jpeg",
      bytes: 900_000,
      sortOrder: 0,
      createdAt: "2026-09-01T00:00:00.000Z",
    };
    expect(canPreviewCover(photo)).toBe(true);
    expect(canPreviewCover({ ...photo, bytes: 900_001 })).toBe(false);
    expect(canPreviewCover({ ...photo, displayWidth: 3000, displayHeight: 2000 })).toBe(false);
    expect(canPreviewCover({ ...photo, mimeType: "video/mp4", previewState: "pending" })).toBe(false);
    expect(canPreviewCover({ ...photo, mimeType: "video/mp4", previewState: "ready" })).toBe(true);
  });
});
