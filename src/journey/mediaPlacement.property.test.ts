import fc from "fast-check";
import { expect, it } from "vitest";
import { parseJpegExifPlacementSignal } from "./mediaPlacement";

const bytes = fc.uint8Array({ maxLength: 256 });
const exifBytes = fc.record({
  payload: bytes,
  littleEndian: fc.boolean(),
  segmentLengthDelta: fc.integer({ min: -20, max: 30 }),
  entryCount: fc.integer({ min: 0, max: 25 }),
  tag: fc.constantFrom(0x8825, 0x8769),
  offset: fc.oneof(fc.integer({ min: 0, max: 200 }), fc.constant(0xffffffff)),
  temMarker: fc.boolean(),
}).map(({ payload, littleEndian, segmentLengthDelta, entryCount, tag, offset, temMarker }) => {
  const tiff = new Uint8Array(26 + payload.length);
  const view = new DataView(tiff.buffer);
  view.setUint16(0, littleEndian ? 0x4949 : 0x4d4d);
  view.setUint16(2, 42, littleEndian);
  view.setUint32(4, 8, littleEndian);
  view.setUint16(8, entryCount, littleEndian);
  view.setUint16(10, tag, littleEndian);
  view.setUint16(12, 4, littleEndian); // LONG entry, one offset into this TIFF.
  view.setUint32(14, 1, littleEndian);
  view.setUint32(18, offset, littleEndian);
  tiff.set(payload, 26);
  const length = 8 + tiff.length + segmentLengthDelta;
  return Uint8Array.of(
    0xff, 0xd8, ...(temMarker ? [0xff, 0x01] : []),
    0xff, 0xe1, length >>> 8, length & 0xff,
    0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff, 0xff, 0xd9,
  );
});

it("returns null or a placement signal for arbitrary bytes and malformed APP1/TIFF payloads (PRs #121 #125 #303 #589)", () => {
  fc.assert(fc.property(bytes, exifBytes, (arbitrary, structured) => {
    for (const input of [arbitrary, structured]) {
      const result = parseJpegExifPlacementSignal(Uint8Array.from(input).buffer);
      if (result !== null) {
        expect(result).toEqual(expect.objectContaining({
          spatialSource: expect.any(String),
          captureTimeSource: expect.any(String),
          timezoneState: expect.any(String),
        }));
      }
    }
  }), { seed: 589, numRuns: 160 });
});
