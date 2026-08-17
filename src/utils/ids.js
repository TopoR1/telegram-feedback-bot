import { randomBytes, randomUUID } from "node:crypto";

export function createDraftToken() {
  return randomBytes(12).toString("base64url");
}

export function createRequestKey() {
  return randomUUID();
}
