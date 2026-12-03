import { createHash, randomBytes } from "node:crypto";

export function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

export function secretHash(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}
