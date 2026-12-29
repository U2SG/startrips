import { Matrix4, PerspectiveCamera } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindEarthGrains, projectEarthGrains, sampleEarthGrains } from "./earthGrains";
import { GEOGRAPHIC_SURFACE_RADIUS as radius } from "./geo";
import { createGeoProjectionFrame, updateGeoProjectionFrame } from "./projection";

function view() {
  const camera = new PerspectiveCamera(90, 1, 0.1, 100);
  camera.position.z = 4;
  camera.updateMatrixWorld();
  return updateGeoProjectionFrame(createGeoProjectionFrame(), camera, new Matrix4(), 200, 200);
}

describe("earth grains", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("clips hidden and off-screen land before applying the sample limit", () => {
    const z = Math.sqrt(radius ** 2 - 1.2 ** 2);
    const positions = new Float32Array([
      0, 0, -radius,
      -1.2, 0, z,
      1.2, 0, z,
      0, 0, radius,
      0, 1.2, z,
    ]);
    const canvas = { left: -80, top: 12, width: 200, height: 100 };
    const frame = view();
    const read = (count: number) => projectEarthGrains(count, positions, frame, canvas, 50, 200);
    expect(read(1)).toEqual(new Float32Array([20, 62]));
    expect(read(10)).toHaveLength(4);
    expect(read(10)).toEqual(read(10));
    expect(projectEarthGrains(1, positions.subarray(0, 9), frame, canvas, 50, 200)).toBeUndefined();
  });

  it("morphs the land in globe space before perspective projection", () => {
    const canvas = { left: 0, top: 0, width: 200, height: 200 };
    const grains = projectEarthGrains(1, [0, 0, 1], view(), canvas, 200, 200, [0.8, -0.4, 2], 0.5);
    // The midpoint is 2.5 units from the camera. Blending screen positions
    // instead would land at (120, 110).
    expect(grains).toEqual(new Float32Array([116, 108]));
  });

  it("never samples an inactive or disposed scene, even across a host remount", () => {
    const host = {} as HTMLElement;
    const doc = { hidden: false, querySelector: () => host };
    vi.stubGlobal("document", doc);
    expect(sampleEarthGrains(1)).toBeUndefined();
    const unbindOld = bindEarthGrains(host, () => new Float32Array([1, 2]));
    const current = vi.fn(() => new Float32Array([3, 4]));
    const unbind = bindEarthGrains(host, current);
    unbindOld();
    doc.hidden = true;
    expect(sampleEarthGrains(1)).toBeUndefined();
    expect(current).not.toHaveBeenCalled();
    doc.hidden = false;
    expect(sampleEarthGrains(1)).toEqual(new Float32Array([3, 4]));
    unbind();
    expect(sampleEarthGrains(1)).toBeUndefined();
  });
});
