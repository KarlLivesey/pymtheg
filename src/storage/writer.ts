// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  linkSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { storageDirectory } from "./local.js";
import type { HistoryWriter, Origin } from "./recorded-history.js";
/** Who a change is by where Git has no name for whoever works here. */
export const unknownAuthor = "Unknown author";
/** This machine's numbers with `author`, who is asked for at each write. The
 * file keeps the numbers alone: it has an author too, as versions before
 * 0.10.0 read one there, and they put the account's login name in it. That
 * goes into Git with the design, so it is never used. */
export function localHistoryWriter(
  root: string,
  author: string,
): HistoryWriter {
  const directory = join(storageDirectory(root, "marker", true), "local");
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  if (
    !lstatSync(directory).isDirectory() ||
    lstatSync(directory).isSymbolicLink()
  )
    throw Error("Local identity directory must be real");
  // The folder must ignore itself whatever the repository committed there:
  // a committed .gitignore that ignores nothing would expose writer.json.
  const ignore = join(directory, ".gitignore");
  let current: string | null = null;
  try {
    const ignoreInfo = lstatSync(ignore);
    current =
      ignoreInfo.isFile() && !ignoreInfo.isSymbolicLink()
        ? readFileSync(ignore, "utf8")
        : "";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (current !== null && current !== "*\n") {
    const staged = join(directory, randomUUID() + ".tmp");
    writeFileSync(staged, "*\n", { flag: "wx", mode: 0o600 });
    renameSync(staged, ignore);
  }
  const candidates: [string, () => string][] = [
    [".gitignore", () => "*\n"],
    ["writer.json", () => JSON.stringify(newOrigin())],
  ];
  for (const [name, text] of candidates) {
    try {
      lstatSync(join(directory, name));
      continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const staged = join(directory, randomUUID() + ".tmp");
    writeFileSync(staged, text(), { flag: "wx", mode: 0o600 });
    try {
      linkSync(staged, join(directory, name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    } finally {
      unlinkSync(staged);
    }
  }
  return writerOf(readIdentity(directory), author);
}

/** Use the same receipt sizes as a save without creating a local identity. */
export function previewHistoryWriter(
  root: string,
  author: string,
): HistoryWriter {
  const directory = join(storageDirectory(root, "marker"), "local");
  if (existsSync(directory)) {
    if (!lstatSync(directory).isDirectory())
      throw Error("Local identity directory must be real");
    if (existsSync(join(directory, "writer.json")))
      return writerOf(readIdentity(directory), author);
  }
  return writerOf(newOrigin(), author);
}

/** The origin changes were recorded with before 0.10.0, with the login name;
 * null where this machine never had one. */
export function originWithLoginName(root: string): Origin | null {
  const directory = join(storageDirectory(root, "marker"), "local");
  if (!existsSync(join(directory, "writer.json"))) return null;
  const { machine, actor, author } = readIdentity(directory);
  return author === unknownAuthor ? null : { machine, actor, author };
}

const writerOf = (
  { machine, actor }: Origin,
  author: string,
): HistoryWriter => ({
  origin: { machine, actor, author },
  now: () => new Date().toISOString(),
});

const newOrigin = (): Origin => ({
  machine: randomUUID(),
  actor: randomUUID(),
  author: unknownAuthor,
});

function readIdentity(directory: string): Origin {
  const file = join(directory, "writer.json");
  const info = lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4096)
    throw Error("Invalid local writer identity file");
  const origin = JSON.parse(readFileSync(file, "utf8")) as Origin;
  if (!origin || Object.keys(origin).sort().join() !== "actor,author,machine")
    throw Error("Invalid local writer identity");
  return origin;
}
