#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/** The CLI's entry. ESM loads a module's whole static import graph before
 * any of it runs, and the commands' graph (main-commands.ts) is large, so
 * it is loaded here only once what must start first has started: Studio's
 * start-up design load (studio-startup.ts). */
// First: drop only the node:sqlite and glob ExperimentalWarnings (early Node 24/25).
import "./quiet-warnings.js";
import "./studio-startup.js";
await import("./main-commands.js");
