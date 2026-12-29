import { describe, expect, it, vi } from "vitest";
import { playbackMediaMarker } from "./playbackMediaMarker";

describe("playback media origin", () => {
  const point = { id: "first", journeyId: "trip" };
  const asset = { id: "photo", journeyId: "trip", routePointId: "first", fileName: "photo", mimeType: "image/jpeg",
    bytes: 1, sortOrder: 0, createdAt: "" };
  const source = { id: "trip", media: [asset] };

  it("keeps a real but currently hidden marker hidden", () => {
    const locate = vi.fn(() => null);
    expect(playbackMediaMarker(source, point, asset.id, locate)).toBeNull();
    expect(locate).toHaveBeenCalledWith("trip", "first");
  });

  it.each([null, "other"])("ignores chapter placement for original owner %s", (routePointId) => {
    const locate = vi.fn(() => null);
    const original = { ...source, media: [{ ...asset, routePointId }] };
    expect(playbackMediaMarker(original, point, asset.id, locate)).toBe("overview");
    expect(locate).not.toHaveBeenCalled();
  });

  it("does not guess which place a missing or stale frame belongs to", () => {
    const locate = vi.fn(() => null);
    expect(playbackMediaMarker(null, point, asset.id, locate)).toBe("overview");
    expect(playbackMediaMarker(source, point, "missing", locate)).toBe("overview");
    expect(playbackMediaMarker({ ...source, id: "another" }, point, asset.id, locate)).toBe("overview");
    expect(locate).not.toHaveBeenCalled();
  });
});
