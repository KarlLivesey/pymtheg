// SPDX-License-Identifier: MIT
// The TypeScript compiler for code outside the analysis that needs it only
// for some inputs (a config's `extends`, a manifest's version range): loaded
// the first time it is asked for, so a project without them never loads it.
import { createRequire } from "node:module";
import type ts from "typescript";

let loaded: typeof ts | undefined;
export const compiler = () =>
  (loaded ??= createRequire(import.meta.url)("typescript") as typeof ts);
