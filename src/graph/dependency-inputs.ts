// SPDX-License-Identifier: MIT
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { contentHash } from "./identity.js";
import type { ContextFile } from "./types.js";
import { count } from "./work.js";

export interface DependencyStamp {
  module: string;
  stamp: string;
}

// Module resolution probes these on every lookup: no split per call.
/** A path with a `node_modules` component. */
const installed = (path: string) => /(?:^|\/)node_modules(?:\/|$)/.test(path);
/** A non-empty relative path with no empty, `.` or `..` component and no `\` or NUL. */
const safe = (path: string) =>
  !!path && !/[\\\0]/.test(path) && !/(?:^|\/)\.{0,2}(?:\/|$)/.test(path);
const stamp = (path: string, stat: BigIntStats) =>
  [
    path,
    stat.dev,
    stat.ino,
    stat.mode,
    stat.size,
    stat.mtimeNs,
    stat.ctimeNs,
  ].join("\0");
/**
 * Whether two stamps of an entry only probed (no bytes read) differ only in
 * device, inode and ctime: a copy or restore of the tree, or a hard link
 * another install added. What a probe observes is the same: the location,
 * its type and permissions, size, and mtime, which moves when a directory
 * gains or loses an entry. Of what a link leads to in the checkout itself (a
 * workspace's packages) only the location and the type: its files are the
 * project's own, read and compared as such, and many editors save one by
 * putting another in its place, which moves the folder's mtime.
 */
const sameEntry = (now: string, recorded: string) => {
  const a = now.split("\0");
  const b = recorded.split("\0");
  const observed = installed(a[0]!) ? [0, 3, 4, 5] : [0, 3];
  return (
    a.length === 7 &&
    b.length === 7 &&
    observed.every((field) => a[field] === b[field])
  );
};
const MAX_FILE = 4 * 1024 * 1024;

/**
 * C-99: what Deno's manual `node_modules` lookup selects for a package name.
 * `present` is a physical checkout directory with a package.json; `absent`
 * means every candidate up to the checkout root is proved missing;
 * `unverified` covers a candidate that leaves the checkout, cannot be read,
 * loops, is not a directory or has no manifest, and a walk that reaches the
 * root without a provider (Deno would look above the checkout).
 */
export type InstalledProvider =
  | { state: "present"; path: string }
  | { state: "absent" }
  | { state: "unverified"; reason: string };
/** Recorded instead of a location stamp for one provider lookup's trace. */
const TRACE = "\0trace\0";
const MAX_LINK_HOPS = 40;
/** What is at a checkout-relative path, without following a final link. */
function entryKind(root: string, path: string): string {
  try {
    const stat = lstatSync(join(root, path));
    if (stat.isSymbolicLink()) return "link:" + readlinkSync(join(root, path));
    return stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? "absent" : `error:${code}`;
  }
}
/**
 * Resolves a checkout-relative path one component at a time, applying each
 * link's text to the link's physical parent. A `..` after a linked
 * component therefore leaves that link's physical destination, as the
 * operating system does. Every path read goes to `trace`.
 */
