#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/** The CLI's entry. ESM loads a module's whole static import graph before
 * any of it runs, and the commands' graph (main-commands.ts) is large, so
 * it is loaded here only once what must start first has begun: Studio's
 * start-up design load (studio-startup.ts). */
// First: drop only the node:sqlite and glob ExperimentalWarnings (early Node 24/25).
import "./quiet-warnings.js";
import { markVersionInUse } from "./version-in-use.js";
import { cancel, listenForSignals } from "./signals.js";
import { beginStudioStartup } from "./studio-startup.js";
// Before anything else: the installer never prunes a version in use.
markVersionInUse();
listenForSignals();
// Studio's start, up to its load being told, first; the commands' modules
// then load while the load runs.
await beginStudioStartup(process.argv.slice(2), cancel.signal);
await import("./main-commands.js");
