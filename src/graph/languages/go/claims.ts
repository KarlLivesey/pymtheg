// SPDX-License-Identifier: MIT
// The files the Go module claims and reads as context, stated without its
// analysis: whether a project has any is decided from this alone
// (registry.ts `discoverClaims`).
import type { LanguageClaims } from "../../registry.js";

const claims = {
  id: "go",
  extensions: [".go"],
  contextFiles: ["go.mod", "go.work", "go.sum", "**/vendor/modules.txt"],
} satisfies LanguageClaims;
export default claims;
