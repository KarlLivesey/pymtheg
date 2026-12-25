// SPDX-License-Identifier: MIT
/**
 * Rust code that the first toolchain run does not hold: behind features that
 * are off, and in packages below the root that are not the root's. Whether
 * further runs may start by themselves, and what is said about them. They
 * are made by the process that watches the project
 * (mcp/rust-second-run.ts), never by a plain `graph index`.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";
import { storagePath } from "../storage/local.js";
import type {
  ToolchainModuleState,
  ToolchainState,
} from "./command-toolchain.js";
import type { SecondRunFacts } from "./languages/rust/toolchain-second-run.js";
import { enoughAfter, enoughNow } from "./languages/rust/toolchain-nested.js";
import * as graphStore from "./store.js";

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

/**
 * The same for packages below the root (toolchain-nested.ts). What one needs
 * is not known before it ran: the root's run stands for it, and the run ends
 * itself when memory runs low.
 */
export function nestedRunView(
  rust: ToolchainModuleState | undefined,
  input: SecondRunInput,
): SecondRunView | undefined {
  const nested = rust?.state === "used" ? rust.nested : undefined;
  if (!nested) return undefined;
  const { answered, waiting, failed, small } = nested;
  const count = answered + waiting.length + failed.length + small;
  const parts = [
    `${folders(count)} below the root ${count === 1 ? "has a package" : "have packages"} that the root's do not hold: ${answered} answered`,
  ];
  const free = input.usableBytes?.() ?? 0;
  // Where the fault lies outside, a few passes are enough to know it stays.
  const again =
    input.ended === undefined &&
    failed.some(
      ({ had }) => had !== undefined && (had === 0 || enoughNow(had, free)),
    );
  if (failed.length) {
    const { dir, reason, had } = failed[0]!;
    const enough = had && enoughAfter(had);
    const next =
      had === undefined
        ? ""
        : input.ended !== undefined
          ? `; ${input.ended}, and is not tried again until the Rust code or its tools change, or after \`graph index --full\``
          : enough
            ? `; it is tried again once ${gigabytes(enough)} are free`
            : had
              ? "; it needs more memory than this machine has free"
              : "; it is tried again";
    parts.push(`${failed.length} gave no answer (${dir}: ${reason}${next})`);
  }
  if (small) parts.push(`${small} too small for a run`);
  if (!waiting.length && again && input.setting !== false)
    return { ready: true, short: false, note: `${parts.join(", ")}.` };
  if (!waiting.length)
    return {
      ready: false,
      // Memory is looked at now and then.
      short:
        input.ended === undefined &&
        failed.some(({ had }) => had !== undefined && !!enoughAfter(had)),
      note: `${parts.join(", ")}.`,
    };
  const links = waiting.reduce((sum, each) => sum + each.links, 0);
  parts.push(`${waiting.length} not looked at yet, with ${links} links`);
  const off = input.setting === false;
  const held = off
    ? { why: '"rustAllFeatures" is false, which turns such runs off' }
    : whyHeld(
        { ...rust!.secondRun, refused: undefined },
        input,
        "A run for them",
        "",
      );
  return {
    ready: held === undefined,
    short: !!held && "short" in held,
    note: `${parts.join(", ")}. ${
      input.running
        ? "Runs of their own are looking at them now"
        : (held?.why ??
          `Runs of their own look at them, ${waiting[0]!.dir} first, once an agent's MCP server or Studio is open and nothing was edited for ten minutes`)
    }.`,
  };
}
const folders = (count: number) =>
  `${count} ${count === 1 ? "folder" : "folders"}`;

const NOT_AGAIN =
  "It is not tried again until the Rust code or its tools change";
const ANYWAY =
  '"rustAllFeatures": true under graph has the next index make it anyway';
/** Why it does not start by itself, if it does not. */
function whyHeld(
  {
    peakBytes,
    refused,
  }: { [name in keyof SecondRunFacts]: SecondRunFacts[name] | undefined },
  { ended, usableBytes, leftFree }: SecondRunInput,
  /** What it is called, and how to have it made in any case. */
  run = "The second run for them",
  anyway = `; ${ANYWAY}`,
): { why: string; short?: true } | undefined {
  if (refused !== undefined)
    return {
      why: `${run} does not start, as Cargo cannot turn every feature on here (${refused})`,
    };
  if (ended !== undefined)
    return {
      why: `${run} ended without an answer: ${ended}. ${NOT_AGAIN}${anyway}`,
    };
  if (peakBytes === undefined)
    return {
      why: `${run} does not start by itself, as how much memory it needs is not measured yet${anyway}`,
    };
  const needs = secondRunBytes(peakBytes);
  const free = usableBytes();
  return free < needs || free - growth * peakBytes < leftFree
    ? {
        why: `${run} needs about ${gigabytes(needs)} of memory and is to leave ${gigabytes(leftFree)} free; ${gigabytes(free)} are free. It starts once there is enough${anyway}`,
        short: true,
      }
    : undefined;
}

/** The Rust route as the last complete index left it; nothing where none is
 * stored, also while one writes or after one was killed at that. */
export function publishedRust(root: string): ToolchainModuleState | undefined {
  try {
    const store = graphStore.openSqliteGraphStore(
      storagePath(root, "graph"),
      undefined,
      { readOnly: true },
    );
    try {
      return (graphStore.publishedToolchain(store) as ToolchainState | null)
        ?.rust;
    } finally {
      graphStore.close(store);
    }
  } catch {
    return undefined;
  }
}

/** What is known of the runs made by themselves for some inputs. It is here
 * only, beside the graph, for every server and after a restart; written by
 * who has the turn of passes, and other inputs begin anew. */
export interface SecondRunTries {
  /** The first run's key. */
  key: string;
  /** Runs begun and not finished. One that an edit ends is taken back. */
  begun: number;
  /** Why one ended without an answer. */
  reason?: string;
}
const TRIES = {
  features: 2,
  // Each folder has two of its own; the third pass makes the others whole.
  nested: 3,
};

/** The run with every feature on, and those of the packages below the root. */
export type FurtherRun = "features" | "nested";
type AllTries = { [run in FurtherRun]?: SecondRunTries };
function allTries(root: string): AllTries {
  try {
    const kept = JSON.parse(
      readFileSync(storagePath(root, "rustSecondRun"), "utf8"),
    ) as AllTries | SecondRunTries;
    // 0.9.14 kept the one run it knew.
    return "key" in kept ? { features: kept } : kept;
  } catch {
    return {};
  }
}
export const secondRunTries = (root: string, run: FurtherRun) =>
  allTries(root)[run];

/** Keeps this record, or none. */
export function keepSecondRunTries(
  root: string,
  run: FurtherRun,
  tries: SecondRunTries | undefined,
): void {
  const path = storagePath(root, "rustSecondRun", true);
  const all = { ...allTries(root), [run]: tries };
  if (all.features ?? all.nested)
    writeFileSync(path, JSON.stringify(all), { mode: 0o600 });
  else rmSync(path, { force: true });
}

/** Before a run starts. The function returned takes that back. */
export function beginSecondRun(
  root: string,
  run: FurtherRun,
  key: string,
): () => void {
  const last = secondRunTries(root, run);
  const before = last?.key === key ? last : undefined;
  keepSecondRunTries(root, run, { key, begun: (before?.begun ?? 0) + 1 });
  return () => keepSecondRunTries(root, run, before);
}

/** Why none is made any more for these inputs. */
export function secondRunEnded(
  root: string,
  run: FurtherRun,
  key: string | undefined,
): string | undefined {
  const tries = secondRunTries(root, run);
  if (key === undefined || tries?.key !== key) return undefined;
  return (
    tries.reason ??
    (tries.begun >= TRIES[run]
      ? run === "nested"
        ? "it was tried three times"
        : "it was broken off twice"
      : undefined)
  );
}
