// SPDX-License-Identifier: MIT
// The files the Rust module claims and reads as context, stated without its
// analysis: whether a project has any is decided from this alone
// (registry.ts `discoverClaims`).
import type { LanguageClaims } from "../../registry.js";

const claims = {
  id: "rust",
  extensions: [".rs"],
  contextFiles: [
    "Cargo.toml",
    "Cargo.lock",
    "**/.cargo/config.toml",
    "**/.cargo/config",
  ],
} satisfies LanguageClaims;
export default claims;
