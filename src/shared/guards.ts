// SPDX-License-Identifier: MIT
import type { Span } from "./identity.js";

export const object = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

export const isSpan = (v: unknown): v is Span =>
  object(v) &&
  typeof v.file === "string" &&
  Number.isSafeInteger(v.start) &&
  Number.isSafeInteger(v.end) &&
  Number(v.start) >= 0 &&
  Number(v.end) >= Number(v.start);
