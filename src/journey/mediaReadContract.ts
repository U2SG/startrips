import type { PrivateMediaRead } from "./types";

export const MAX_PRIVATE_MEDIA_READ_BATCH = 32;

export type PrivateMediaReadBatch = {
  reads: Record<string, PrivateMediaRead>;
};
