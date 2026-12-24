// SPDX-License-Identifier: MIT
import { constants, lstatSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { compare, contentHash } from "./identity.js";
import { graphSourceDecoder, sourceEncodingError } from "./source-encoding.js";
import { count, stage } from "./work.js";
import {
  claimLanguage,
  matchesPattern,
  type LanguageClaims,
  type LanguageRegistry,
} from "./registry.js";
import type { CommandMetadata } from "./command-checkpoint.js";
import { walkEntry, type SourceFilter } from "./source-filter.js";
import { settledKey, statKey } from "../shared/file-stat.js";

export interface CapturedPath {
  path: string;
  hash: string;
  module: string | null;
  context: boolean;
  reason: string | null;
}
export interface StaleFile {
  path: string;
  change:
    | "added"
    | "changed"
    | "removed"
    | "module-version"
    | "context"
    | "unreadable";
}
/** What a capture took from a file it read: kept for a later capture,
 * which takes the file unread while its stat key is the same. */
export interface KnownFile {
  /** The stat key when read ("" when racy: read again next time). */
  stat: string;
  hash: string;
  /** Whether the bytes were checked as UTF-16 (a module's source). */
  utf16: boolean;
  /** The bytes did not decode. */
  undecodable: boolean;
  /** Of a file no module claims: whether its text mentions files of one. */
  mentions?: boolean;
}
/** Of the files no module claims, the most that is read of one: the bytes a
 * file can have, and those that show whether it is text. */
const MENTIONS_SIZE = 4 * 1024 * 1024;
const TEXT_SAMPLE = 8000;
/** What a file no module claims, given its bytes, says of a module's files:
 * the first module's word, with its id. */
export function mentionsIn(
  modules: readonly LanguageClaims[],
  bytes: Uint8Array,
): { module: string; text: string } | undefined {
  if (bytes.length > MENTIONS_SIZE) return undefined;
  if (bytes.subarray(0, TEXT_SAMPLE).includes(0)) return undefined;
  let whole: string | undefined;
  for (const { id, mentions } of modules) {
    const text = mentions?.((whole ??= new TextDecoder().decode(bytes)));
    if (text !== undefined) return { module: id, text };
  }
  return undefined;
}
/** Known files from an earlier capture, and the ones this capture records. */
export interface StatCache {
  known: ReadonlyMap<string, KnownFile>;
  next: Map<string, KnownFile>;
}
export interface InventoryListing {
  discovered: number;
  unclaimed: string[];
  ignoredSymlinks: string[];
  /** A freshness check needs only these unclaimed paths, not a full report. */
  only?: ReadonlySet<string>;
}
export const needsContext = (
  registry: { readonly modules: readonly LanguageClaims[] },
  path: string,
) =>
  registry.modules.some((m) =>
    m.contextFiles?.some((pattern) => matchesPattern(path, pattern)),
  );
/** Hash original bytes. Stream files and refuse symlinks/FIFOs. With a
 * stat cache (a live inventory's warm start), a file whose stat key is the
 * one it had when read is taken unread (shared/file-stat.ts). */
export async function captureInventory(
  root: string,
  registry: LanguageRegistry,
  signal: AbortSignal,
  listing?: InventoryListing,
  filter?: SourceFilter,
  cache?: StatCache,
): Promise<CapturedPath[]> {
  const output: CapturedPath[] = [];
  await captureTree(
    root,
    registry,
    signal,
    output,
    "",
    false,
    listing,
    filter,
    undefined,
    cache,
  );
  return output.sort((a, b) => compare(a.path, b.path));
}

/**
 * The inventory entries of the folder `relative` and everything below it,
 * appended to `output` in walk order; `ignored` says whether a parent folder
 * is ignored by the filter (auto-sync re-captures one folder this way).
 */
export async function captureTree(
  root: string,
  registry: LanguageRegistry,
  signal: AbortSignal,
  output: CapturedPath[],
  relative: string,
  ignored: boolean,
  listing?: InventoryListing,
  filter?: SourceFilter,
  // One reusable read buffer for the walk.
  buffer: Buffer = Buffer.allocUnsafe(64 * 1024),
  cache?: StatCache,
): Promise<void> {
  signal.throwIfAborted();
  count("inventory.directories");
  const entries = await stage("inventory.readdir", () =>
    readdir(join(root, relative), { withFileTypes: true }),
  );
  for (const entry of entries.sort((a, b) => compare(a.name, b.name))) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      if (listing && !listing.only) listing.ignoredSymlinks.push(path);
      continue;
    }
    const decision = walkEntry(
      filter,
      path,
      entry.name,
      entry.isDirectory(),
      ignored,
    );
    if (decision.skip) continue;
    if (entry.isDirectory()) {
      await captureTree(
        root,
        registry,
        signal,
        output,
        path,
        decision.ignored,
        listing,
        filter,
        buffer,
        cache,
      );
      continue;
    }
    if (!entry.isFile()) continue;
    const captured = await captureFile(
      root,
      registry,
      signal,
      path,
      listing,
      buffer,
      cache,
    );
    if (captured) output.push(captured);
  }
}

