// SPDX-License-Identifier: MIT
// A dependency file's read kept between processes, so that only the first
// index on a machine reads a dependency (dependency-table.ts). What is kept
// of a file, its package-level declarations and its file facts, depends only
// on its name and text and on what read it, so it is kept under those: a file
// whose text differs is read again, and nothing about the project (which
// versions, which qualifiers) is kept.
//
// What read it is this module's version, which the folder is named after
// (`dependencyReadsFolder`): the version covers the built reader
// (readers/go/go-reader.wasm) as it does the sources
// (scripts/module-hashes.mjs). So every record in a folder is by one build of
// the reader, and all are read again after an upgrade that changes it.
//
// It lives in the user's cache folder like the Rust dependency facts (D22),
// never in the checkout: a cache folder that resolves inside the checkout is
// not used. Folders of other builds and interrupted writes are pruned
// (cache-prune.ts).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { threadId } from "node:worker_threads";
import { usedCacheFolder } from "../../cache-prune.js";
import { contentHash } from "../../identity.js";
import { count } from "../../work.js";
import type { ParseResult } from "../../types.js";
import { GO_MODULE_VERSION, type FileFact } from "./model.js";

/** What a dependency package's table reads from one of its files. */
export interface FileRead {
  symbols: ParseResult["symbols"];
  fact: FileFact;
}
/** Why a file has no read. */
export interface FailedRead {
  failed: string;
  /** Another try may succeed: this is not kept. */
  transient?: true;
}

/**
 * The folder kept reads live in, for this module version and serializer;
 * undefined (nothing kept or read back) when the project
 * root is unknown, the cache folder resolves inside the checkout, or a
 * test run has no cache folder of its own.
 */
export async function dependencyReadsFolder(
  root: string | undefined,
): Promise<string | undefined> {
  const key = contentHash(
    JSON.stringify([GO_MODULE_VERSION, process.versions.v8]),
  ).slice(0, 24);
  // Other builds' folders and interrupted writes go (cache-prune.ts).
  return usedCacheFolder(root, "go-dependency-files", key);
}

/**
 * `read` of one dependency file, or why it has none, from `folder` when it
 * holds this name and text, kept there otherwise. A kept entry records the
 * hash of the text it was made from and a digest of its own payload; it is
 * used only when both match, and one that cannot be read or does not match
 * is made again.
 */
export function keptFileRead(
  folder: string | undefined,
  name: string,
  text: string,
  read: () => FileRead | FailedRead,
): FileRead | FailedRead {
  if (!folder) return read();
  const textHash = contentHash(text);
  const key = contentHash(JSON.stringify([name, textHash]));
  const path = join(folder, key.slice(0, 2), key);
  try {
    const kept = deserialize(readFileSync(path)) as {
      name?: unknown;
      text?: unknown;
      digest?: unknown;
      payload?: unknown;
    };
    if (
      kept.name === name &&
      kept.text === textHash &&
      kept.payload instanceof Uint8Array &&
      kept.digest === contentHash(kept.payload)
    ) {
      const value = deserialize(kept.payload) as {
        read?: FileRead | FailedRead;
      };
      if (value.read !== undefined) {
        count("go.dependencyFilesKept");
        return value.read;
      }
    }
  } catch {
    // Not kept yet, or unreadable: read and kept below.
  }
  const result = read();
  count("go.dependencyFilesRead");
  if ("transient" in result) return result;
  try {
    mkdirSync(join(folder, key.slice(0, 2)), { recursive: true, mode: 0o700 });
    const payload = serialize({ read: result });
    // Written aside and renamed, so a reader never sees a partial file.
    const temporary = `${path}.${process.pid}.${threadId}.tmp`;
    writeFileSync(
      temporary,
      serialize({
        name,
        text: textHash,
        digest: contentHash(payload),
        payload,
      }),
    );
    renameSync(temporary, path);
  } catch {
    // The cache is optional: the read is the answer either way.
  }
  return result;
}
