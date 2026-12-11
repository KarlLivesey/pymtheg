// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { count } from "./work.js";

// The completion record's fingerprint (C-62), built so that a record that
// differs from a checked earlier one in a few rows is hashed again only
// where it differs, and always equals a full computation.
//
// Each path-keyed list is cut into chunks by its paths alone: a row whose
// path hashes (FNV-1a, 32 bits) to 0 modulo 64 ends a chunk, and so does
// the list's last row. A chunk's digest is the SHA-256 of its rows' JSON,
// one per line. The fingerprint is the SHA-256 of the header's JSON, then
// for each list its name, its chunk count and its chunks' digests. Where a
// chunk ends depends only on the paths in it, so a changed, added or
// removed row changes only the chunk it falls in (an added or removed
// boundary splits one chunk or joins two). The result depends only on the
// record's content, never on how or in what order earlier results were
// made.

/** A record's path-keyed lists, each in the record's own order. */
export interface RecordLists {
  inventory: readonly { path: string }[];
  files: readonly { path: string }[];
  contexts: readonly { path: string }[];
}
const kinds = ["inventory", "files", "contexts"] as const;

interface Chunk {
  first: string;
  count: number;
  /** Whether its last row ends it by the path rule (else the list ended). */
  byRule: boolean;
  digest: Buffer;
}
type Chunks = Record<(typeof kinds)[number], readonly Chunk[]>;

/**
 * The chunks of recently computed fingerprints, by fingerprint value: a
 * content hash, so an entry describes the lists of any record with that
 * fingerprint. Chunks hold only path strings, counts and digests, never a
 * caller's row.
 */
const chunksByFingerprint = new Map<string, Chunks>();
const keptFingerprints = 4;

/** Under the test suite, each reuse is checked against a full computation. */
const checkReuse = () =>
  process.env.PYMTHEG_TEST === "1" || process.env.PYMTHEG_CHECK_KEPT === "1";

/** The header fields a fingerprint covers, as the JSON text it hashes. */
export function fingerprintHeader(
  schema: string,
  projectId: unknown,
  configuration: unknown,
  settings: unknown,
  counts: unknown,
): string {
  return JSON.stringify({ schema, projectId, configuration, settings, counts });
}

/**
 * The fingerprint the v2 record layout carried: the SHA-256 of the header
 * JSON, then each list's name and its rows' JSON, one per line. Used only
 * to verify a v2 record before it is re-encoded (store-command-record.ts).
 */
export function previousFingerprint(
  header: string,
  lists: RecordLists,
): string {
  const digest = createHash("sha256").update(header);
  for (const kind of kinds) {
    digest.update(kind);
    for (const row of lists[kind]) digest.update(JSON.stringify(row) + "\n");
  }
  return digest.digest("hex");
}

/**
 * The fingerprint of `header` (JSON text) and `lists`. `base`, when given,
 * is a checked record: its lists hash to its own fingerprint. Chunks of
 * `lists` whose rows equal (as plain JSON values, key by key) a chunk of
 * the base's lists at the same paths take that chunk's digest; every
 * other chunk is hashed from its rows.
 */
export function recordFingerprint(
  header: string,
  lists: RecordLists,
  base?: RecordLists & { fingerprint: string },
): string {
  const baseChunks =
    base === undefined ? undefined : chunksByFingerprint.get(base.fingerprint);
  const chunks = {} as Record<(typeof kinds)[number], Chunk[]>;
  const tally = { reused: 0, hashed: 0 };
  for (const kind of kinds)
    chunks[kind] = listChunks(
      lists[kind],
      baseChunks && { rows: base![kind], chunks: baseChunks[kind] },
      tally,
    );
  count("record.chunks.reused", tally.reused);
  count("record.chunks.hashed", tally.hashed);
  const value = combine(header, chunks);
  if (baseChunks && checkReuse()) {
    const full = combine(header, {
      inventory: listChunks(lists.inventory),
      files: listChunks(lists.files),
      contexts: listChunks(lists.contexts),
    });
    if (full !== value)
      throw Error(
        `Incremental record fingerprint ${value} differs from the full one ${full}`,
      );
  }
  chunksByFingerprint.delete(value);
  chunksByFingerprint.set(value, chunks);
  if (chunksByFingerprint.size > keptFingerprints)
    chunksByFingerprint.delete(chunksByFingerprint.keys().next().value!);
  return value;
}

