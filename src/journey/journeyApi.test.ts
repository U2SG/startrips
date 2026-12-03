import { describe, expect, it, vi } from "vitest";
import {
  createHomeBasePeriod,
  createJourney,
  enqueueCoverReveal,
  deleteJourney,
  deleteMedia,
  everydayFragmentClient,
  getPrivateMediaRead,
  listHomeBasePeriods,
  listJourneys,
  moveJourneyMedia,
  moveMediaBetweenJourneys,
  undoMediaMove,
  undoJourneyMediaMove,
  listHomeBaseDismissals,
  recordHomeBaseDismissal,
  reorderJourneyMedia,
  restoreJourney,
  reverseGeocode,
  searchLocations,
  updateJourney,
} from "./journeyApi";

import { MAX_PRIVATE_MEDIA_READ_BATCH } from "./mediaReadContract";

const input = {
  title: "A",
  startedOn: "2026-08-11",
  endedOn: null,
  note: "",
  lightColor: "#f4ce73",
  routePoints: [{
    latitude: 1.3521,
    longitude: 103.8198,
    label: "",
    isStop: false,
    occurredAt: null,
  }],
};

describe("journeyApi", () => {
  it("enqueues the canonical cover with the member session and no worker credential or source override", async () => {
    const derivative = { id: "job-1", state: "queued", sourceMediaAssetId: "cover-1" };
    const fetcher = vi.fn(async () => Response.json({ derivative })) as unknown as typeof fetch;
    await expect(enqueueCoverReveal("journey-1", fetcher)).resolves.toEqual(derivative);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/cover-reveal/journeys/journey-1", {
      credentials: "include", method: "POST", headers: undefined,
    });
  });

  it("preserves an unverified source rejection without retrying the write", async () => {
    const fetcher = vi.fn(async () => Response.json(
      { error: "SOURCE_IDENTITY_UNVERIFIED" }, { status: 409 },
    )) as unknown as typeof fetch;
    await expect(enqueueCoverReveal("journey-1", fetcher)).rejects.toMatchObject({
      status: 409, code: "SOURCE_IDENTITY_UNVERIFIED",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("uses the credentialed tenant-scoped memory endpoint", async () => {
    const fetcher = vi.fn(async () => Response.json({ journeys: [] })) as unknown as typeof fetch;
    await expect(listJourneys(fetcher)).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledWith("/api/journeys", expect.objectContaining({
      cache: "no-store",
      credentials: "include",
    }));
  });

  it("reads owner-private Home Base periods from the existing credentialed endpoint", async () => {
    const periods = [{
      id: "home-1", startedOn: "2020-01-01", endedOn: null, label: "深圳", latitude: 22.5431, longitude: 114.0579, source: "manual",
    }];
    const fetcher = vi.fn(async () => Response.json({ periods })) as unknown as typeof fetch;
    await expect(listHomeBasePeriods(fetcher)).resolves.toEqual(periods);
    expect(fetcher).toHaveBeenCalledWith("/api/home-bases", expect.objectContaining({
      cache: "no-store", credentials: "include",
    }));
  });

  it("keeps Everyday create payload independent from Home selection", async () => {
    const fragment = {
      id: "fragment-1",
      occurredOn: "2020-05-06",
      latitude: 22.5431,
      longitude: 114.0579,
      placeLabel: "深圳",
      note: "晚风",
      homeBasePeriodId: null,
    };
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ fragment }));
    try {
      await expect(everydayFragmentClient.create({
        occurredOn: fragment.occurredOn,
        latitude: fragment.latitude,
        longitude: fragment.longitude,
        placeLabel: fragment.placeLabel,
        note: fragment.note,
        homeBasePeriodId: null,
      })).resolves.toEqual(fragment);
      const [, init] = fetcher.mock.calls[0];
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toEqual({
        occurredOn: fragment.occurredOn,
        latitude: fragment.latitude,
        longitude: fragment.longitude,
        placeLabel: fragment.placeLabel,
        note: fragment.note,
      });
      expect(Object.keys(body)).not.toContain("homeBasePeriodId");
    } finally {
      fetcher.mockRestore();
    }
  });

  it("preserves an explicit Home association when the caller supplies one", async () => {
    const fragment = {
      id: "fragment-home",
      occurredOn: "2020-05-07",
      latitude: 22.5431,
      longitude: 114.0579,
      placeLabel: "深圳",
      note: "回家",
      homeBasePeriodId: "home-1",
    };
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ fragment }));
    try {
      await expect(everydayFragmentClient.create({
        occurredOn: fragment.occurredOn,
        latitude: fragment.latitude,
        longitude: fragment.longitude,
        placeLabel: fragment.placeLabel,
        note: fragment.note,
        homeBasePeriodId: fragment.homeBasePeriodId,
      })).resolves.toEqual(fragment);
      const [, init] = fetcher.mock.calls[0];
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.homeBasePeriodId).toBe(fragment.homeBasePeriodId);
    } finally {
      fetcher.mockRestore();
    }
  });

  it("confirms a first Home Base suggestion by creating a period", async () => {
    const period = {
      id: "home-1", label: "深圳", latitude: 22.5431, longitude: 114.0579,
      startedOn: "2026-01-04", endedOn: null, source: "suggested-confirmed",
    };
    const fetcher = vi.fn(async () => Response.json({ period })) as unknown as typeof fetch;
    const draft = {
      label: "深圳",
      latitude: 22.5431,
      longitude: 114.0579,
      startedOn: "2026-01-04",
      endedOn: null,
      source: "suggested-confirmed",
      suggestionProof: {
        evidenceDigest: "hbi-v2:test",
        evaluationDate: "2026-06-01",
        expectedState: "suggested",
        expectedCurrentHome: null,
      },
    } as const;
    await expect(createHomeBasePeriod(draft, fetcher)).resolves.toEqual(period);
    expect(fetcher).toHaveBeenCalledWith("/api/home-bases", expect.objectContaining({
      method: "POST",
      credentials: "include",
      body: JSON.stringify(draft),
    }));
  });

  it("confirms a move by sending the inferred onset as the new period start", async () => {
    // The previous period is closed by #231's own write path at exactly this
    // date; the client never patches or deletes the period it replaces.
    const fetcher = vi.fn(async () => Response.json({
      period: { id: "home-2", startedOn: "2026-05-02", endedOn: null },
    })) as unknown as typeof fetch;
    await createHomeBasePeriod({
      label: "东京",
      latitude: 35.689487,
      longitude: 139.691711,
      startedOn: "2026-05-02",
      endedOn: null,
      source: "suggested-confirmed",
      suggestionProof: {
        evidenceDigest: "hbi-v2:test-move",
        evaluationDate: "2026-06-01",
        expectedState: "move_suggested",
        expectedCurrentHome: {
          id: "home-1",
          latitude: 22.5431,
          longitude: 114.0579,
          startedOn: "2020-01-01",
          endedOn: null,
        },
      },
    }, fetcher);
    const [, init] = (fetcher as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0];
    expect(JSON.parse(String(init.body))).toMatchObject({
      startedOn: "2026-05-02",
      endedOn: null,
    });
    expect((fetcher as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(1);
  });

  it("reads and records the Home Base dismissal without naming an atlas", async () => {
    const dismissal = { kind: "soft", digest: "hbv1:1:2:3", dismissedAt: "2026-04-02" };
    const reader = vi.fn(async () => Response.json({ dismissals: [dismissal] })) as unknown as typeof fetch;
    await expect(listHomeBaseDismissals(reader)).resolves.toEqual([dismissal]);
    expect(reader).toHaveBeenCalledWith("/api/home-bases/dismissal", expect.objectContaining({
      cache: "no-store", credentials: "include",
    }));

    const writer = vi.fn(async () => Response.json({ dismissal })) as unknown as typeof fetch;
    await expect(recordHomeBaseDismissal({
      kind: "soft", evidenceDigest: "hbv1:1:2:3", dismissedOn: "2026-04-02",
    }, writer)).resolves.toEqual(dismissal);
    const [, init] = (writer as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      kind: "soft", evidenceDigest: "hbv1:1:2:3", dismissedOn: "2026-04-02",
    });
    expect(Object.keys(body)).not.toContain("atlasId");
    expect(Object.keys(body)).not.toContain("organizationId");
  });

  it("preserves structured server errors", async () => {
    const fetcher = vi.fn(async () => Response.json(
      { error: "INVALID_JOURNEY", message: "Invalid journey data" },
      { status: 400 },
    )) as unknown as typeof fetch;
    const request = createJourney(input, fetcher);
    await expect(request).rejects.toMatchObject({
      status: 400,
      code: "INVALID_JOURNEY",
      message: "Invalid journey data",
    });
  });

  it("updates a tenant-scoped journey with PATCH", async () => {
    const updateInput = {
      ...input,
      revision: 3,
      routePoints: [{
        ...input.routePoints[0],
        id: "11111111-1111-4111-8111-111111111111",
        regionContext: "Singapore",
        placeRole: "accommodation" as const,
        overviewVisibility: "main" as const,
      }],
    };
    const journey = {
      id: "journey-1",
      ...updateInput,
      revision: 4,
      routePoints: updateInput.routePoints.map((point, sortOrder) => ({
        ...point, journeyId: "journey-1", sortOrder, createdAt: "2026-08-11T00:00:00.000Z",
      })),
      media: [],
    };
    const fetcher = vi.fn(async () => Response.json({ journey })) as unknown as typeof fetch;

    await expect(updateJourney("journey-1", updateInput, fetcher)).resolves.toEqual(journey);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/journeys/journey-1",
      expect.objectContaining({
        method: "PATCH",
        credentials: "include",
        body: JSON.stringify(updateInput),
      }),
    );
  });

  it("deletes a tenant-scoped journey with DELETE", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;

    await expect(deleteJourney("journey-1", fetcher)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith(
      "/api/journeys/journey-1",
      expect.objectContaining({
        method: "DELETE",
        credentials: "include",
      }),
    );
  });

  it("deletes a private media asset with DELETE", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;

    await expect(deleteMedia("asset-1", fetcher)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith(
      "/api/uploads/assets/asset-1",
      expect.objectContaining({
        method: "DELETE",
        credentials: "include",
      }),
    );
  });

  it("reorders the complete journey media list with POST", async () => {
    const journey = { id: "journey-1", media: [] };
    const fetcher = vi.fn(async () => Response.json({ journey })) as unknown as typeof fetch;

    await expect(reorderJourneyMedia("journey-1", ["asset-2", "asset-1"], fetcher))
      .resolves.toEqual(journey);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/uploads/assets/reorder",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({
          journeyId: "journey-1",
          assetIds: ["asset-2", "asset-1"],
        }),
      }),
    );
  });

  it("moves a batch of media onto a route point with POST", async () => {
    const journey = { id: "journey-1", media: [] };
    const fetcher = vi.fn(async () => Response.json({ journey })) as unknown as typeof fetch;

    await expect(moveJourneyMedia("journey-1", ["asset-1", "asset-2"], "point-1", fetcher))
      .resolves.toEqual(journey);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/uploads/assets/move",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({
          journeyId: "journey-1",
          assetIds: ["asset-1", "asset-2"],
          routePointId: "point-1",
        }),
      }),
    );
  });

  it("moves a batch of media back to the whole journey with a null route point", async () => {
    const journey = { id: "journey-1", media: [] };
    const fetcher = vi.fn(async () => Response.json({ journey })) as unknown as typeof fetch;

    await expect(moveJourneyMedia("journey-1", ["asset-1"], null, fetcher))
      .resolves.toEqual(journey);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/uploads/assets/move",
      expect.objectContaining({
        body: JSON.stringify({
          journeyId: "journey-1",
          assetIds: ["asset-1"],
          routePointId: null,
        }),
      }),
    );
  });

  it("moves media between journeys and returns canonical source/destination plus undo", async () => {
    const sourceJourney = { id: "journey-a", media: [] };
    const destinationJourney = { id: "journey-b", media: [] };
    const undo = {
      sourceJourneyId: "journey-a",
      targetJourneyId: "journey-b",
      assetIds: ["asset-1"],
      targetRoutePointId: "point-b",
      sourceOrder: ["asset-1", "asset-2"],
      targetOrder: ["asset-existing", "asset-1"],
      sourceCoverMediaAssetId: "asset-1",
      placements: [{ assetId: "asset-1", routePointId: null }],
    };
    const fetcher = vi.fn(async () => Response.json({ sourceJourney, destinationJourney, undo })) as unknown as typeof fetch;

    await expect(moveMediaBetweenJourneys(
      "journey-a",
      "journey-b",
      ["asset-1"],
      "point-b",
      fetcher,
    )).resolves.toEqual({ sourceJourney, destinationJourney, undo });
    expect(fetcher).toHaveBeenCalledWith(
      "/api/uploads/assets/move",
      expect.objectContaining({
        body: JSON.stringify({
          journeyId: "journey-a",
          targetJourneyId: "journey-b",
          assetIds: ["asset-1"],
          routePointId: "point-b",
        }),
      }),
    );
  });

  it("posts the server-generated descriptor to undo a cross-journey move", async () => {
    const undo = {
      sourceJourneyId: "journey-a",
      targetJourneyId: "journey-b",
      assetIds: ["asset-1"],
      targetRoutePointId: "point-b",
      sourceOrder: ["asset-1", "asset-2"],
      targetOrder: ["asset-existing", "asset-1"],
      sourceCoverMediaAssetId: "asset-1",
      placements: [{ assetId: "asset-1", routePointId: null }],
    };
    const payload = {
      sourceJourney: { id: "journey-a", media: [] },
      destinationJourney: { id: "journey-b", media: [] },
    };
    const fetcher = vi.fn(async () => Response.json(payload)) as unknown as typeof fetch;

    await expect(undoMediaMove(undo, fetcher)).resolves.toEqual(payload);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/uploads/assets/move/undo",
      expect.objectContaining({ body: JSON.stringify(undo) }),
    );
  });

  it("undoes a media move with previous assignments and canonical order", async () => {
    const journey = { id: "journey-1", media: [] };
    const fetcher = vi.fn(async () => Response.json({ journey })) as unknown as typeof fetch;
    const undo = {
      journeyId: "journey-1",
      expectedRoutePointId: "point-2",
      assignments: [
        { assetId: "asset-1", routePointId: null },
        { assetId: "asset-2", routePointId: "point-1" },
      ],
      assetOrder: ["asset-1", "asset-3", "asset-2"],
    };

    await expect(undoJourneyMediaMove(undo, fetcher)).resolves.toEqual(journey);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/uploads/assets/move/undo",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify(undo),
      }),
    );
  });

  it("resolves a coordinate to a named place with attribution", async () => {
    const response = {
      result: {
        id: "R:123",
        label: "Shenzhen",
        context: "Guangdong, China",
        countryCode: "CN",
        latitude: 22.5445741,
        longitude: 114.0545429,
      },
      attribution: {
        label: "© OpenStreetMap contributors",
        url: "https://www.openstreetmap.org/copyright",
      },
    };
    const fetcher = vi.fn(async () => Response.json(response)) as unknown as typeof fetch;

    await expect(reverseGeocode(22.5445741, 114.0545429, fetcher)).resolves.toEqual(response);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/locations/reverse?latitude=22.5445741&longitude=114.0545429",
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("bounds reverse geocode so lookup degradation cannot block the composer", async () => {
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => (
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        }, { once: true });
      })
    )) as unknown as typeof fetch;

    await expect(reverseGeocode(22.5, 114, fetcher, 5)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "/api/locations/reverse?latitude=22.5&longitude=114",
      expect.objectContaining({
        credentials: "include",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("restores a recoverable journey with POST", async () => {
    const journey = { id: "journey-1", ...input, routePoints: [], media: [] };
    const fetcher = vi.fn(async () => Response.json({ journey })) as unknown as typeof fetch;

    await expect(restoreJourney("journey-1", fetcher)).resolves.toEqual(journey);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/journeys/journey-1/restore",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
  });

  it("preserves precise location results and provider attribution", async () => {
    const response = {
      results: [{
        id: "node:456",
        label: "National Gallery Singapore",
        context: "St Andrew's Road, Singapore",
        countryCode: "SG",
        latitude: 1.2905434,
        longitude: 103.8515221,
      }],
      attribution: {
        label: "© OpenStreetMap contributors",
        url: "https://www.openstreetmap.org/copyright",
      },
    };
    const fetcher = vi.fn(async () => Response.json(response)) as unknown as typeof fetch;

    await expect(searchLocations("National Gallery Singapore", fetcher)).resolves.toEqual(response);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/locations/search?q=National%20Gallery%20Singapore",
      expect.objectContaining({ credentials: "include" }),
    );

    await searchLocations("新加坡国家美术馆", fetcher, {
      aliases: ["National Gallery Singapore"],
      searchArea: "Singapore",
      countryCode: "SG",
    });
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/locations/search?q=%E6%96%B0%E5%8A%A0%E5%9D%A1%E5%9B%BD%E5%AE%B6%E7%BE%8E%E6%9C%AF%E9%A6%86&alias=National%20Gallery%20Singapore&area=Singapore&country=SG",
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("sends a Journey-context focus as lat and lon only when one is given", async () => {
    const fetcher = vi.fn(async () => Response.json({ results: [], attribution: null })) as unknown as typeof fetch;

    await searchLocations("Central Park", fetcher, {
      focus: { latitude: 40.7128, longitude: -74.006 },
    });
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/locations/search?q=Central%20Park&lat=40.7128&lon=-74.006",
      expect.objectContaining({ credentials: "include" }),
    );

    await searchLocations("Central Park", fetcher, { focus: null });
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/locations/search?q=Central%20Park",
      expect.objectContaining({ credentials: "include" }),
    );
  });
});

