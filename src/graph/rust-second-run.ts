// SPDX-License-Identifier: MIT
/**
 * Rust code behind features that are off: whether a second toolchain run,
 * with every feature on, may start by itself, and what is said about it.
 * The run is made by the process that watches the project
 * (mcp/rust-second-run.ts), never by a plain `graph index`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";
import { storagePath } from "../storage/local.js";
import type { ToolchainModuleState } from "./command-toolchain.js";
import type { SecondRunFacts } from "./languages/rust/toolchain-second-run.js";

/** Fewer links than this do not make a second run worth its cost. */
const WORTH_A_RUN = 200;

/**
 * The memory a second run needs, from what rust-analyzer took in the first.
 * Measured on five projects of 1.5 to 15 GB: its own peak was 1.01 to 1.14
 * times the first one's, and twice on one whose features bring in many
 * packages. All its processes together took 0.7 to 0.8 GB more than the
 * first peak, and 2.7 GB more there.
 */
const growth = 1.2;
const secondRunBytes = (peakBytes: number) => growth * peakBytes + 3e9;

/** The memory a run by itself leaves free: a tenth of the machine's (or of
 * the limit this process has), and 2 GB at least. */
export function memoryLeftFree(
  machine = totalmem(),
  limit = process.constrainedMemory(),
): number {
  const total = limit > 0 ? Math.min(machine, limit) : machine;
  return Math.max(total / 10, 2e9);
}

const gigabytes = (bytes: number) =>
  `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`;

interface SecondRunInput {
  setting: boolean | undefined;
  /** Why one ended without an answer, for these same inputs. */
  ended: string | undefined;
  /** One is running now. */
  running: boolean;
  usableBytes: () => number;
  leftFree: number;
}
export interface SecondRunView {
  /** It may start by itself now. */
  ready: boolean;
  /** Only memory keeps it from starting: worth another look later. */
  short: boolean;
  /** For a person. */
  note: string;
}

/** Nothing where too few links wait, or the settings say `false`, which is
 * an answer already. */
export function secondRunView(
  rust: ToolchainModuleState | undefined,
  input: SecondRunInput,
): SecondRunView | undefined {
  if (rust?.state !== "used" || input.setting === false) return undefined;
  const { allFeatures, featureGated: gated } = rust;
  if (allFeatures && !["used", "pending"].includes(allFeatures.state))
    return {
      ready: false,
      short: false,
      note: `The second run, for code behind features that are off, gave no answer: ${allFeatures.reason ?? allFeatures.state}. ${input.setting ? "The next index tries again" : `${NOT_AGAIN}; ${ANYWAY}`}.`,
    };
  if (!gated) return undefined;
  if (gated.links < WORTH_A_RUN) return undefined;
  const waiting = `${gated.links} links are in code behind features that are off.`;
  const held = whyHeld(rust.secondRun ?? {}, input);
  return {
    ready: held === undefined,
    short: !!held?.short,
    note: input.running
      ? `The other answers are complete. ${waiting} A second run is looking at them now.`
      : held !== undefined
        ? `${waiting} ${held.why}.`
        : `${waiting} A second run looks at them, in about ${gigabytes(secondRunBytes(rust.secondRun!.peakBytes!))} of memory, once an agent's MCP server or Studio is open and nothing was edited for ten minutes; "rustAllFeatures" under graph is true for the next index, false for never.`,
  };
}

const NOT_AGAIN =
  "It is not tried again until the Rust code or its tools change";
const ANYWAY =
  '"rustAllFeatures": true under graph has the next index make it anyway';
/** Why it does not start by itself, if it does not. */
function whyHeld(
  { peakBytes, refused }: SecondRunFacts,
  { ended, usableBytes, leftFree }: SecondRunInput,
): { why: string; short?: true } | undefined {
  if (refused !== undefined)
    return {
      why: `The second run for them does not start, as Cargo cannot turn every feature on here (${refused})`,
    };
  if (ended !== undefined)
    return {
      why: `The second run for them ended without an answer: ${ended}. ${NOT_AGAIN}; ${ANYWAY}`,
    };
  if (peakBytes === undefined)
    return {
      why: `The second run for them does not start by itself, as how much memory it needs is not measured yet; ${ANYWAY}`,
    };
  const needs = secondRunBytes(peakBytes);
  const free = usableBytes();
  return free < needs || free - growth * peakBytes < leftFree
    ? {
        why: `The second run for them needs about ${gigabytes(needs)} of memory and is to leave ${gigabytes(leftFree)} free; ${gigabytes(free)} are free. It starts once there is enough; ${ANYWAY}`,
        short: true,
      }
    : undefined;
}

const place = (root: string, create = false) =>
  storagePath(root, "rustSecondRun", create);

/** Notes that the run for these inputs ended without an answer, and why. */
export function noteSecondRunEnded(root: string, key: string, reason: string) {
  writeFileSync(place(root, true), JSON.stringify({ key, reason }), {
    mode: 0o600,
  });
}

/** Why the last one ended without an answer, if its inputs were these. */
export function secondRunEnded(
  root: string,
  key: string | undefined,
): string | undefined {
  try {
    const last = JSON.parse(readFileSync(place(root), "utf8")) as {
      key?: unknown;
      reason?: unknown;
    };
    return key !== undefined && last.key === key
      ? String(last.reason)
      : undefined;
  } catch {
    return undefined;
  }
}
