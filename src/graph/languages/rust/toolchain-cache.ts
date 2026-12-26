// SPDX-License-Identifier: MIT
/**
 * C-43: the rebuildable folder's cached indexes. Metadata is accepted only
 * together with the exact SCIP bytes it describes, read with bounded memory.
 */
import type { Json } from "../../types.js";
import type { RunWatch } from "./toolchain-memory.js";
import type { RunLock } from "../../../storage/process-lock.js";
import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { open, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hashParts } from "../../../shared/identity.js";
import type { ProcessClock } from "../../../backends/process.js";
import type { CargoFacts } from "./toolchain-cargo.js";
import { folderListing } from "./toolchain-outside.js";
import type { Expansions } from "./toolchain-expansions.js";
import type { InactiveRanges } from "./toolchain-inactive.js";
import type { CountedFiles, KeptList } from "./toolchain-counted-files.js";
import type { Counted } from "./toolchain-list.js";
import type { PackageBuilds } from "./toolchain-project-file.js";
import type { ScriptGap } from "./toolchain-script-gaps.js";
import type { SecondRunFacts } from "./toolchain-second-run.js";
import {
  variablesNow,
  type Environment,
  type ScriptVariables,
} from "./toolchain-script-variables.js";

/** The SCIP index is read whole; a larger one is reported. */
export const SCIP_LIMIT = 1024 * 1024 * 1024;
/** Cached indexes kept in the rebuildable folder. */
const KEEP = 2;

/**
 * A package or workspace in a folder of the checkout that the root's own does
 * not count as its. It can name what lies beside it (`path = ".."`), so its
 * run has what it is built from, in its place, in its copy.
 */
export interface NestedFolder {
  /** The checkout, where its runs are, and the folder in it. */
  checkout: string;
  runs: string;
  dir: string;
  /** The checkout's captured sources and Cargo files. */
  files: readonly { path: string; text: string }[];
  /** What its run has of the checkout (toolchain-nested-key.ts). */
  counted: (
    dir: string,
    list: KeptList,
    signal?: AbortSignal,
  ) => Promise<Counted>;
  /**
   * The copy that the runs of one pass share, and the lock on the folder it
   * is in, held to the pass's end. A run that changed something in the copy
   * leaves it unfit for the next, which makes it anew: its files are newer
   * then, so Cargo runs build scripts again too.
   */
  copy: { lock?: RunLock; path?: string; fit?: CountedFiles | undefined };
  /** How long one of its processes may take: a hang backstop. */
  limitMs: number;
}

/** Test hooks: a controlled clock and run limit (the timeout path). */
export interface RunControls {
  clock?: ProcessClock;
  limitMs?: number;
  /** The output limit (tests: the over-limit path without 256 MiB). */
  outputLimit?: number;
  /** Test handshake after each bounded SCIP cache read. */
  cacheRead?: (bytesRead: number) => void | Promise<void>;
  /**
   * Tests only (design B's oracle): run without the default features, so a
   * test can compare the answers of two configurations. Never set by the
   * product, which always runs one recorded configuration.
   */
  noDefaultFeatures?: boolean;
  /**
   * The route's second pass: every feature on, for the files the default
   * configuration does not compile (toolchain-route).
   */
  allFeatures?: boolean;
  /**
   * Set for the default pass when the second one is to be joined to it. That
   * needs more of how Cargo builds each package than records before 0.9.9
   * have; without it such a record is as good as a new one.
   */
  joined?: boolean;
  /** Set for a package below the checkout's root (toolchain-nested.ts). */
  nested?: NestedFolder;
  /** See `ToolchainRequest`. */
  scriptsSince?: number;
  inBackground?: boolean;
  /** A run whose build scripts read files that it has not says which, before
   * rust-analyzer starts; else it goes on without them. */
  completing?: boolean;
  /** Only for the build scripts, of which fewer have to fail than these: else
   * it ends before rust-analyzer starts. */
  fewerScripts?: number;
  automatic?: boolean;
  /** Follows the machine's memory while the run is made. */
  watch?: RunWatch;
}

/**
 * What a run resolved outside the checkout and the crate cache (Sol review
 * of 3d7fe37e, item 3): every package folder `cargo metadata` reports
 * after overrides (a `[patch]`, a `paths` override, a vendor directory, a
 * path dependency), and every file or folder a build script declared with
 * `rerun-if-changed`. Recorded with the cached index; the key it is
 * reported under follows their content now.
 */
export interface ResolvedInputs {
  folders: string[];
  files: string[];
  /**
   * Without a Cargo.lock: the registry packages cargo resolved from the
   * crate cache (`name version`) and that cache. Cargo resolves offline to
   * the newest cached version that fits, so these packages' archives and
   * the other cached versions of their crates are an input; the rest of the
   * cache is not.
   */
  registry?: { cargoHome: string; packages: string[] };
  /** The environment variables the build scripts named. */
  variables?: ScriptVariables;
}

