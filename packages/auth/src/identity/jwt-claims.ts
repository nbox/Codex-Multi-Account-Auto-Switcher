import { Buffer } from "node:buffer";

const MAX_SEGMENT_LENGTH = 64 * 1024;

export type JsonRecord = Record<string, unknown>;

function decodeBase64Url(segment: string): string | null {
  if (
    segment.length === 0 ||
    segment.length > MAX_SEGMENT_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(segment)
  ) {
    return null;
  }
  try {
    const decoded = Buffer.from(segment, "base64url");
    return decoded.toString("base64url") === segment ? decoded.toString("utf8") : null;
  } catch {
    return null;
  }
}

function parseRecord(json: string): JsonRecord | null {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as JsonRecord)
      : null;
  } catch {
    return null;
  }
}

export function decodeJwtClaims(token: string | undefined): JsonRecord | null {
  if (token === undefined || token.length === 0 || token.length > MAX_SEGMENT_LENGTH * 3) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const payload = decodeBase64Url(parts[1] ?? "");
  return payload === null ? null : parseRecord(payload);
}
