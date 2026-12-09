// SPDX-License-Identifier: MIT
// Parsed dependency facts kept between runs. A dependency file's facts depend
// only on its text and on where it sits in its crate, so they are kept under
// the crate's lock checksum and the text's hash, for one module version.
// They live in the user's cache folder like the toolchain's (D22), never in
// the checkout, so nothing found in a working tree is read back as facts.
// Other builds' folders and abandoned writes are pruned (cache-prune.ts).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { threadId } from "node:worker_threads";
import { useAndPrune } from "../../cache-prune.js";
import { contentHash } from "../../identity.js";
import { userCacheDirectory } from "../../../project/local-trust.js";
import { fileFacts, type FileFacts } from "./dependency-facts.js";

/**
 * The folder for one module version's dependency facts, or undefined when
 * there is none to use (a test run without its own cache folder).
 */
export function dependencyFactsFolder(version: string): string | undefined {
  if (process.env.PYMTHEG_TEST && !process.env.PYMTHEG_CACHE_HOME)
    return undefined;
  const key = contentHash(`${version}\u0000${process.versions.v8}`);
  return join(userCacheDirectory(), "rust-dependency-facts", key.slice(0, 24));
}

/**
 * `dependencyFactsFolder`, once its build is stamped as used and the
 * namespace pruned of other builds' folders and abandoned writes
 * (cache-prune.ts): called once per run, not per file.
 */
export async function usedDependencyFactsFolder(
  version: string,
): Promise<string | undefined> {
  const folder = dependencyFactsFolder(version);
  if (folder)
    await useAndPrune(
      dirname(dirname(folder)),
      basename(dirname(folder)),
      basename(folder),
    );
  return folder;
}

/** Where a crate's files sit when their facts are kept. */
export type KeptFactsPlace = { folder: string; checksum: string };

/**
 * `fileFacts` of one dependency file, read from `place` when kept there and
 * kept there otherwise. Without a place, or when the folder cannot be used,
 * the file is parsed as before.
 */
export function keptFileFacts(
  place: KeptFactsPlace | undefined,
  text: string,
  fileModule: string,
  fileDir: string,
  directory: string,
  procMacroCrate: boolean,
): FileFacts {
  const parse = () =>
    fileFacts(text, fileModule, fileDir, directory, procMacroCrate);
  if (!place) return parse();
  const name = contentHash(
    JSON.stringify([
      contentHash(text),
      fileModule,
      fileDir,
      directory,
      procMacroCrate,
    ]),
  );
  const folder = join(place.folder, place.checksum);
  const path = join(folder, name);
  try {
    return deserialize(readFileSync(path)) as FileFacts;
  } catch {
    // Not kept yet, or unreadable: parsed and kept below.
  }
  const facts = parse();
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // Written aside and renamed, so a reader never sees a partial file.
    const temporary = `${path}.${process.pid}.${threadId}.tmp`;
    writeFileSync(temporary, serialize(facts));
    renameSync(temporary, path);
  } catch {
    // The cache is optional: the parsed facts are the answer either way.
  }
  return facts;
}