/**
 * Each resolved package's archive and the cached versions of its crate, as
 * the crate cache holds them now.
 */
export function registryState(registry: {
  cargoHome: string;
  packages: string[];
}): string {
  const archives: string[] = [];
  const cache = join(registry.cargoHome, "registry", "cache");
  for (const dir of readdirSafe(cache))
    archives.push(...readdirSafe(join(cache, dir)));
  const names = new Set(registry.packages.map((p) => p.split(" ")[0]!));
  const versions = new Map<string, string[]>();
  for (const archive of archives) {
    if (!archive.endsWith(".crate")) continue;
    for (const name of names)
      if (
        archive.startsWith(`${name}-`) &&
        /^\d/.test(archive.slice(name.length + 1))
      )
        versions.set(name, [
          ...(versions.get(name) ?? []),
          archive.slice(name.length + 1, -".crate".length),
        ]);
  }
  return [...names]
    .sort()
    .map(
      (name) =>
        `${name} ${[...new Set(versions.get(name) ?? [])].sort().join(",")}`,
    )
    .join("\n");
}

const readdirSafe = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** The fingerprint of resolved inputs as they are now. */
export function inputsFingerprint(
  inputs: ResolvedInputs,
  /** Where this process was started; empty: as the run was. */
  user: Environment,
): string {
  const fileListing = (path: string): string => {
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info) return "absent";
    if (info.isDirectory()) return `folder ${folderListing(path)}`;
    let content: string;
    try {
      content = createHash("sha256").update(readFileSync(path)).digest("hex");
    } catch {
      content = "unreadable";
    }
    return `${info.size}\u0000${info.mtimeMs}\u0000${content}`;
  };
  return hashParts(
    ...[...inputs.folders]
      .sort()
      .map((dir) =>
        existsSync(dir)
          ? `${dir}\u0000${folderListing(dir)}`
          : `${dir}\u0000absent`,
      ),
    ...[...inputs.files]
      .sort()
      .map((file) => `${file}\u0000${fileListing(file)}`),
    ...(inputs.registry ? ["registry", registryState(inputs.registry)] : []),
    ...(inputs.variables
      ? ["variables", variablesNow(inputs.variables, user)]
      : []),
  );
}

/**
 * What a run after the first one read, as it was then. The reported key is the
 * first one's; one for code behind features or a package below the root can
 * read other files and variables, and use another toolchain.
 */
export interface FurtherInputs {
  root: string;
  inputs: ResolvedInputs;
  fingerprint: string;
  /** Of a package below the root, whose folder can choose another. */
  probe?: Json;
}

/** Metadata is accepted only together with the exact bytes it describes. */
interface CacheRecord {
  partial: string[];
  facts: CargoFacts;
  withheld?: Record<string, string>;
  /** Packages whose build script did not finish (toolchain-script-gaps). */
  scriptGaps?: ScriptGap[];
  inactive?: InactiveRanges;
  expansions?: Expansions;
  builds?: PackageBuilds[];
  secondRun?: SecondRunFacts;
  /** How long rust-analyzer took: what a limit for others rests on. */
  analyzerMs?: number;
  target: string;
  cfgFlags?: string[];
  inputs?: ResolvedInputs;
  inputsFingerprint?: string;
  scipHash: string;
}

/**
 * A single captured pair, shared by indexing and report freshness checks.
 * Renames may interleave or a writer may die between them. A mismatched pair
 * (including legacy records without a digest) is a miss, never an answer.
 * Readers do not unlink misses: another writer may already have replaced them.
 */
export async function readCacheFile(
  path: string,
  limit: number | undefined,
  retain: boolean,
  signal?: AbortSignal,
  onChunk?: (bytesRead: number) => void | Promise<void>,
): Promise<{ bytes: Buffer | undefined; hash: string }> {
  signal?.throwIfAborted();
  // Nonblocking open lets fstat reject non-files without waiting on a FIFO.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    signal?.throwIfAborted();
    const info = await file.stat();
    signal?.throwIfAborted();
    if (!info.isFile() || (limit !== undefined && info.size > limit))
      throw Error("invalid cache size");
    const bytes = retain ? Buffer.allocUnsafe(info.size) : undefined;
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const hash = createHash("sha256");
    let total = 0;
    for (;;) {
      signal?.throwIfAborted();
      // Read at most one byte beyond the opened file's recorded size, to
      // detect growth without allocating or hashing an unbounded stream.
      const { bytesRead } = await file.read(
        chunk,
        0,
        Math.min(chunk.length, info.size - total + 1),
        total,
      );
      signal?.throwIfAborted();
      if (!bytesRead) break;
      total += bytesRead;
      if ((limit !== undefined && total > limit) || total > info.size)
        throw Error("cache grew during read");
      const part = chunk.subarray(0, bytesRead);
      hash.update(part);
      bytes?.set(part, total - bytesRead);
      await onChunk?.(total);
      signal?.throwIfAborted();
    }
    const after = await file.stat();
    signal?.throwIfAborted();
    if (total !== info.size || after.size !== info.size)
      throw Error("cache size changed during read");
    return { bytes, hash: hash.digest("hex") };
  } finally {
    await file.close();
  }
}