function physical(
  root: string,
  path: string,
  trace: Map<string, string>,
):
  | { state: "present"; path: string }
  | { state: "absent" }
  | { state: "unverified"; reason: string } {
  let hops = 0;
  const walk = (
    start: string[],
    parts: readonly string[],
  ):
    | { state: "present"; segments: string[] }
    | { state: "absent" }
    | { state: "unverified"; reason: string } => {
    let segments = start;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (!segments.length)
          return { state: "unverified", reason: "escapes-checkout" };
        segments = segments.slice(0, -1);
        continue;
      }
      if (part.includes("\0") || part.includes("\\"))
        return { state: "unverified", reason: "unsupported-name" };
      const at = [...segments, part].join("/");
      const kind = entryKind(root, at);
      trace.set(at, kind);
      if (kind === "absent") return { state: "absent" };
      if (kind.startsWith("link:")) {
        if (++hops > MAX_LINK_HOPS)
          return { state: "unverified", reason: "link-loop" };
        const text = kind.slice(5);
        let next: ReturnType<typeof walk>;
        if (isAbsolute(text)) {
          const inside =
            text === root
              ? ""
              : text.startsWith(root + sep)
                ? text.slice(root.length + 1)
                : undefined;
          if (inside === undefined)
            return { state: "unverified", reason: "escapes-checkout" };
          next = walk([], inside.split(sep));
        } else next = walk(segments, text.split("/"));
        if (next.state !== "present") return next;
        // A link to a file cannot be followed by any pathname component.
        if (
          i < parts.length - 1 &&
          trace.get(next.segments.join("/")) === "file"
        )
          return { state: "unverified", reason: "not-a-directory:file" };
        segments = next.segments;
      } else if (kind === "dir" || (kind === "file" && i === parts.length - 1))
        segments = [...segments, part];
      else return { state: "unverified", reason: `not-a-directory:${kind}` };
    }
    return { state: "present", segments };
  };
  const result = walk([], path.split("/"));
  return result.state === "present"
    ? { state: "present", path: result.segments.join("/") }
    : result;
}
/** The provider lookup's trace still reads as it was recorded. */
function traceHolds(root: string, recorded: string): boolean {
  let entries: [string, string][];
  try {
    entries = JSON.parse(recorded.slice(TRACE.length)) as [string, string][];
  } catch {
    return false;
  }
  return (
    Array.isArray(entries) &&
    entries.every(
      (entry) =>
        Array.isArray(entry) &&
        typeof entry[0] === "string" &&
        entryKind(root, entry[0]) === entry[1],
    )
  );
}
/**
 * The content hash of the regular file at `absolute` now, or undefined.
 * Used only where a stamp moved: metadata alone (a hard link added by
 * another install sharing the package store changes ctime and nlink) never
 * decides whether bytes changed (C-22).
 */
