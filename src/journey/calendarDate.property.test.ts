import fc from "fast-check";
import { expect, it } from "vitest";
import { isPersistedCalendarDate } from "./calendarDate";

const dayMs = 86_400_000;
const firstDay = Date.parse("0001-01-01") / dayMs;
const lastDay = Date.parse("9999-12-31") / dayMs;

it("accepts UTC calendar days that round-trip at fixed width (PR #318)", () => {
  fc.assert(fc.property(fc.integer({ min: firstDay, max: lastDay }), (day) => {
    const timestamp = day * dayMs;
    const date = new Date(timestamp).toISOString().slice(0, 10);
    expect(isPersistedCalendarDate(date)).toBe(true);
    expect(Date.parse(date)).toBe(timestamp);
  }), { seed: 318, numRuns: 100, examples: [[firstDay], [lastDay]] });
});

it("rejects year zero even when JavaScript round-trips the month and day (PR #318)", () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 365 }), (day) => {
    const yearZero = new Date(Date.parse("0000-01-01") + day * dayMs).toISOString().slice(0, 10);
    expect(yearZero.startsWith("0000-")).toBe(true);
    expect(isPersistedCalendarDate(yearZero)).toBe(false);
  }), { seed: 319, numRuns: 70 });
});
