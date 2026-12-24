// SPDX-License-Identifier: MIT
// The files the TypeScript module claims and reads as context, stated
// without its analysis: whether a project has any is decided from this
// alone (registry.ts `discoverClaims`).
import type { LanguageClaims } from "../../registry.js";
import { COMPONENT_PATTERNS, CONTEXT_PATTERNS } from "./module-claims.js";

const claims = {
  id: "typescript",
  // `.d.ts`, `.d.mts` and `.d.cts` are covered by the `.ts`, `.mts` and `.cts` claims.
  extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
  contextFiles: CONTEXT_PATTERNS,
  mentionFiles: COMPONENT_PATTERNS,
} satisfies LanguageClaims;
export default claims;
