import fc from "fast-check";
import { expect, it } from "vitest";
import { nextMediaSwipeVelocity, shouldCommitMediaSwipe } from "./mediaSwipeDecision";

it("rejects accumulated back-and-forth travel below the minimum press displacement (PRs #77 #594 #710)", () => {
  fc.assert(fc.property(fc.integer({ min: 8, max: 35 }), fc.integer({ min: 4, max: 20 }),
    (excursion, moves) => {
      let previous = 0;
      let velocity = 0;
      for (let index = 0; index < moves; index += 1) {
        const displacement = index % 2 ? excursion : -excursion;
        velocity = nextMediaSwipeVelocity(velocity, displacement - previous, 4);
        expect(shouldCommitMediaSwipe(displacement, velocity, true)).toBe(false);
        previous = displacement;
      }
    }), { seed: 77, numRuns: 80 });
});

it("requires a neighbor and uses signed release displacement for distance or flick intent (PRs #77 #710)", () => {
  fc.assert(fc.property(
    fc.integer({ min: 0, max: 64 }), fc.constantFrom(-1, 1), fc.constantFrom(-1, 0, 1), fc.boolean(),
    (distance, direction, velocitySign, hasNeighbor) => {
      const expected = hasNeighbor && (distance >= 48 || (distance >= 36 && velocitySign === direction));
      expect(shouldCommitMediaSwipe(distance * direction, velocitySign, hasNeighbor)).toBe(expected);
    },
  ), { seed: 710, numRuns: 90, examples: [[48, -1, 0, true], [36, 1, 1, true], [36, 1, -1, true]] });
});
