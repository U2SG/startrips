declare module "virtual:earth-assets" {
  const manifest: {
    particles: Record<"low" | "high", string>;
    coastline: Record<"far" | "mid" | "near" | "detailedMid", string>;
    coastlineRings: string;
    refinementMask: string;
    cityCapitals: string;
  };
  export default manifest;
}
