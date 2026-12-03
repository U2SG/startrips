import type { Plugin } from "vite";

export function earthAssetsPlugin(options?: {
  publicRoot?: string;
  precompressed?: boolean;
}): Plugin;
