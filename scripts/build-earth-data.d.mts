import type { Buffer } from "node:buffer";
import type { Plugin } from "vite";

export function buildEarthData(root: string): Promise<{
  assets: Map<string, { source: Buffer; gzip: Buffer }>;
  manifest: typeof import("virtual:earth-assets").default;
}>;

export function earthAssetsPlugin(options?: {
  publicRoot?: string;
  precompressed?: boolean;
}): Plugin;
