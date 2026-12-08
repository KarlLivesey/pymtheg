// SPDX-License-Identifier: MIT
// A dependency file's read kept between processes. Building a dependency
// package's table (dependency-table.ts) parses each of its files with the
// Go extractor; on cli/cli a cold index spent 15 s of 95 s there, in every
// process. What the table takes from one file, its package-level
// declarations and its file facts, depends only on the file's name and
// text and on this module's extractor and parser runtime, so it is kept
// under those: a file whose text differs is read again, and nothing about
// the project (which versions, which qualifiers) is kept. It lives in the
// user's cache folder like the Rust dependency facts (D22), never in the
// checkout: a cache folder that resolves inside the checkout is not used.
// Folders of other builds and interrupted writes are pruned (cache-prune.ts).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { threadId } from "node:worker_threads";
import {
  insideCheckout,
  userCacheDirectory,
} from "../../../project/local-trust.js";
import { useAndPrune } from "../../cache-prune.js";
import { contentHash } from "../../identity.js";
import { count } from "../../work.js";
import type { ParseResult } from "../../types.js";
import { GO_MODULE_VERSION, type FileFact } from "./model.js";

/** What a dependency package's table reads from one of its files. */
export interface FileRead {
  symbols: ParseResult["symbols"];
  fact: FileFact;
}

/** The parser runtime's own version (web-tree-sitter), from its manifest. */
function runtimeVersion(): string | undefined {
  try {
    const require = createRequire(import.meta.url);
    for (
      let dir = dirname(require.resolve("web-tree-sitter"));
      dirname(dir) !== dir;
      dir = dirname(dir)
    ) {
      try {
        const manifest = JSON.parse(
          readFileSync(join(dir, "package.json"), "utf8"),
        ) as { name?: unknown; version?: unknown };
        if (manifest.name === "web-tree-sitter")
          return typeof manifest.version === "string"
            ? manifest.version
            : undefined;
      } catch {
        // No manifest at this level.
      }
    }
  } catch {
    // Not resolvable: no version, so nothing is kept.
  }
  return undefined;
}

/**
 * The folder kept reads live in, for this module version, parser runtime
 * and serializer; undefined (nothing kept or read back) when the project
 * root is unknown, the cache folder resolves inside the checkout, or a
 * test run has no cache folder of its own.
 */
export async function dependencyReadsFolder(
  root: string | undefined,
): Promise<string | undefined> {
  if (process.env.PYMTHEG_TEST && !process.env.PYMTHEG_CACHE_HOME)
    return undefined;
  const runtime = runtimeVersion();
  if (root === undefined || runtime === undefined) return undefined;
  const cache = userCacheDirectory();
  if (await insideCheckout(cache, root)) return undefined;
  const key = contentHash(
    JSON.stringify([GO_MODULE_VERSION, runtime, process.versions.v8]),
  ).slice(0, 24);
  // Other builds' folders and interrupted writes go (cache-prune.ts).
  await useAndPrune(join(cache, "go-dependency-files"), key);
  return join(cache, "go-dependency-files", key);
}

/**
 * `read` of one dependency file (null: the file cannot be read as a table
 * input), from `folder` when it holds this name and text, kept there
 * otherwise. A kept entry records the hash of the text it was made from
 * and a digest of its own payload; it is used only when both match, and
 * one that cannot be read or does not match is made again.
 */
export function keptFileRead(
  folder: string | undefined,
  name: string,
  text: string,
  read: () => FileRead | null,
): FileRead | null {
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
      const value = deserialize(kept.payload) as { read?: FileRead | null };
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
