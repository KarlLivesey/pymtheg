// SPDX-License-Identifier: MIT
// Paths, the sample project's facts and the environment the acceptance driver
// runs every command with.

import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";

export const [scenario, phase] = process.argv.slice(2);
export const ACC = "/acc";
export const OUT = join(ACC, "out");
export const RESULTS = join(OUT, "results.jsonl");
export const SHIM_LOG = join(OUT, "shim.log");
export const SPAWN_LOG = join(OUT, "spawn.log");
export const HOME = process.env.HOME ?? "/home/node";
export const PROJECT = join(HOME, "project");
export const DESIGN = join(PROJECT, "designs/order.pym");
export const BROKEN = join(PROJECT, "designs/broken.pym");
export const VIOLATION = join(PROJECT, "designs/overcharge.pym");
/** The complete expected diagnostic for the broken design: location, code, message and suggestion. */
export const BROKEN_CODE = "N002";
export const BROKEN_MESSAGE =
  "Unknown value or variant charge; did you mean charges?";
export const BROKEN_DIAGNOSTIC = `${BROKEN}:7:27 error ${BROKEN_CODE}: ${BROKEN_MESSAGE}`;
export const TGZ = join(
  ACC,
  "pkg",
  readdirSync(join(ACC, "pkg")).find((f) => f.endsWith(".tgz"))!,
);
export const GLOBAL_PREFIX = join(HOME, ".npm-global");
export const APP = join(HOME, "app");
export const GO_PROJECT = join(HOME, "goproject");
/** Every checkout a scenario indexes: no toolchain program may run in or from one untrusted. */
export const CHECKOUTS = [PROJECT, GO_PROJECT, APP];
export const GO_TOOLCHAIN_CACHE = join(
  HOME,
  ".cache",
  "pymtheg",
  "toolchain",
  createHash("sha256").update(GO_PROJECT).digest("hex").slice(0, 24),
);
/** The Go route builds its helper once per machine, here, for every checkout. */
export const TOOLCHAIN_TOOLS = join(
  HOME,
  ".cache",
  "pymtheg",
  "toolchain",
  "tools",
);
export const TRUST_FILE = join(HOME, ".config", "pymtheg", "trust.json");
export const NODE_VERSION = process.version;
/** Source files in the sample project: web 3 (TypeScript), service 4 (Go), engine 2 (Rust). */
export const SAMPLE_SOURCE_FILES = 9;

export const baseEnv = {
  ...process.env,
  PATH: `${ACC}/shims:${GLOBAL_PREFIX}/bin:${process.env.PATH}`,
  ACC_SHIM_LOG: SHIM_LOG,
  ACC_SPAWN_LOG: SPAWN_LOG,
  NODE_OPTIONS: `--require ${ACC}/spawn-trace.cjs`,
  npm_config_update_notifier: "false",
  npm_config_fund: "false",
  npm_config_audit: "false",
  npm_config_prefix: GLOBAL_PREFIX,
  NO_COLOR: "1",
};

/**
 * Public symbols of the sample with no requirement link once plan:R1 and
 * plan:R2 are linked (exact): Go's exported Cart API and TypeScript's
 * renderBasket. Linked ones (ComputeTotal, apply_discount, formatTotal,
 * roundCents) and private ones (taxFor, percent_of, main) must be absent.
 */
export const UNLINKED_PUBLIC = [
  "Add",
  "Cart",
  "First",
  "Items",
  "Load",
  "NewCart",
]
  .map((n) => `${n}@service/pricing/cart.go`)
  .concat(["renderBasket@web/src/main.ts"]);

// ---------------------------------------------------------------- scenarios

// `npx /abs/path.tgz` runs the path as a command (exit 126); `./name.tgz` and
// `file:/abs/path.tgz` are package specs. The install step uses the documented
// relative form from the tarball's folder; later steps use the same tarball.
export const npx = (args: string[]) => ["npx", "--yes", "file:" + TGZ, ...args];
