import { GEOGRAPHIC_SURFACE_RADIUS, latLonToVector3, ROUTE_ANCHOR_RADIUS } from "./geo";

const RANK_BONUS = [60, 40, 20, 0];

function populationBonus(population: number) {
  return Math.min(180, Math.log10(Math.max(1, population)) * 24);
}

export type CityPoint = {
  name: string;
  /** Localized display name from the data pipeline (e.g. Chinese for Chinese
   *  cities), when the build produced one. Falls back to `name`. */
  localizedName?: string | null;
  latitude: number;
  longitude: number;
  population: number;
  /** GeoNames precomputes only the logarithmic term. Keep the source value
   * so callers supplying or updating their own CityPoint retain the same score. */
  readonly scoredPopulation?: number;
  readonly populationBonus?: number;
  /** Administrative containment rank: 0 national capital, 1 first-level
   *  capital (province), 2 second-level capital (prefecture), 3 others. */
  rank: number;
  /** Precomputed unit direction on the globe-local sphere (radius 1). */
  direction: readonly [number, number, number];
};

/**
 * Parse the compact GeoNames build (public/earth/cities.json): an array of
 * { n: asciiname, z?: localized name, la: latitude, lo: longitude, p:
 * population, r: rank } objects, pre-sorted by population descending.
 * Directions are computed once here so per-frame view filtering is pure dot
 * products.
 */
export function parseCityList(payload: { cities?: unknown }): CityPoint[] {
  if (!Array.isArray(payload.cities)) return [];
  const cities: CityPoint[] = [];
  for (const raw of payload.cities) {
    const entry = raw as {
      n?: unknown;
      z?: unknown;
      la?: unknown;
      lo?: unknown;
      p?: unknown;
      r?: unknown;
    };
    const name = typeof entry.n === "string" ? entry.n.trim() : "";
    const latitude = Number(entry.la);
    const longitude = Number(entry.lo);
    const population = Number(entry.p);
    const rank = Number(entry.r);
    if (
      !name
      || !Number.isFinite(latitude)
      || latitude < -90
      || latitude > 90
      || !Number.isFinite(longitude)
      || longitude < -180
      || longitude > 180
      || !Number.isFinite(population)
      || population <= 0
    ) {
      continue;
    }
    const vector = latLonToVector3(latitude, longitude, 1);
    const localizedName = typeof entry.z === "string" && entry.z.trim()
      ? entry.z.trim()
      : undefined;
    cities.push({
      name,
      localizedName,
      latitude,
      longitude,
      population,
      scoredPopulation: population,
      populationBonus: populationBonus(population),
      rank: Number.isFinite(rank) ? Math.max(0, Math.min(3, rank)) : 3,
      direction: [vector.x, vector.y, vector.z],
    });
  }
  return cities;
}

/**
 * #16: resolve a city's display label for the current UI locale. The data
 * pipeline provides `localizedName` (Chinese for Chinese cities); English
 * locales prefer the asciiname. This replaces any hand-maintained
 * english -> chinese dictionary: the mapping lives in the build data keyed by
 * stable GeoNames ids, not by string guessing.
 */
export function resolveCityDisplayName(
  city: Pick<CityPoint, "name" | "localizedName">,
  locale: string,
): string {
  if (locale.startsWith("zh")) {
    return city.localizedName ?? city.name;
  }
  return city.name;
}

/**
 * Pick the cities worth labeling for the current view. `facingDirection` is
 * the globe-local unit vector from the globe center toward the camera; cities
 * are filtered by how directly they face the camera (the threshold tightens
 * as the globe zooms in) and then sorted nearest-to-view-center first, with
 * population breaking ties. This is what makes zooming reveal nearby cities
 * instead of always the world's largest ones.
 *
 * `maxRank` enforces containment-aware zoom levels: pass 1 to show only
 * national/provincial capitals, 2 to add prefecture cities, or 3 (or omit)
 * for every city.
 */
/**
 * Candidate coverage must not shrink as the user zooms in. Screen-space
 * magnification already creates more room between nearby labels; tightening
 * the angular window at the same time made local context disappear exactly
 * when the user asked for more detail. Keep one stable regional window and
 * let zoom tiers add lower-rank places monotonically.
 */
export function cityLabelFacingThreshold(_scale: number): number {
  return 0.3;
}

