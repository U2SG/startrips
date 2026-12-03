import { serverConfig } from "../config";

export function sameOrigin(request: Request): boolean {
  return request.headers.get("origin") === serverConfig.appOrigin;
}

export function stringField(body: Record<string, unknown>, key: string): string | null {
  const value = body[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}