/** The hash of a file no module claims, where it mentions files of one. */
async function mentioningHash(
  root: string,
  { modules }: LanguageRegistry,
  path: string,
  cache: StatCache | undefined,
): Promise<string | undefined> {
  if (!modules.some(({ mentions }) => mentions)) return undefined;
  try {
    const info = lstatSync(join(root, path), { bigint: true });
    count("inventory.stats");
    if (!info.isFile() || info.size > BigInt(MENTIONS_SIZE)) return undefined;
    const key = statKey(info);
    const known = cache?.known.get(path);
    if (known?.stat === key && known.mentions !== undefined) {
      count("inventory.mentionsTrusted");
      cache!.next.set(path, known);
      return known.mentions ? known.hash : undefined;
    }
    const bytes = await readFile(join(root, path), {
      flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    });
    count("inventory.mentionsRead");
    const mentions = mentionsIn(modules, bytes) !== undefined;
    const hash = contentHash(bytes);
    cache?.next.set(path, {
      stat: settledKey(key, info.mtimeNs),
      hash,
      utf16: false,
      undecodable: false,
      mentions,
    });
    return mentions ? hash : undefined;
  } catch {
    // Gone or unreadable: it says nothing.
    return undefined;
  }
}

/** One regular file's inventory entry, or undefined when no module wants it. */
export async function captureFile(
  root: string,
  registry: LanguageRegistry,
  signal: AbortSignal,
  path: string,
  listing?: InventoryListing,
  buffer: Buffer = Buffer.allocUnsafe(64 * 1024),
  cache?: StatCache,
): Promise<CapturedPath | undefined> {
  // The file is opened without following symlinks, checked, and read to EOF.
  const prefix = Buffer.allocUnsafe(2);
  if (listing) listing.discovered++;
  let module: string | null = null;
  let reason: string | null = null;
  let utf16Source = false;
  try {
    const owner = claimLanguage(registry, path);
    module = owner?.id ?? null;
    utf16Source = owner?.utf16Source === true;
  } catch (error) {
    reason = String(error);
  }
  const context = needsContext(registry, path);
  const utf16 = utf16Source && !context;
  if (!module && !context && !reason) {
    const hash = await mentioningHash(root, registry, path, cache);
    if (hash !== undefined)
      return { path, hash, module, context: true, reason };
    if (listing && (!listing.only || listing.only.has(path)))
      listing.unclaimed.push(path);
    return undefined;
  }
  // A file read before is checked by its stat key alone: one lstat, not
  // an open. A link or a changed key falls through to the read below.
  const known = cache?.known.get(path);
  if (known?.stat && known.utf16 === utf16) {
    count("inventory.stats");
    let info;
    try {
      info = lstatSync(join(root, path), { bigint: true });
    } catch {
      // Gone or unreadable: the read below names why.
    }
    if (info?.isFile() && statKey(info) === known.stat) {
      count("inventory.filesTrusted");
      cache!.next.set(path, known);
      if (known.undecodable) reason = sourceEncodingError(utf16);
      return { path, hash: known.hash, module, context, reason };
    }
  }
  let hash = "";
  try {
    const file = await open(
      join(root, path),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      count("inventory.stats");
      const info = await stage("inventory.stat", () =>
        file.stat({ bigint: true }),
      );
      if (!info.isFile()) throw Error("Expected a regular source file");
      const key = statKey(info);
      const digest = createHash("sha256");
      let decoder = utf16 ? undefined : graphSourceDecoder(prefix, false);
      let prefixLength = 0;
      let valid = true;
      for (;;) {
        signal.throwIfAborted();
        // With its length: Yarn's file handle (Plug'n'Play) reads nothing
        // without one, and every file would count as empty.
        const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
        signal.throwIfAborted();
        if (bytesRead === 0) break;
        const chunk = buffer.subarray(0, bytesRead);
        digest.update(chunk);
        count("inventory.bytesHashed", chunk.length);
        if (valid)
          try {
            let offset = 0;
            if (!decoder) {
              offset = chunk.copy(prefix, prefixLength, 0, 2 - prefixLength);
              prefixLength += offset;
              if (prefixLength < 2) continue;
              decoder = graphSourceDecoder(prefix, true);
              decoder.decode(prefix, { stream: true });
            }
            decoder.decode(chunk.subarray(offset), { stream: true });
          } catch {
            valid = false;
          }
      }
      if (valid)
        try {
          if (decoder) decoder.decode();
          else {
            const leading = prefix.subarray(0, prefixLength);
            graphSourceDecoder(leading, utf16).decode(leading);
          }
        } catch {
          valid = false;
        }
      hash = digest.digest("hex");
      if (!valid) reason = sourceEncodingError(utf16);
      cache?.next.set(path, {
        stat: settledKey(key, info.mtimeNs),
        hash,
        utf16,
        undecodable: !valid,
      });
    } finally {
      await file.close();
    }
  } catch (error) {
    signal.throwIfAborted();
    reason = error instanceof Error ? error.message : String(error);
  }
  count("inventory.filesHashed");
  return { path, hash, module, context, reason };
}
export function changedFiles(
  current: CapturedPath[],
  metadata: CommandMetadata,
  registry: LanguageRegistry,
): StaleFile[] {
  const sources = new Map(metadata.files.map((f) => [f.path, f]));
  // Followed context files lie outside the patterns: staleFilesOf hashes them.
  const contexts = new Map(
    metadata.contexts
      .filter((f) => !f.dependency && !f.followedBy)
      .map((f) => [f.path, f]),
  );
  const changes = new Map<string, StaleFile>();
  const versions = new Map(registry.modules.map((m) => [m.id, m.version]));
  for (const file of current) {
    if (file.module || (file.reason && !file.context)) {
      const old = sources.get(file.path);
      const change: StaleFile["change"] | null = !old
        ? "added"
        : old.module !== file.module ||
            old.version !== versions.get(file.module)
          ? "module-version"
          : file.reason && !file.hash
            ? "unreadable"
            : old.hash !== file.hash
              ? "changed"
              : file.reason &&
                  (old.status !== "failed" ||
                    old.diagnostic?.message !== file.reason)
                ? "unreadable"
                : null;
      if (change) changes.set(file.path, { path: file.path, change });
      sources.delete(file.path);
    }
    if (file.context) {
      const old = contexts.get(file.path);
      if (file.reason && !file.hash)
        changes.set(file.path, { path: file.path, change: "unreadable" });
      else if (!old || old.hash !== file.hash)
        changes.set(file.path, { path: file.path, change: "context" });
      else if (
        file.reason &&
        (old.status !== "failed" || old.diagnostic?.message !== file.reason)
      )
        changes.set(file.path, { path: file.path, change: "unreadable" });
      contexts.delete(file.path);
    }
  }
  for (const path of sources.keys())
    changes.set(path, { path, change: "removed" });
  for (const path of contexts.keys())
    changes.set(path, { path, change: "context" });
  return [...changes.values()].sort((a, b) => compare(a.path, b.path));
}
