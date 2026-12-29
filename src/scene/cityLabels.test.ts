import { Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import {
  cityCandidateScore,
  cityLabelFacingThreshold,
  createCityCandidateWindow,
  loadCityTiers,
  parseCityList,
  resolveCityDisplayName,
  selectCityCandidates,
  type CityPoint,
} from "./cityLabels";
import { latLonToVector3, ROUTE_ANCHOR_RADIUS } from "./geo";
import { isSphericalPointVisible } from "./projection";

describe("parseCityList", () => {
  it("shares one complete, ordered tier across concurrent requests while yielding", async () => {
    const rows = Array.from({ length: 6400 }, (_, i) =>
      ({ n: String(i), la: i % 80, lo: 45, p: 20000 - i, r: 2 }));
    rows[3072].la = 150;
    const fetchTier = vi.fn(async () => ({ ok: true, json: async () => ({ cities: rows }) }));
    vi.stubGlobal("fetch", fetchTier);
    try {
      const first = loadCityTiers("/test/regional.json");
      expect(loadCityTiers("/test/regional.json")).toBe(first);
      const { cities } = await first;
      expect(cities.map(city => city.name)).toEqual(rows.filter(row => row.la <= 90).map(row => row.n));
      expect(fetchTier).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("parses the compact GeoNames build with unit directions and ranks", () => {
    const cities = parseCityList({
      cities: [
        { n: "Zhengzhou", la: 34.75, lo: 113.63, p: 4672120, r: 1 },
        { n: "Small", la: 10, lo: 20, p: 15000, r: 3 },
      ],
    });
    expect(cities.map((city) => city.name)).toEqual(["Zhengzhou", "Small"]);
    expect(cities[0]).toMatchObject({ latitude: 34.75, longitude: 113.63, rank: 1 });
    expect(cities[1].rank).toBe(3);
    const [x, y, z] = cities[1].direction;
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 10);
  });

  it("parses the localized `z` field into localizedName (#16)", () => {
    const cities = parseCityList({
      cities: [
        { n: "Shenzhen", z: "深圳", la: 22.54, lo: 114.06, p: 17000000, r: 2 },
        { n: "NoZh", la: 10, lo: 20, p: 1000, r: 3 },
        { n: "EmptyZh", z: "   ", la: 5, lo: 5, p: 500, r: 3 },
      ],
    });
    expect(cities[0].localizedName).toBe("深圳");
    expect(cities[1].localizedName).toBeUndefined();
    expect(cities[2].localizedName).toBeUndefined();
  });

  it("clamps invalid ranks and skips unnamed, unlocated, or out-of-range entries", () => {
    const cities = parseCityList({
      cities: [
        { n: "", la: 1, lo: 1, p: 100, r: 1 },
        { n: "No Coords", p: 100, r: 1 },
        { n: "Bad Range", la: 91, lo: 200, p: 100, r: 1 },
        { n: "No Pop", la: 5, lo: 5, r: 1 },
        { n: "Bad Rank", la: 5, lo: 5, p: 50, r: 99 },
        { n: "Valid", la: 5, lo: 5, p: 50, r: 2 },
      ],
    });
    expect(cities.map((city) => city.name)).toEqual(["Bad Rank", "Valid"]);
    expect(cities[0].rank).toBe(3);
  });
});

describe("resolveCityDisplayName (#16)", () => {
  const city = {
    name: "Shenzhen",
    localizedName: "深圳",
  };

  it("uses the localized name for Chinese locales", () => {
    expect(resolveCityDisplayName(city, "zh-CN")).toBe("深圳");
    expect(resolveCityDisplayName(city, "zh-Hans")).toBe("深圳");
    expect(resolveCityDisplayName(city, "zh")).toBe("深圳");
  });

  it("falls back to the asciiname when no localized name exists", () => {
    expect(resolveCityDisplayName({ name: "Paris", localizedName: undefined }, "zh-CN"))
      .toBe("Paris");
  });

  it("prefers the asciiname for non-Chinese locales", () => {
    expect(resolveCityDisplayName(city, "en")).toBe("Shenzhen");
    expect(resolveCityDisplayName(city, "en-US")).toBe("Shenzhen");
  });
});

describe("city candidate window", () => {
  it("preserves every eligible city in priority order through pans, zooms and tier changes", () => {
    const windowFor = createCityCandidateWindow();
    const cities = parseCityList({ cities: Array.from({ length: 1800 }, (_, i) => ({
      n: String(i), la: (i % 5 - 2) * 20, lo: Math.floor(i / 5) - 180, p: 1000 + i, r: i % 4,
    })) });
    const capitals = cities.filter(city => city.rank <= 1);
    let persisted = new Set<CityPoint>();
    for (const [longitude, distance, tier] of [
      [0, 2, capitals], [0, 2, cities], [3, 2.05, cities], [9, 2.3, cities],
      [12, 1.02, cities], [11, 1.03, cities], [11, 4, cities], [179, 4, cities],
      [-179, 4, cities], [-179, 4, capitals], [45, 0.95, cities],
    ] as const) {
      const position = latLonToVector3(0, longitude, distance * ROUTE_ANCHOR_RADIUS);
      const camera = [position.x, position.y, position.z] as const;
      const point = new Vector3();
      const visible = (city: CityPoint) => isSphericalPointVisible(position,
        point.set(...city.direction).multiplyScalar(ROUTE_ANCHOR_RADIUS));
      const select = (source: readonly CityPoint[]) =>
        selectCityCandidates(source, camera, 0.3, cities.length, 3, persisted, visible);
      const expected = select(tier);
      const candidates = windowFor(tier, camera, 0.3);
      expect(candidates.length).toBeLessThan(tier.length);
      const actual = select(candidates);
      expect(actual.length).toBe(expected.length);
      expect(actual.every((city, i) => city === expected[i])).toBe(true);
      persisted = new Set(expected.slice(-12));
    }
  });
});

describe("selectCityCandidates", () => {
  // Facing along +X (globe-local): (0,0) is dead center, (45,10) is nearby
  // (facing ~0.70), (180,0) faces away entirely.
  const cities = parseCityList({
    cities: [
      { n: "Far", la: 0, lo: 0, p: 9000, r: 1 },
      { n: "Behind", la: 0, lo: 180, p: 500, r: 1 },
      { n: "Near", la: 10, lo: 45, p: 100, r: 1 },
    ],
  });

  it("orders cities nearest the view center first", () => {
    const result = selectCityCandidates(cities, [1, 0, 0], 0.5, 10);
    expect(result.map((city) => city.name)).toEqual(["Far", "Near"]);
  });

  it("filters out cities that face away from the camera", () => {
    const result = selectCityCandidates(cities, [1, 0, 0], 0.9, 10);
    expect(result.map((city) => city.name)).toEqual(["Far"]);
  });

  it("applies the candidate limit", () => {
    const result = selectCityCandidates(cities, [1, 0, 0], 0.5, 1);
    expect(result.map((city) => city.name)).toEqual(["Far"]);
  });

  it("breaks facing ties by population", () => {
    const sameSpot = parseCityList({
      cities: [
        { n: "Big", la: 0, lo: 0, p: 9000, r: 1 },
        { n: "Small", la: 0, lo: 0, p: 10, r: 1 },
      ],
    });
    const result = selectCityCandidates(sameSpot, [1, 0, 0], 0.5, 10);
    expect(result.map((city) => city.name)).toEqual(["Big", "Small"]);
  });

  it("keeps the population term exact for loaded and edited cities", () => {
    for (const population of [cities[0].population, 91_023, 51_234_567]) {
      const city = { ...cities[0], population };
      const expected = ((0.85 - 0.3) / (1 - 0.3)) * 320 + 40 + Math.min(180, Math.log10(population) * 24);
      expect(cityCandidateScore(city, 0.85, 0.3)).toBe(expected);
    }
  });

  it("keeps exact ties in source order and still checks name tie-breakers and persistent cities", () => {
    const sameSpot = parseCityList({ cities: ["Bravo", "Bravo", "Charlie", "Alpha", "Zulu"].map(n =>
      ({ n, la: 0, lo: 0, p: 1000, r: 1 }),
    ) });
    const visible = selectCityCandidates(sameSpot, [1, 0, 0], 0.3, 1, 3, new Set([sameSpot[4]]),
      city => city.name !== "Alpha" && city.name !== "Zulu");
    expect(visible[0]).toBe(sameSpot[0]);
    expect(selectCityCandidates(sameSpot, [1, 0, 0], 0.3, 1)[0]).toBe(sameSpot[3]);
    expect(selectCityCandidates(sameSpot, [1, 0, 0], 0.3, 1, 3, new Set([sameSpot[4]]))[0]).toBe(sameSpot[4]);
  });

  it("filters by containment rank", () => {
    const ranked = parseCityList({
      cities: [
        { n: "Capital", la: 0, lo: 0, p: 100, r: 0 },
        { n: "Province", la: 0, lo: 1, p: 90, r: 1 },
        { n: "Prefecture", la: 0, lo: 2, p: 80, r: 2 },
        { n: "Town", la: 0, lo: 3, p: 70, r: 3 },
      ],
    });
    const capitals = selectCityCandidates(ranked, [1, 0, 0], 0.5, 10, 1);
    expect(capitals.map((city) => city.name)).toEqual(["Capital", "Province"]);
    const prefectures = selectCityCandidates(ranked, [1, 0, 0], 0.5, 10, 2);
    expect(prefectures.map((city) => city.name)).toEqual([
      "Capital",
      "Province",
      "Prefecture",
    ]);
    const all = selectCityCandidates(ranked, [1, 0, 0], 0.5, 10);
    expect(all.map((city) => city.name)).toEqual([
      "Capital",
      "Province",
      "Prefecture",
      "Town",
    ]);
  });

  it("normalizes the facing direction and handles a zero vector", () => {
    expect(selectCityCandidates(cities, [0, 0, 0], 0.5, 10)).toEqual([]);
    const doubled = selectCityCandidates(cities, [2, 0, 0], 0.5, 10);
    expect(doubled.map((city) => city.name)).toEqual(["Far", "Near"]);
  });
});


describe("stable zoom-aware city candidate policy (#79)", () => {
  const pearlRiverDelta = parseCityList({
    cities: [
      { n: "Hong Kong", z: "香港", la: 22.27832, lo: 114.17469, p: 7396076, r: 0 },
      { n: "Shenzhen", z: "深圳", la: 22.54554, lo: 114.0683, p: 17494398, r: 2 },
      { n: "Guangzhou", z: "广州", la: 23.11667, lo: 113.25, p: 16096724, r: 1 },
      { n: "Dongguan", z: "东莞市", la: 23.01797, lo: 113.74866, p: 9644871, r: 2 },
      { n: "Foshan", z: "佛山市", la: 23.02677, lo: 113.13148, p: 9042509, r: 2 },
      { n: "Zhuhai", z: "珠海市", la: 22.27694, lo: 113.56778, p: 2207090, r: 2 },
      { n: "Huizhou", z: "惠州市", la: 23.11147, lo: 114.41523, p: 2900113, r: 2 },
      { n: "Macau", z: "澳门", la: 22.20056, lo: 113.54611, p: 649335, r: 0 },
    ],
  });

  it("does not narrow candidate coverage as globe scale increases", () => {
    expect(cityLabelFacingThreshold(1)).toBe(cityLabelFacingThreshold(2));
    expect(cityLabelFacingThreshold(2)).toBe(cityLabelFacingThreshold(3));
  });

  it("keeps major Pearl River Delta anchors ahead of lower-priority neighbors", () => {
    const shenzhen = pearlRiverDelta.find((city) => city.name === "Shenzhen")!;
    const result = selectCityCandidates(
      pearlRiverDelta,
      shenzhen.direction,
      cityLabelFacingThreshold(2.5),
      8,
      3,
    );
    const names = result.map((city) => city.name);
    expect(names).toContain("Hong Kong");
    expect(names).toContain("Shenzhen");
    expect(names).toContain("Guangzhou");
    expect(names.indexOf("Hong Kong")).toBeLessThan(names.indexOf("Dongguan"));
  });

  it("keeps a centered prefecture city inside a crowded fixed candidate budget", () => {
    const crowded = parseCityList({ cities: [
      { n: "Centered Local", la: 0, lo: 0, p: 12000000, r: 2 },
      ...Array.from({ length: 90 }, (_, index) => ({
        n: `Administrative ${index}`,
        la: 0,
        lo: 28 + (index % 28),
        p: 20000000 - index,
        r: index % 2,
      })),
    ] });
    const centered = crowded.find((city) => city.name === "Centered Local")!;
    const result = selectCityCandidates(crowded, centered.direction, 0.3, 72, 2);
    expect(result.map((city) => city.name)).toContain("Centered Local");
  });

  it("explicitly reserves eligible persistent candidates across crowded tier expansion", () => {
    const base = parseCityList({ cities: [
      ...Array.from({ length: 72 }, (_, index) => ({
        n: `Existing ${index}`,
        la: 0,
        lo: index * 0.15,
        p: 1000000 - index,
        r: 1,
      })),
      ...Array.from({ length: 90 }, (_, index) => ({
        n: `New ${index}`,
        la: 0,
        lo: index * 0.1,
        p: 2000000 - index,
        r: 2,
      })),
    ] });
    const before = selectCityCandidates(base, [1, 0, 0], 0.3, 72, 1);
    const after = selectCityCandidates(base, [1, 0, 0], 0.3, 72, 2, new Set(before));
    expect(after).toHaveLength(72);
    for (const city of before) expect(after).toContain(city);
  });

  it("applies viewport eligibility before consuming the fixed candidate budget", () => {
    const crowded = parseCityList({ cities: [
      ...Array.from({ length: 90 }, (_, index) => ({
        n: `Offscreen ${index}`,
        la: 0,
        lo: index * 0.05,
        p: 3000000 - index,
        r: 0,
      })),
      ...Array.from({ length: 72 }, (_, index) => ({
        n: `Onscreen ${index}`,
        la: 0,
        lo: 5 + index * 0.05,
        p: 1000000 - index,
        r: 2,
      })),
    ] });
    const result = selectCityCandidates(
      crowded,
      [1, 0, 0],
      0.3,
      72,
      2,
      new Set(),
      (city) => city.name.startsWith("Onscreen"),
    );
    expect(result).toHaveLength(72);
    expect(result.every((city) => city.name.startsWith("Onscreen"))).toBe(true);
  });

  it("keeps the retained candidate set bounded for a large regional source", () => {
    const many = parseCityList({ cities: Array.from({ length: 5000 }, (_, index) => ({
      n: `City ${index}`,
      la: (index % 80) * 0.1,
      lo: (index % 120) * 0.1,
      p: 1000000 + index,
      r: index % 4,
    })) });
    const result = selectCityCandidates(many, [1, 0, 0], 0.3, 72, 3);
    expect(result).toHaveLength(72);
    expect(new Set(result).size).toBe(72);
  });

  it("skips viewport projection only after enough eligible cities outrank the rest", () => {
    const ordered = parseCityList({ cities: Array.from({ length: 5000 }, (_, i) => ({
      n: `City ${i}`, la: 0, lo: 0, p: 100000 - i, r: 1,
    })) });
    let checks = 0;
    const result = selectCityCandidates(ordered, [1, 0, 0], 0.3, 72, 3, new Set(), city => {
      checks++;
      return city.population <= 99980;
    });
    expect(result).toEqual(ordered.slice(20, 92));
    expect(checks).toBe(92);
  });

  it("uses persistence as hysteresis for otherwise equivalent nearby labels", () => {
    const twins = parseCityList({ cities: [
      { n: "Visible", la: 22.5, lo: 114, p: 1000000, r: 2 },
      { n: "Challenger", la: 22.5, lo: 114, p: 1000000, r: 2 },
    ] });
    const persistent = new Set([twins[0]]);
    const result = selectCityCandidates(
      twins,
      twins[0].direction,
      0.3,
      1,
      3,
      persistent,
    );
    expect(result[0].name).toBe("Visible");
  });

  it("expanding rank tiers is monotonic for a fixed view", () => {
    const shenzhen = pearlRiverDelta.find((city) => city.name === "Shenzhen")!;
    const capitals = selectCityCandidates(pearlRiverDelta, shenzhen.direction, 0.3, 72, 1);
    const prefectures = selectCityCandidates(
      pearlRiverDelta,
      shenzhen.direction,
      0.3,
      72,
      2,
      new Set(capitals),
    );
    const prefectureSet = new Set(prefectures);
    for (const city of capitals) expect(prefectureSet.has(city)).toBe(true);
    expect(prefectures.length).toBeGreaterThanOrEqual(capitals.length);
  });
});