function hashNow(absolute: string): string | undefined {
  try {
    const fd = openSync(
      absolute,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile() || stat.size > MAX_FILE) return undefined;
      return contentHash(readFileSync(fd));
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}
const CACHE_SIZE = 24 * 1024 * 1024;
/**
 * Recorded for a file whose bytes on disk no longer match the bytes this run
 * used: no lstat stamp equals it, so the next run sees the input as changed.
 */
const STALE = "\0stale";
/**
 * Recorded for an input a run could not get (a failed dependency fetch):
 * the next index run analyses again to retry it, but the stored graph is
 * still current for queries.
 */
const RETRY = "\0retry";
/**
 * Recorded for what only the recording module can check (a digest of what
 * it derived): kept as recorded, and handed back to the module's next run
 * in `previous`, which compares it with its own (`derivedInput`).
 */
const DERIVED = "\0derived\0";
/**
 * Recorded, with the place, for what a run looked for outside the checkout
 * and did not find (`absentInput`): it has changed once something is there.
 */
const ABSENT = "\0absent\0";
// Retain text, not compiler nodes. An unchanged file can be shared by several
// programs or by the next index in the same process.
const textCache = new Map<
  string,
  { stamp: string; text: string; hash: string; size: number }
>();
let cachedBytes = 0;

interface Paths {
  readonly root: string;
  readonly locations: Map<string, { path: string; stat: BigIntStats } | null>;
}

function openPaths(root: string): Paths {
  return { root: realpathSync(root), locations: new Map() };
}

function pathLocation(
  paths: Paths,
  path: string,
  hops = 0,
): { path: string; stat: BigIntStats } | undefined {
  if (!safe(path) || hops > 40) return undefined;
  const cached = paths.locations.get(path);
  if (cached !== undefined) return cached ?? undefined;
  const parent = posix.dirname(path);
  const directory =
    parent === "." ? "" : pathLocation(paths, parent, hops)?.path;
  // Nothing is under a folder that is absent. That is kept of the folder, not
  // of each path: each project looks for every package under its own.
  if (directory === undefined) return undefined;
  let location: { path: string; stat: BigIntStats } | undefined;
  const name = posix.join(directory, posix.basename(path));
  try {
    const stat = lstatSync(join(paths.root, name), { bigint: true });
    if (stat.isSymbolicLink()) {
      const destination = relative(
        paths.root,
        resolve(paths.root, directory, readlinkSync(join(paths.root, name))),
      )
        .split(sep)
        .join("/");
      // Check the destination before probing any of its components. pnpm's
      // normal .pnpm links end inside the project. Its CAS hard links need
      // no access to the shared store path.
      if (destination === "")
        location = {
          path: "",
          stat: lstatSync(paths.root, { bigint: true }),
        };
      else if (!isAbsolute(destination))
        location = pathLocation(paths, destination, hops + 1);
    } else location = { path: name, stat };
  } catch {
    // Missing and inaccessible inputs are absent from this snapshot.
  }
  paths.locations.set(path, location ?? null);
  return location;
}

/**
 * The recorded inputs that changed since they were recorded, and the records
 * as they now are. The stamp is the cheap first check; when it moved, a file
 * whose bytes were read is changed only if its content hash now differs from
 * the one recorded, and an entry only probed only if what a probe observes
 * moved (`sameEntry`). Metadata that another install or a copy of the tree
 * moved is no change: such a
 * record is returned with the stamp it has now, which a cold index would
 * record too.
 */
export function checkDependencyInputs<
  T extends { path: string; hash?: string; dependency?: DependencyStamp },
>(
  root: string,
  inputs: readonly T[],
  /** An index run retries what a run could not get; a query does not. */
  { retry = false }: { retry?: boolean } = {},
): { changed: string[]; current: T[]; restamped: boolean } {
  const changed: string[] = [];
  let restamped = false;
  if (!inputs.some((entry) => entry.dependency))
    return { changed, current: [...inputs], restamped };
  const paths = openPaths(root);
  const current = inputs.map((entry) => {
    const { path, hash, dependency } = entry;
    if (!dependency) return entry;
    if (dependency.stamp === RETRY) {
      if (retry) changed.push(path);
      return entry;
    }
    if (dependency.stamp.startsWith(DERIVED)) return entry;
    if (dependency.stamp.startsWith(ABSENT)) {
      count("index.absentInputsChecked");
      if (existsSync(dependency.stamp.slice(ABSENT.length))) changed.push(path);
      return entry;
    }
    if (dependency.stamp.startsWith(TRACE)) {
      if (!traceHolds(paths.root, dependency.stamp)) changed.push(path);
      return entry;
    }
    const location = installed(path) ? pathLocation(paths, path) : undefined;
    const actual = location ? stamp(location.path, location.stat) : "";
    if (actual === dependency.stamp) return entry;
    if (
      hash
        ? actual &&
          location!.stat.isFile() &&
          hashNow(join(paths.root, location!.path)) === hash
        : sameEntry(actual, dependency.stamp)
    ) {
      restamped = true;
      return { ...entry, dependency: { ...dependency, stamp: actual } };
    }
    changed.push(path);
    return entry;
  });
  return { changed, current, restamped };
}

/** The recorded inputs that changed since they were recorded (see above). */
export function changedDependencyInputs(
  root: string,
  inputs: readonly {
    path: string;
    hash?: string;
    dependency?: DependencyStamp;
  }[],
): string[] {
  return checkDependencyInputs(root, inputs).changed;
}

/** The bytes a run used of one installed location, and the paths it was
 * read by. */
export interface UsedInput {
  text: string;
  hash: string;
  stamp: string;
  paths: Set<string>;
}

/** The installed dependency inputs one module's analysis probed and read. */
export interface DependencyInputs {
  readonly paths: Paths;
  readonly module: string;
  readonly providers: Map<string, InstalledProvider>;
  readonly entries: Map<string, ContextFile>;
  /**
   * The bytes this run used, by installed location: the first read wins for
   * the whole run, so every program sees the same text (C-22).
   */
  readonly used: Map<string, UsedInput>;
  refreshed: boolean;
  /** The stamps the module's previous run recorded, by path. */
  readonly previous: ReadonlyMap<string, string>;
  /**
   * When set, the keys of `entries` and `used` added or changed since their
   * owner last took them: a parallel analysis worker sends those after each
   * group. A later read completes a probed entry in place, so new keys alone
   * would miss it.
   */
  changed?: { readonly entries: Set<string>; readonly used: Set<string> };
}

/** Notes a changed entry (`path`) and use (`location`) for `changed`. */
function note(inputs: DependencyInputs, path: string, location?: string) {
  inputs.changed?.entries.add(path);
  if (location !== undefined) inputs.changed?.used.add(location);
}

/**
 * What these inputs hold now; called, they hold that again: what an attempt
 * that is given up has probed and read is no input of the analysis after it.
 */
export function heldInputs(inputs: DependencyInputs): () => void {
  const kept = [inputs.entries, inputs.used, inputs.providers].map(
    (map: Map<string, unknown>) => ({ map, held: [...map] }),
  );
  return () => {
    for (const { map, held } of kept) {
      map.clear();
      for (const [key, value] of held) map.set(key, value);
    }
  };
}

/** An entry only probed: no bytes read and no stamp of its own kind. */
const probedOnly = (entry: ContextFile) =>
  entry.hash === "" && !entry.dependency?.stamp.startsWith("\0");

/**
 * Merges what another analysis of the same run probed and read (a parallel
 * worker's `changed`) into `inputs`. An entry that was read, or has a stamp
 * of its own kind, is kept over one only probed, as the later read of one
 * analysis completes the entry; a location's first read is kept (C-22) and
 * the paths it was read by are joined.
 */
export function mergeDependencyInputs(
  inputs: DependencyInputs,
  entries: readonly (readonly [string, ContextFile])[],
  used: readonly (readonly [string, UsedInput])[],
): void {
  for (const [path, entry] of entries) {
    const held = inputs.entries.get(path);
    if (!held || !probedOnly(entry) || probedOnly(held))
      inputs.entries.set(path, entry);
  }
  for (const [location, use] of used) {
    const held = inputs.used.get(location);
    if (!held) inputs.used.set(location, use);
    else for (const path of use.paths) held.paths.add(path);
  }
}

export function createDependencyInputs(
  root: string,
  module: string,
  previous: readonly { path: string; dependency?: DependencyStamp }[] = [],
): DependencyInputs {
  return {
    paths: openPaths(root),
    module,
    providers: new Map(),
    entries: new Map(),
    used: new Map(),
    refreshed: false,
    previous: new Map(
      previous.flatMap((entry) =>
        entry.dependency ? [[entry.path, entry.dependency.stamp]] : [],
      ),
    ),
  };
}

/**
 * Every probed input with the identity of what this run used. For a file
 * read this run whose stamp on disk moved, the content decides: the same
 * bytes are recorded with the stamp they have now; different bytes (or
 * none) are recorded as stale, so the next run analyses again.
 */
export function dependencyRecords(inputs: DependencyInputs): ContextFile[] {
  for (const [location, used] of inputs.used) {
    const absolute = join(inputs.paths.root, location);
    let now = "";
    try {
      now = stamp(location, lstatSync(absolute, { bigint: true }));
    } catch {
      // Gone: no longer what was used.
    }
    if (now === used.stamp) continue;
    const same = now !== "" && hashNow(absolute) === used.hash;
    for (const path of used.paths)
      inputs.entries.get(path)!.dependency = {
        module: inputs.module,
        stamp: same ? now : STALE,
      };
  }
  return [...inputs.entries.values()];
}

/**
 * An input this run could not get (a dependency fetch that failed): it is
 * recorded as stale, so the next run analyses again and retries even when
 * nothing else changed. `path` names it and must not be a captured file.
 */
export function retryNextRun(inputs: DependencyInputs, path: string): void {
  record(inputs, path, RETRY);
}

/**
 * What this run looked for at `place`, outside the checkout, and did not
 * find: once something is there, the module runs again and decides everything
 * anew. `path` names it and must not be a captured file.
 */
export function absentInput(
  inputs: DependencyInputs,
  path: string,
  place: string,
): void {
  record(inputs, path, ABSENT + place);
}

/** Keeps the absent inputs of the previous run, for the links that a scoped
 * run does not decide again. */
export function keepAbsentInputs(inputs: DependencyInputs): void {
  for (const [path, stamp] of inputs.previous)
    if (stamp.startsWith(ABSENT)) record(inputs, path, stamp);
}

/** Records an input that is no file of the checkout. */
function record(inputs: DependencyInputs, path: string, stamp: string): void {
  inputs.refreshed = true;
  inputs.entries.set(path, {
    path,
    text: "",
    hash: "",
    status: "clean",
    diagnostics: [],
    dependency: { module: inputs.module, stamp },
  });
  note(inputs, path);
}

/**
 * Records `digest` of what this run derived under `path` (not a captured
 * file), and says whether it differs from the previous run's record: the
 * module's stored analysis then rests on what it derived before.
 */
export function derivedInput(
  inputs: DependencyInputs,
  path: string,
  digest: string,
): boolean {
  const stamp = derivedStamp(digest);
  record(inputs, path, stamp);
  return inputs.previous.get(path) !== stamp;
}

/** The stamp `derivedInput` records for a digest. */
export const derivedStamp = (digest: string) => DERIVED + digest;

/**
 * Whether any recorded input can be checked only by its module (a digest of
 * what the module derived, `derivedInput`): `checkDependencyInputs` keeps
 * such a record as recorded, so only a run of the module tells whether it
 * still holds.
 */
export const verifiedOnlyByModule = (
  inputs: readonly { dependency?: DependencyStamp }[],
) => inputs.some((entry) => entry.dependency?.stamp.startsWith(DERIVED));

/** Whether a recorded input waits for the next index run to retry it. */
export const retryPending = (
  inputs: readonly { dependency?: DependencyStamp }[],
) => inputs.some((entry) => entry.dependency?.stamp === RETRY);

function probe(
  inputs: DependencyInputs,
  path: string,
): ReturnType<typeof pathLocation> {
  if (!installed(path) || !safe(path)) return undefined;
  const location = pathLocation(inputs.paths, path);
  const parent = posix.dirname(path);
  if (!location && installed(parent) && !pathLocation(inputs.paths, parent))
    return probe(inputs, parent);
  if (!inputs.entries.has(path)) {
    inputs.entries.set(path, {
      path,
      text: "",
      hash: "",
      status: "clean",
      diagnostics: [],
      dependency: {
        module: inputs.module,
        stamp: location ? stamp(location.path, location.stat) : "",
      },
    });
    note(inputs, path);
  }
  return location;
}

export function dependencyRealpath(
  inputs: DependencyInputs,
  path: string,
): string | undefined {
  return probe(inputs, path)?.path;
}

/**
 * C-99: the directory Deno's manual lookup selects for package `name`
 * from checkout directory `from`. Every path read is recorded as one
 * dependency input, so a later change to any of them, including a
 * missing path that appears, invalidates the answer.
 */
export function installedProvider(
  inputs: DependencyInputs,
  from: string,
  name: string,
): InstalledProvider {
  const key = `${from}\0${name}`;
  const known = inputs.providers.get(key);
  if (known) return known;
  const trace = new Map<string, string>();
  let result: InstalledProvider = {
    state: "unverified",
    reason: "no-provider-in-checkout",
  };
  if (
    (from !== "." && !safe(from)) ||
    !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)
  )
    result = { state: "unverified", reason: "unsupported-name" };
  else
    for (let directory = from; ; directory = posix.dirname(directory)) {
      const candidate =
        (directory === "." ? "" : directory + "/") + "node_modules/" + name;
      const found = physical(inputs.paths.root, candidate, trace);
      if (found.state === "present") {
        const manifest = physical(
          inputs.paths.root,
          found.path + "/package.json",
          trace,
        );
        const kind = trace.get(found.path);
        result =
          kind !== undefined && kind !== "dir" && !kind.startsWith("link:")
            ? { state: "unverified", reason: "not-a-directory" }
            : manifest.state !== "present" ||
                trace.get(manifest.path) !== "file"
              ? { state: "unverified", reason: "no-manifest" }
              : { state: "present", path: found.path };
        break;
      }
      if (found.state === "unverified") {
        result = found;
        break;
      }
      if (directory === ".") break;
    }
  inputs.providers.set(key, result);
  const record = `node_modules/.pymtheg-provider/${contentHash(key)}`;
  inputs.entries.set(record, {
    path: record,
    text: "",
    hash: "",
    status: "clean",
    diagnostics: [],
    dependency: {
      module: inputs.module,
      stamp: TRACE + JSON.stringify([...trace]),
    },
  });
  note(inputs, record);
  return result;
}

