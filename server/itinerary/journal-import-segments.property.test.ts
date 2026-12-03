import fc from "fast-check";
import { expect, it } from "vitest";
import { segmentJournalLines } from "./journal-import-segments";

const line = fc.oneof(
  fc.constantFrom("", "  ", "## 2026-11-10 Kyoto", "11月11日", "到了京都。"),
  fc.string({ maxLength: 100 }).map((value) => value.replace(/[\r\n]/g, " ")),
  fc.integer({ min: 100, max: 2000 }).map((length) => "旅".repeat(length)),
);

it("partitions every source line exactly once in absolute order (PRs #770 #774 #783)", () => {
  fc.assert(fc.property(fc.array(line, { maxLength: 45 }), fc.integer({ min: 1, max: 1800 }),
    (lines, budget) => {
      let nextLine = 0;
      for (const { firstLine, lastLine } of segmentJournalLines(lines, budget)) {
        expect(firstLine).toBe(nextLine);
        expect(Number.isInteger(lastLine)).toBe(true);
        expect(lastLine).toBeGreaterThanOrEqual(firstLine);
        expect(lastLine).toBeLessThan(lines.length);
        nextLine = lastLine + 1;
      }
      expect(nextLine).toBe(lines.length);
    }), { seed: 783, numRuns: 100, examples: [[[], 1], [["", "", " "], 1], [["11月11日", "", "到了京都。"], 1]] });
});
