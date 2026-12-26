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
  chooseFiles,
  countedFiles,
  digestOf,
  walkCheckout,
  type Choice,
  type CountedFiles,
  type KeptList,
} from "./toolchain-counted-files.js";
import { namedIn, stateNow, type Named } from "./toolchain-named-files.js";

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
/** What was worked out last, `of` what it rests on. */
async function keptAs<T>(workDir: string, name: string, of: string) {
  try {
    const kept = JSON.parse(await readFile(join(workDir, name), "utf8")) as {
      of: string;
      value: T;
    };
    return kept.of === of ? kept.value : undefined;
  } catch {
    return undefined;
  }
}

/** What the source names, kept beside the runs: a check whether they hold has
 * the texts' digests only. */
async function namedBy(
  root: string,
  workDir: string,
  sources: readonly CapturedSource[],
  contexts: readonly { path: string; text?: string | undefined }[],
  of: string,
): Promise<Named> {
  const kept = await keptAs<Named>(workDir, "named.json", of);
  if (kept) return kept;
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
  const value = namedIn(texts, contexts);
  await keep(workDir, "named.json", { of, value }).catch(() => {});
  return value;
}

/** What a run of the whole checkout has of it. Which files is worked out anew
 * only when a file came, went or is ignored, or one has changed that says so:
 * else each is only asked for its state. */
export async function countedNow(
  root: string,
  workDir: string,
  sources: readonly CapturedSource[],
  contexts: readonly { path: string; text?: string | undefined }[],
  list: KeptList,
  signal?: AbortSignal,
): Promise<Counted> {
  const texts = hashParts(
    NAMES_VERSION,
    ...sources.map(({ path, hash }) => `${path}\0${hash}`).sort(),
    ...contexts.map(({ path, text }) => `${path}\0${text}`).sort(),
  );
  const walked = await walkCheckout(root, signal);
  const of = hashParts(
    texts,
    JSON.stringify([list.declared, !!list.wide, walked.folders]),
    JSON.stringify([...walked.links]),
    ...walked.files.map(({ path, ignored }) => (ignored ? `${path}\0` : path)),
  );
  const captured = new Map(
    [...sources, ...contexts].map(({ path }) => [path, ""]),
  );
  let choice = await keptAs<Choice>(workDir, "chosen.json", of);
  if (
    !choice?.read.every(([path, state]) => stateNow(join(root, path)) === state)
  ) {
    const named = await namedBy(root, workDir, sources, contexts, texts);
    choice = await chooseFiles(walked, { named, list, captured, contexts });
    await keep(workDir, "chosen.json", { of, value: choice }).catch(() => {});
  }
  const files = await countedFiles(walked, choice, { captured }, signal);
  return { files, digest: digestOf(files) };
}