function combine(header: string, chunks: Chunks): string {
  const digest = createHash("sha256").update(header);
  for (const kind of kinds) {
    digest.update(`\n${kind}:${chunks[kind].length}\n`);
    for (const chunk of chunks[kind]) digest.update(chunk.digest);
  }
  return digest.digest("hex");
}

function listChunks(
  rows: readonly { path: string }[],
  base?: { rows: readonly { path: string }[]; chunks: readonly Chunk[] },
  tally = { reused: 0, hashed: 0 },
): Chunk[] {
  // Each base chunk by its first path, with the row it starts at.
  const byFirst = new Map<string, { chunk: Chunk; start: number }>();
  let start = 0;
  for (const chunk of base?.chunks ?? []) {
    byFirst.set(chunk.first, { chunk, start });
    start += chunk.count;
  }
  const chunks: Chunk[] = [];
  let at = 0;
  while (at < rows.length) {
    const found = byFirst.get(rows[at]!.path);
    if (found && sameRows(rows, at, base!.rows, found)) {
      chunks.push(found.chunk);
      at += found.chunk.count;
      tally.reused++;
      continue;
    }
    const digest = createHash("sha256");
    const first = rows[at]!.path;
    const from = at;
    let byRule = false;
    while (at < rows.length && !byRule) {
      const row = rows[at++]!;
      digest.update(JSON.stringify(row) + "\n");
      byRule = endsChunk(row.path);
    }
    chunks.push({ first, count: at - from, byRule, digest: digest.digest() });
    tally.hashed++;
  }
  return chunks;
}

/**
 * Whether `rows` from `at` hold the same chunk as the base chunk: the same
 * rows in the same order, ending where the path rule (or, for a chunk that
 * ended with its list, the list) ends it.
 */
function sameRows(
  rows: readonly unknown[],
  at: number,
  baseRows: readonly unknown[],
  { chunk, start }: { chunk: Chunk; start: number },
): boolean {
  const end = at + chunk.count;
  if (end > rows.length || (!chunk.byRule && end !== rows.length)) return false;
  for (let offset = 0; offset < chunk.count; offset++)
    if (!samePlain(rows[at + offset], baseRows[start + offset])) return false;
  return true;
}

/**
 * Whether two values are equal plain JSON data (null, strings, booleans,
 * finite numbers, arrays and plain objects, keys in the same order), so
 * that JSON.stringify gives both the same text. Anything else is unequal.
 */
function samePlain(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || a === null)
    return (
      a === b &&
      (a === null ||
        typeof a === "string" ||
        typeof a === "boolean" ||
        (typeof a === "number" && Number.isFinite(a)))
    );
  if (typeof b !== "object" || b === null) return false;
  const prototype = Object.getPrototypeOf(a) as unknown;
  if (prototype !== Object.getPrototypeOf(b)) return false;
  if (prototype === Array.prototype) {
    const left = a as unknown[];
    const right = b as unknown[];
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++)
      if (!samePlain(left[index], right[index])) return false;
    return true;
  }
  if (prototype !== Object.prototype && prototype !== null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  const otherKeys = Object.keys(right);
  if (keys.length !== otherKeys.length) return false;
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    if (key !== otherKeys[index] || !samePlain(left[key], right[key]))
      return false;
  }
  return true;
}

/** Whether a row with this path ends its chunk (about one row in 64). */
function endsChunk(path: string): boolean {
  let hash = 0x811c9dc5;
  for (let index = 0; index < path.length; index++)
    hash = Math.imul(hash ^ path.charCodeAt(index), 0x01000193);
  return (hash & 63) === 0;
}