export function dependencyDirectoryExists(
  inputs: DependencyInputs,
  path: string,
): boolean {
  return probe(inputs, path)?.stat.isDirectory() ?? false;
}

export function dependencyFileExists(
  inputs: DependencyInputs,
  path: string,
): boolean {
  const location = probe(inputs, path);
  return (
    !!location?.stat.isFile() &&
    installed(location.path) &&
    location.stat.size <= MAX_FILE
  );
}

export function dependencyDirectories(
  inputs: DependencyInputs,
  path: string,
): string[] {
  const location = probe(inputs, path);
  // TypeScript enumerates direct @types entries for implicit type roots.
  // Do not enumerate other installed directories or descend through them.
  if (
    !/(?:^|\/)node_modules\/@types$/.test(path) ||
    !location?.stat.isDirectory() ||
    !installed(location.path)
  )
    return [];
  try {
    return readdirSync(join(inputs.paths.root, location.path), {
      withFileTypes: true,
    })
      .filter((item) => item.isDirectory() || item.isSymbolicLink())
      .map(({ name }) => name)
      .sort();
  } catch {
    return [];
  }
}

export function readDependency(
  inputs: DependencyInputs,
  path: string,
): string | undefined {
  const location = probe(inputs, path);
  if (
    !location?.stat.isFile() ||
    !installed(location.path) ||
    location.stat.size > MAX_FILE
  )
    return undefined;
  const record = inputs.entries.get(path)!;
  const used = inputs.used.get(location.path);
  if (used) {
    // A path read again through the same location changes nothing.
    if (!used.paths.has(path)) note(inputs, path, location.path);
    used.paths.add(path);
    record.hash = used.hash;
    record.dependency = { module: inputs.module, stamp: used.stamp };
    if (path.endsWith("/package.json")) record.text = used.text;
    return used.text;
  }
  const absolute = join(inputs.paths.root, location.path);
  const mark = stamp(location.path, location.stat);
  let captured = textCache.get(absolute);
  if (captured?.stamp !== mark) {
    // Checked against its own handle, and decided by content: a link added
    // by another install sharing the package store moves the inode's
    // ctime and nlink, not its bytes, and must not make a present
    // declaration absent (C-22). When the handle's stamp moved during the
    // read, the file is read again: the same bytes are used as they are;
    // different bytes mean it is being written, so it is tried once more
    // and then treated as absent. The stamp recorded is the handle's
    // after the read.
    captured = undefined;
    for (let attempt = 0; attempt < 2 && !captured; attempt++)
      try {
        const fd = openSync(
          absolute,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const before = fstatSync(fd, { bigint: true });
          if (!before.isFile() || before.size > MAX_FILE) return undefined;
          const bytes = readFileSync(fd);
          const after = stamp(location.path, fstatSync(fd, { bigint: true }));
          const hash = contentHash(bytes);
          if (
            stamp(location.path, before) !== after &&
            hashNow(absolute) !== hash
          )
            continue;
          captured = {
            stamp: after,
            text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            hash,
            size: bytes.length,
          };
        } finally {
          closeSync(fd);
        }
      } catch {
        return undefined;
      }
    if (!captured) return undefined;
    const obsolete = textCache.get(absolute);
    if (obsolete) cachedBytes -= obsolete.size;
    textCache.delete(absolute);
    textCache.set(absolute, captured);
    cachedBytes += captured.size;
    while (cachedBytes > CACHE_SIZE) {
      const oldest = textCache.keys().next().value!;
      cachedBytes -= textCache.get(oldest)!.size;
      textCache.delete(oldest);
    }
  }
  record.hash = captured.hash;
  record.dependency = { module: inputs.module, stamp: captured.stamp };
  if (path.endsWith("/package.json")) record.text = captured.text;
  inputs.used.set(location.path, {
    text: captured.text,
    hash: captured.hash,
    stamp: captured.stamp,
    paths: new Set([path]),
  });
  note(inputs, path, location.path);
  return captured.text;
}
