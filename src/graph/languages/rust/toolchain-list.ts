// SPDX-License-Identifier: MIT
/**
 * The list of files a run has (toolchain-counted-files.ts), for the state of
 * the checkout now, and what earlier runs taught about it: no rule knows all
 * that a build reads, so a run in which something fails is made once more with
 * more files (toolchain-route.ts).
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contentHash } from "../../identity.js";
import { hashParts } from "../../../shared/identity.js";
import {
  countedFiles,
  digestOf,
  walkCheckout,
  type CountedFiles,
  type KeptList,
} from "./toolchain-counted-files.js";
import { namedIn, type Named } from "./toolchain-named-files.js";

/** Bumped when other things are named in the same source. */
const NAMES_VERSION = "names-1";

export interface Counted {
  files: CountedFiles;
  digest: string;
}

/** Written whole, for a reader at the same time. */
async function keep(workDir: string, name: string, value: unknown) {
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const written = join(workDir, `${name}.${randomUUID()}.tmp`);
  await writeFile(written, JSON.stringify(value), { mode: 0o600 });
  await rename(written, join(workDir, name));
}
const LIST = "list.json";
export async function keptList(workDir: string): Promise<KeptList> {
  try {
    return JSON.parse(await readFile(join(workDir, LIST), "utf8")) as KeptList;
  } catch {
    return { declared: [] };
  }
}
export const keepList = (workDir: string, list: KeptList) =>
  keep(workDir, LIST, list);

export interface CapturedSource {
  path: string;
  hash: string;
  text?: string;
}
/** What the source names, kept beside the runs: a check whether they hold has
 * the texts' digests only. */
async function namedBy(
  root: string,
  workDir: string,
  sources: readonly CapturedSource[],
  contexts: readonly { path: string; text?: string | undefined }[],
): Promise<Named> {
  const of = hashParts(
    NAMES_VERSION,
    ...sources.map(({ path, hash }) => `${path}\0${hash}`).sort(),
    ...contexts.map(({ path, text }) => `${path}\0${text}`).sort(),
  );
  const name = "named.json";
  try {
    const kept = JSON.parse(await readFile(join(workDir, name), "utf8")) as {
      of: string;
      named: Named;
    };
    if (kept.of === of) return kept.named;
  } catch {
    // None yet.
  }
  const texts: { path: string; text: string }[] = [];
  for (const { path, hash, text } of sources) {
    if (text !== undefined) texts.push({ path, text });
    else {
      const bytes = await readFile(join(root, path));
      if (contentHash(bytes) !== hash)
        throw Error(`${path} changed while the Rust key was made`);
      texts.push({ path, text: bytes.toString("utf8") });
    }
  }
  const named = namedIn(texts, contexts);
  await keep(workDir, name, { of, named }).catch(() => {});
  return named;
}

/** What a run of the whole checkout has of it. */
export async function countedNow(
  root: string,
  workDir: string,
  sources: readonly CapturedSource[],
  contexts: readonly { path: string; text?: string | undefined }[],
  list: KeptList,
  signal?: AbortSignal,
): Promise<Counted> {
  const named = await namedBy(root, workDir, sources, contexts);
  const files = await countedFiles(
    await walkCheckout(root, signal),
    {
      named,
      list,
      // Their texts are in the key as they are.
      captured: new Map(
        [...sources, ...contexts].map(({ path }) => [path, ""]),
      ),
      contexts,
    },
    signal,
  );
  return { files, digest: digestOf(files) };
}