/** Scene-local broad phase for immutable GeoNames tiers. Never cache scores or visibility. */
export function createCityCandidateWindow() {
  const margin = 0.12;
  let source: readonly CityPoint[] | undefined;
  let centerX = 0, centerY = 0, centerZ = 0, radius = 0;
  let candidates: CityPoint[] = [];
  return (cities: readonly CityPoint[], camera: readonly [number, number, number], threshold: number) => {
    const distance = Math.hypot(camera[0], camera[1], camera[2]);
    if (!distance || !Number.isFinite(distance)) return cities;
    const x = camera[0] / distance, y = camera[1] / distance, z = camera[2] / distance;
    // At a surface anchor the tangent plane faces the camera iff dot >= R / D.
    // Leave the grazing band to the exact segment test, including round-off.
    const floor = ROUTE_ANCHOR_RADIUS === GEOGRAPHIC_SURFACE_RADIUS && distance > GEOGRAPHIC_SURFACE_RADIUS
      ? Math.max(threshold, GEOGRAPHIC_SURFACE_RADIUS / distance - 1e-5) : threshold;
    // Unit directions satisfy |city - view|² = 2(1 - dot). By the triangle
    // inequality a translated cap still fits if its radius plus drift fits.
    // Also tighten a needlessly wide cache on a sustained zoom-in.
    const required = Math.sqrt(2 * (1 - floor));
    if (source === cities && radius - required <= 2 * margin
      && Math.hypot(x - centerX, y - centerY, z - centerZ) + required <= radius) return candidates;

    source = cities;
    centerX = x;
    centerY = y;
    centerZ = z;
    radius = required + margin;
    const minDot = 1 - radius * radius / 2 - 1e-9;
    candidates = cities.filter(({ direction }) =>
      direction[0] * x + direction[1] * y + direction[2] * z >= minDot);
    return candidates;
  };
}

type ScoredCityCandidate = {
  city: CityPoint;
  facing: number;
  score: number;
};

const ALL_CITY_CANDIDATES_RENDERABLE = () => true;

export function cityCandidateScore(
  city: CityPoint,
  facing: number,
  facingThreshold: number,
): number {
  const normalizedFacing = Math.max(0, Math.min(1,
    (facing - facingThreshold) / Math.max(0.0001, 1 - facingThreshold),
  ));
  // View proximity must dominate administrative rank. Large rank bonuses made
  // distant capitals consume the fixed candidate budget before centered local
  // cities could even reach screen-space collision placement. Rank remains a
  // useful preference among similarly positioned cities, but never outweighs
  // a materially better-facing lower-rank place.
  const rankBonus = RANK_BONUS[Math.max(0, Math.min(3, city.rank))] ?? 0;
  const bonus = city.scoredPopulation === city.population && city.populationBonus !== undefined
    ? city.populationBonus
    : populationBonus(city.population);
  // Preserve the addition order: regrouping the two static terms can round
  // differently at the heap boundary.
  return normalizedFacing * 320 + rankBonus + bonus;
}

function compareCityCandidatePriority(
  left: ScoredCityCandidate,
  right: ScoredCityCandidate,
): number {
  return right.score - left.score
    || right.facing - left.facing
    || right.city.population - left.city.population
    || left.city.name.localeCompare(right.city.name);
}

/**
 * Keep a fixed-size min-priority pool whose root is the worst retained city.
 * Each qualifying source city costs O(log k) comparisons and the pool never
 * grows past the label budget, avoiding a full regional sort every frame.
 */
function isWorseCityCandidate(left: ScoredCityCandidate, right: ScoredCityCandidate): boolean {
  return compareCityCandidatePriority(left, right) > 0;
}

function rawCityCandidateOutranks(
  city: CityPoint,
  facing: number,
  score: number,
  retained: ScoredCityCandidate,
): boolean {
  return score > retained.score
    || (score === retained.score && facing > retained.facing)
    || (score === retained.score
      && facing === retained.facing
      && city.population > retained.city.population)
    || (score === retained.score
      && facing === retained.facing
      && city.population === retained.city.population
      && city.name.localeCompare(retained.city.name) < 0);
}

function retainTopCityCandidate(
  heap: ScoredCityCandidate[],
  city: CityPoint,
  facing: number,
  score: number,
  limit: number,
) {
  if (heap.length < limit) {
    const candidate = { city, facing, score };
    heap.push(candidate);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!isWorseCityCandidate(heap[index], heap[parent])) break;
      [heap[index], heap[parent]] = [heap[parent], heap[index]];
      index = parent;
    }
    return;
  }

  heap[0] = { city, facing, score };
  let index = 0;
  while (true) {
    const left = index * 2 + 1;
    if (left >= heap.length) break;
    const right = left + 1;
    let worseChild = left;
    if (right < heap.length && isWorseCityCandidate(heap[right], heap[left])) worseChild = right;
    if (!isWorseCityCandidate(heap[worseChild], heap[index])) break;
    [heap[index], heap[worseChild]] = [heap[worseChild], heap[index]];
    index = worseChild;
  }
}

