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
import { userInfo } from "node:os";
import { storageDirectory } from "./local.js";
import type { HistoryWriter, Origin } from "./recorded-history.js";
/** Local writer identity is durable but deliberately outside shared/exported data. */
export function localHistoryWriter(
  root: string,
  options: {
    lookupAuthor?: () => string;
    environment?: { USER?: string; LOGNAME?: string };
  } = {},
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
    [
      "writer.json",
      () =>
        JSON.stringify(newOrigin(options.lookupAuthor, options.environment)),
    ],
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
  return readWriter(directory);
}

/** Use the same receipt sizes as a save without creating a local identity. */
export function previewHistoryWriter(root: string): HistoryWriter {
  const directory = join(storageDirectory(root, "marker"), "local");
  if (existsSync(directory)) {
    if (!lstatSync(directory).isDirectory())
      throw Error("Local identity directory must be real");
    if (existsSync(join(directory, "writer.json")))
      return readWriter(directory);
  }
  return {
    origin: newOrigin(),
    now: () => new Date().toISOString(),
  };
}

function newOrigin(
  lookup = () => userInfo().username,
  environment: { USER?: string; LOGNAME?: string } = process.env,
): Origin {
  return {
    machine: randomUUID(),
    actor: randomUUID(),
    author: defaultAuthor(lookup, environment),
  };
}

function readWriter(directory: string): HistoryWriter {
  const file = join(directory, "writer.json");
  const info = lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4096)
    throw Error("Invalid local writer identity file");
  const origin = JSON.parse(readFileSync(file, "utf8")) as Origin;
  if (!origin || Object.keys(origin).sort().join() !== "actor,author,machine")
    throw Error("Invalid local writer identity");
  return { origin, now: () => new Date().toISOString() };
}

function defaultAuthor(
  lookup: () => string,
  environment: { USER?: string; LOGNAME?: string },
): string {
  try {
    const name = lookup().trim();
    if (name) return name;
  } catch {
    /* UID may have no passwd entry. */
  }
  return (
    environment.USER?.trim() || environment.LOGNAME?.trim() || "Unknown author"
  );
}