describe("private media read batching", () => {
  const read = { url: "https://media.example/asset", expiresAt: "2026-12-03T12:15:00.000Z" };

  it("coalesces eight same-tick Journey reads, preserving previews and duplicate callers", async () => {
    const assetIds = Array.from({ length: 8 }, (_, index) => `asset-${index}`);
    const preview = { ...read, url: "https://media.example/preview", mimeType: "image/jpeg", width: 320, height: 240 };
    const results = assetIds.map((id, index) => ({ ...read, url: `${read.url}/${id}`, ...(index === 0 ? { preview } : {}) }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({ reads: Object.fromEntries(assetIds.map((id, index) => [id, results[index]])) }),
    );
    const reads = assetIds.map((id) => getPrivateMediaRead(id, fetcher));
    reads.push(getPrivateMediaRead(assetIds[0], fetcher));

    expect(fetcher).not.toHaveBeenCalled();
    await expect(Promise.all(reads)).resolves.toEqual([...results, results[0]]);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/uploads/assets/read-urls", {
      credentials: "include",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assetIds }),
    });
  });

  it("preserves missing-asset errors and performs a fresh read on renewal", async () => {
    const renewed = { ...read, url: "https://media.example/renewed" };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ reads: { owned: read } }))
      .mockResolvedValueOnce(Response.json(renewed));
    const owned = getPrivateMediaRead("owned", fetcher);
    const missing = getPrivateMediaRead("missing", fetcher);
    await Promise.all([
      expect(owned).resolves.toEqual(read),
      expect(missing).rejects.toMatchObject({ status: 404, code: "MEDIA_NOT_FOUND" }),
    ]);
    await expect(getPrivateMediaRead("owned", fetcher)).resolves.toEqual(renewed);
    expect(fetcher).toHaveBeenLastCalledWith("/api/uploads/assets/owned/read-url", {
      credentials: "include", headers: undefined,
    });
  });

  it("splits oversized queues and isolates transports and batch failures", async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const { assetIds } = JSON.parse(String(init?.body)) as { assetIds: string[] };
      if (assetIds[0] === "asset-0") {
        return Response.json({ error: "STORAGE_UNAVAILABLE" }, { status: 503 });
      }
      return Response.json({ reads: Object.fromEntries(assetIds.map((id) => [id, read])) });
    });
    const other = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(read));
    const reads = Array.from({ length: MAX_PRIVATE_MEDIA_READ_BATCH + 2 }, (_, index) =>
      getPrivateMediaRead(`asset-${index}`, fetcher));
    const independent = getPrivateMediaRead("asset-0", other);
    const results = await Promise.allSettled(reads);

    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).assetIds.length))
      .toEqual([MAX_PRIVATE_MEDIA_READ_BATCH, 2]);
    expect(results.slice(0, MAX_PRIVATE_MEDIA_READ_BATCH)).toEqual(
      Array.from({ length: MAX_PRIVATE_MEDIA_READ_BATCH }, () => ({
        status: "rejected",
        reason: expect.objectContaining({ status: 503, code: "STORAGE_UNAVAILABLE" }),
      })),
    );
    expect(results.slice(-2)).toEqual([{ status: "fulfilled", value: read }, { status: "fulfilled", value: read }]);
    await expect(independent).resolves.toEqual(read);
    expect(other).toHaveBeenCalledTimes(1);
  });
});