export function selectCityCandidates(
  cities: readonly CityPoint[],
  facingDirection: readonly [number, number, number],
  facingThreshold: number,
  limit: number,
  maxRank = 3,
  persistentCities: ReadonlySet<CityPoint> = new Set(),
  isRenderable: (city: CityPoint) => boolean = ALL_CITY_CANDIDATES_RENDERABLE,
): CityPoint[] {
  if (limit <= 0) return [];
  const facingLength = Math.hypot(
    facingDirection[0],
    facingDirection[1],
    facingDirection[2],
  );
  if (facingLength === 0) return [];
  const directionX = facingDirection[0] / facingLength;
  const directionY = facingDirection[1] / facingLength;
  const directionZ = facingDirection[2] / facingLength;
  const persistent: ScoredCityCandidate[] = [];
  const top: ScoredCityCandidate[] = [];

  for (const city of cities) {
    if (city.rank > maxRank) continue;
    const facing = city.direction[0] * directionX
      + city.direction[1] * directionY
      + city.direction[2] * directionZ;
    if (facing < facingThreshold) continue;
    const score = cityCandidateScore(city, facing, facingThreshold);
    const retained = persistentCities.size > 0 && persistentCities.has(city);
    // The heap contains only viewport-eligible cities. Once full its floor
    // can only rise, so skip the clip test for guaranteed losers. Persistent
    // cities have a separate reservation and always need the viewport test.
    if (!retained && top.length >= limit && !rawCityCandidateOutranks(city, facing, score, top[0])) continue;
    if (!isRenderable(city)) continue;
    if (retained) {
      persistent.push({ city, facing, score });
      continue;
    }
    // Do not allocate a candidate object for every eligible source city. The
    // all-tier regional window can contain ~15k cities on a single frame; only
    // materialize an object when the bounded heap actually retains it.
    retainTopCityCandidate(top, city, facing, score, limit);
  }

  // Explicitly reserve eligible labels that were already visible. This makes
  // tier expansion monotonic for the actual displayed set instead of hoping a
  // soft score bonus can beat dozens of newly eligible competitors.
  persistent.sort(compareCityCandidatePriority);
  if (persistent.length >= limit) {
    return persistent.slice(0, limit).map((candidate) => candidate.city);
  }
  top.sort(compareCityCandidatePriority);
  const result = persistent.map((candidate) => candidate.city);
  for (const candidate of top) {
    if (result.length >= limit) break;
    result.push(candidate.city);
  }
  return result;
}

const cityCache = new Map<string, Promise<{ cities: CityPoint[] }>>();

export function loadCityTiers(path = "/earth/cities.json"): Promise<{ cities: CityPoint[] }> {
  let request = cityCache.get(path);
  if (!request) {
    request = fetch(path, { cache: "force-cache" }).then(async (response) => {
      if (!response.ok) throw new Error("City label data is unavailable");
      const payload = await response.json();
      const rows = payload.cities;
      // The regional tier first arrives in the middle of a camera flight.
      // Bound the synchronous work and publish only the complete, ordered tier.
      const batch = 3072;
      if (!Array.isArray(rows) || rows.length <= batch) return { cities: parseCityList(payload) };
      const cities: CityPoint[] = [];
      for (let i = 0; i < rows.length; i += batch) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        cities.push(...parseCityList({ cities: rows.slice(i, i + batch) }));
      }
      return { cities };
    }).catch((error) => {
      cityCache.delete(path);
      throw error;
    });
    cityCache.set(path, request);
  }
  return request;
}

/** Keep already visible capitals eligible for the existing persistence bonus. */
export function retainLoadedCapitalCities(capitals: readonly CityPoint[], cities: readonly CityPoint[]) {
  const key = ({ name, localizedName, latitude, longitude, population, rank }: CityPoint) =>
    JSON.stringify([name, localizedName, latitude, longitude, population, rank]);
  const loaded = new Map(capitals.map((city) => [key(city), city]));
  return cities.map((city) => city.rank <= 1 ? loaded.get(key(city)) ?? city : city);
}
