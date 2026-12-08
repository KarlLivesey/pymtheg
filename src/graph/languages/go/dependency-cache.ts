// SPDX-License-Identifier: MIT
// A dependency file's read kept between processes. Building a dependency
// package's table (dependency-table.ts) parses each of its files with the
// Go extractor; on cli/cli a cold index spent 15 s of 95 s there, in every
// process. What the table takes from one file, its package-level
// declarations and its file facts, depends only on the file's name and
// text and on this module's extractor, so it is kept under those: a file
// whose text differs is read again, and nothing about the project (which
// versions, which qualifiers) is kept. It lives in the user's cache folder
// like the Rust dependency facts (D22), never in the checkout.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { threadId } from "node:worker_threads";
import { userCacheDirectory } from "../../../project/local-trust.js";
import { contentHash } from "../../identity.js";
import { count } from "../../work.js";
import type { ParseResult } from "../../types.js";
import { GO_MODULE_VERSION, type FileFact } from "./model.js";

/** What a dependency package's table reads from one of its files. */
export interface FileRead {
  symbols: ParseResult["symbols"];
  fact: FileFact;
}

/**
 * The folder kept reads live in, for this module version and serializer,
 * or undefined when there is none to use (a test run without its own cache
 * folder).
 */
function readsFolder(): string | undefined {
  if (process.env.PYMTHEG_TEST && !process.env.PYMTHEG_CACHE_HOME)
    return undefined;
  const key = contentHash(`${GO_MODULE_VERSION}\u0000${process.versions.v8}`);
  return join(userCacheDirectory(), "go-dependency-files", key.slice(0, 24));
}

/**
 * `read` of one dependency file (null: the file cannot be read as a table
 * input), from the cache when it holds this name and text, kept there
 * otherwise. A kept entry records the hash of the text it was made from and
 * is used only when that matches; one that cannot be read is made again.
 */
export function keptFileRead(
  name: string,
  text: string,
  read: () => FileRead | null,
): FileRead | null {
  const folder = readsFolder();
  if (!folder) return read();
  const textHash = contentHash(text);
  const key = contentHash(JSON.stringify([name, textHash]));
  const path = join(folder, key.slice(0, 2), key);
  try {
    const kept = deserialize(readFileSync(path)) as {
      name?: unknown;
      text?: unknown;
      read?: FileRead | null;
    };
    if (
      kept.name === name &&
      kept.text === textHash &&
      kept.read !== undefined
    ) {
      count("go.dependencyFilesKept");
      return kept.read;
    }
  } catch {
    // Not kept yet, or unreadable: read and kept below.
  }
  const result = read();
  count("go.dependencyFilesRead");
  try {
    mkdirSync(join(folder, key.slice(0, 2)), { recursive: true, mode: 0o700 });
    // Written aside and renamed, so a reader never sees a partial file.
    const temporary = `${path}.${process.pid}.${threadId}.tmp`;
    writeFileSync(temporary, serialize({ name, text: textHash, read: result }));
    renameSync(temporary, path);
  } catch {
    // The cache is optional: the read is the answer either way.
  }
  return result;
}