export async function readAnalyzerCache(
  stem: string,
  retain: boolean,
  signal?: AbortSignal,
  controls: RunControls = {},
): Promise<
  | { record: CacheRecord; scip: Buffer | undefined; identity: string }
  | undefined
> {
  try {
    // Preserve all metadata sizes the writer supports. The opened size still
    // bounds this read, and cancellation is checked between chunks.
    const metadata = await readCacheFile(
      `${stem}.json`,
      undefined,
      true,
      signal,
    );
    signal?.throwIfAborted();
    const record = JSON.parse(metadata.bytes!.toString("utf8")) as CacheRecord;
    if (!record.target || typeof record.scipHash !== "string") return undefined;
    const scip = await readCacheFile(
      `${stem}.scip`,
      SCIP_LIMIT,
      retain,
      signal,
      controls.cacheRead,
    );
    signal?.throwIfAborted();
    if (scip.hash !== record.scipHash) return undefined;
    return {
      record,
      scip: scip.bytes,
      identity: hashParts(metadata.hash, scip.hash),
    };
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

/**
 * The key a snapshot's index is reported under. Report queries verify the
 * exact bytes with bounded streaming memory; indexing retains its one read.
 */
export async function resolvedKey(
  root: string,
  workDir: string,
  key: string,
  controls: RunControls,
  signal: AbortSignal | undefined,
  expectedCacheIdentity: string | undefined,
  user: Environment,
): Promise<string | null> {
  try {
    const entry = await readAnalyzerCache(
      join(
        workDir,
        `scip-${key.slice(0, 32)}${controls.noDefaultFeatures ? "-nodefault" : ""}`,
      ),
      false,
      signal,
      controls,
    );
    if (
      expectedCacheIdentity !== undefined &&
      entry?.identity !== expectedCacheIdentity
    )
      return null;
    if (!entry) return key;
    return entry.record.inputs
      ? hashParts(key, inputsFingerprint(entry.record.inputs, user))
      : key;
  } catch {
    signal?.throwIfAborted();
    return expectedCacheIdentity === undefined ? key : null;
  }
}

/** Ends the names of the second pass's records; `2` since 0.9.9. */
export const ALL_FEATURES = "-allfeatures2";
/** Whether a second pass is kept for these inputs; reading it says if it is good. */
export const hasSecondRun = (workDir: string, key: string): boolean =>
  existsSync(join(workDir, `scip-${key.slice(0, 32)}${ALL_FEATURES}.json`));

/**
 * Keeps the newest KEEP cached indexes. Records written in the same clock
 * tick (likelier on a fast machine) are ordered by name, so which index is
 * kept never depends on how the tie fell.
 */
async function prune(workDir: string, keep: string): Promise<void> {
  // Each pass (default features, all features) keeps its own newest.
  const suffix = keep.endsWith(ALL_FEATURES) ? "-allfeatures\\d*" : "";
  const kind = new RegExp(`^scip-[0-9a-f]{32}${suffix}\\.json$`);
  const entries: { stem: string; time: bigint }[] = [];
  for (const name of await readdir(workDir)) {
    if (!kind.test(name)) continue;
    const stem = join(workDir, name.slice(0, -5));
    try {
      const { mtimeNs } = await stat(join(workDir, name), { bigint: true });
      entries.push({ stem, time: mtimeNs });
    } catch {
      /* gone */
    }
  }
  entries.sort((a, b) =>
    a.time === b.time
      ? a.stem < b.stem
        ? -1
        : a.stem > b.stem
          ? 1
          : 0
      : a.time > b.time
        ? -1
        : 1,
  );
  for (const entry of entries.slice(KEEP)) {
    if (entry.stem === keep) continue;
    await rm(`${entry.stem}.json`, { force: true });
    await rm(`${entry.stem}.scip`, { force: true });
  }
}

/**
 * Keeps a complete index: the SCIP bytes, then the record naming their
 * hash, each renamed into place; returns the pair's cache identity.
 */
export async function writeAnalyzerCache(
  workDir: string,
  stem: string,
  record: CacheRecord,
  scip: Uint8Array,
): Promise<string> {
  const tmp = randomUUID();
  const metadata = JSON.stringify(record);
  // For the user alone: what build scripts print to Cargo is in the record.
  const mode = 0o600;
  await writeFile(`${stem}.${tmp}.partial`, scip, { mode });
  await rename(`${stem}.${tmp}.partial`, `${stem}.scip`);
  await writeFile(`${stem}.json.${tmp}.partial`, metadata, { mode });
  await rename(`${stem}.json.${tmp}.partial`, `${stem}.json`);
  const metadataHash = createHash("sha256").update(metadata).digest("hex");
  const cacheIdentity = hashParts(metadataHash, record.scipHash);
  await prune(workDir, stem);
  return cacheIdentity;
}
