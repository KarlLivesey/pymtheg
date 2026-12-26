// SPDX-License-Identifier: MIT
// Studio's project files: path confinement to the project root, bounded
// source reads, the source inventory, and saves serialised one at a time.
import { existsSync } from "node:fs";
import { realpath, readdir, readFile, stat, mkdir } from "node:fs/promises";
import { relative, resolve, sep, extname, dirname } from "node:path";
import { storagePath } from "../storage/local.js";
import { readSourceBytes, SourceReadError } from "../shared/source-read.js";
import { sourceIncluded } from "../language/source-selection.js";
import {
  sourceDirectoryExcluded,
  directoryMayContainSource,
} from "../shared/source-policy.js";
import { decodeUtf8 } from "../shared/text.js";
import { sourceFileByteLimit } from "../language/project.js";
import { hash, identity, json } from "../shared/identity.js";
import { atomicWrite, fileStamp } from "../reporting/publish.js";
import { scenario } from "../shared/config.js";
import { loadConfig } from "../project/config.js";
import { StudioError } from "./errors.js";
import type { StudioEvent, StudioFile } from "./protocol.js";

const isMissing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

/** What project files borrow from the Studio service that owns them. */
export interface ProjectFilesHost {
  /** Draft paths that the inventory lists first and always loads. */
  recoveryDrafts(): readonly { path: string }[];
  emit(event: StudioEvent): void;
}
export interface ProjectFiles {
  saveQueue: Promise<unknown>;
  readonly root: string;
  readonly host: ProjectFilesHost;
}
export function createProjectFiles(
  root: string,
  host: ProjectFilesHost,
): ProjectFiles {
  return {
    saveQueue: Promise.resolve(),
    root,
    host,
  };
}
/** Runs one save after the earlier ones; a failed save does not block later saves. */
export function serialize<T>(
  project: ProjectFiles,
  work: () => Promise<T>,
): Promise<T> {
  const task = project.saveQueue.then(work);
  project.saveQueue = task.catch(() => {});
  return task;
}

/** Settles once the saves queued so far have finished. */
export function drained(project: ProjectFiles): Promise<unknown> {
  return project.saveQueue;
}

const notFound = (name: string, seen: number) =>
  new StudioError(
    404,
    `File not found: “${name}”. Paths are relative to the project root.`,
    { goneAt: seen },
  );

let lastSeen = 0;
/** No two are alike, so that a write and the read after it have an order. */
const seenNow = () =>
  (lastSeen = Math.max(
    performance.timeOrigin + performance.now(),
    lastSeen + 0.001,
  ));

export async function resolvePath(
  project: ProjectFiles,
  name: string,
  allowNew: boolean | "buffer" = false,
): Promise<string> {
  if (!name || name.includes("\0") || name.includes("\\"))
    throw new StudioError(400, "Invalid project path");
  const requested = resolve(project.root, name);
  const relativePath = relative(project.root, requested);
  if (relativePath === ".." || relativePath.startsWith(".." + sep))
    throw new StudioError(
      403,
      `Path outside project root: “${name}”. Use a path relative to the project root, such as “design/app.pym”.`,
    );
  let canonical: string;
  const seen = seenNow();
  try {
    canonical = await realpath(requested);
  } catch {
    if (!allowNew) throw notFound(name, seen);
    let parent = dirname(requested);
    const missing = [requested.split(sep).at(-1)!];
    for (;;) {
      try {
        canonical = resolve(await realpath(parent), ...missing);
        break;
      } catch (error) {
        if (
          allowNew &&
          (error as NodeJS.ErrnoException).code === "ENOENT" &&
          parent !== dirname(parent)
        ) {
          missing.unshift(parent.split(sep).at(-1)!);
          parent = dirname(parent);
          continue;
        }
        throw new StudioError(
          400,
          `Folder “${relative(project.root, dirname(requested)) || "."}” does not exist. Choose an existing folder.`,
        );
      }
    }
  }
  const child = relative(project.root, canonical);
  if (
    child === ".." ||
    child.startsWith(".." + sep) ||
    resolve(canonical) === project.root
  )
    throw new StudioError(
      403,
      `Path outside project root: “${name}”. Use a path relative to the project root, such as “design/app.pym”.`,
    );
  if (extname(canonical) !== identity.extension)
    throw new StudioError(400, "Only specification source files are allowed");
  return canonical;
}

export async function sourceFile(
  project: ProjectFiles,
  name: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<StudioFile> {
  const path = await resolvePath(project, name);
  const seen = seenNow();
  // Before the text: written in between, it counts as another writing.
  const status = await stat(path, { bigint: true }).catch((error: unknown) => {
    throw isMissing(error) ? notFound(name, seen) : error;
  });
  if (status.size > sourceFileByteLimit)
    throw new StudioError(
      413,
      "Source exceeds 2 MiB; split the file before checking it",
    );
  let bytes: Buffer;
  try {
    bytes = await readSourceBytes(path, signal);
  } catch (error) {
    if (error instanceof SourceReadError)
      throw new StudioError(
        error.kind === "too-large" ? 413 : 400,
        error.message,
      );
    throw isMissing(error) ? notFound(name, seen) : error;
  }
  const text = decodeUtf8(bytes, name);
  return {
    path: relative(project.root, path),
    text,
    hash: hash(text),
    loaded: true,
    seen,
    stamp: fileStamp(status),
  };
}

export async function inventory(
  project: ProjectFiles,
  preferred?: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const filesSeen = seenNow();
  const { config } = await loadConfig(project.root);
  const paths: string[] = [],
    warnings: string[] = [];
  const directories = [project.root];
  let complete = true;
  for (
    let index = 0;
    index < directories.length && paths.length < 10000;
    index++
  ) {
    signal?.throwIfAborted();
    const dir = directories[index]!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (dir === project.root) throw error;
      complete = false;
      warnings.push(
        `${relative(project.root, dir)}: directory could not be listed; files within it are unavailable.`,
      );
      continue;
    }
    for (const entry of entries.sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      if (paths.length >= 10000) break;
      if (sourceDirectoryExcluded(entry.name, config.sources)) continue;
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          directoryMayContainSource(
            relative(project.root, path),
            config.sources,
          )
        )
          directories.push(path);
      } else if (
        entry.isFile() &&
        extname(path) === identity.extension &&
        sourceIncluded(relative(project.root, path), config.sources)
      )
        paths.push(path);
    }
  }
  if (paths.length >= 10000) {
    complete = false;
    warnings.push(
      "Showing at most 10,000 source files. Narrow sources.include/exclude in .pymtheg/settings.json to browse a smaller source set.",
    );
  }
  const chosen = preferred ? resolve(project.root, preferred) : undefined;
  const forced = new Set([
    ...(chosen ? [chosen] : []),
    ...project.host.recoveryDrafts().map((d) => resolve(project.root, d.path)),
  ]);
  if (chosen && !paths.includes(chosen) && existsSync(chosen))
    paths.unshift(chosen);
  paths.sort((a, b) =>
    forced.has(a) !== forced.has(b)
      ? forced.has(a)
        ? -1
        : 1
      : a < b
        ? -1
        : a > b
          ? 1
          : 0,
  );
  const listed: StudioFile[] = [];
  let bytes = 0,
    lazy = false;
  const preloadLimit = 8 * 1024 * 1024;
  const batchSize = 8;
  for (let start = 0; start < paths.length; start += batchSize) {
    signal?.throwIfAborted();
    const batch = paths.slice(start, start + batchSize);
    const seen = seenNow();
    const sizes = await Promise.allSettled(
      batch.map((path) => stat(path, { bigint: true })),
    );
    signal?.throwIfAborted();
    // Reserve space in priority order. Only successful reads count towards
    // the final limit, so a failed read can leave room for a later file.
    let reserved = bytes;
    const reads = await Promise.allSettled(
      batch.map(async (path, i) => {
        const info = sizes[i]!;
        if (info.status === "rejected") return;
        const size = Number(info.value.size);
        if (
          size > sourceFileByteLimit ||
          (reserved + size > preloadLimit && !forced.has(path))
        )
          return;
        reserved += size;
        return sourceFile(project, relative(project.root, path), signal);
      }),
    );
    for (const [i, path] of batch.entries()) {
      signal?.throwIfAborted();
      const name = relative(project.root, path);
      try {
        const info = sizes[i]!;
        if (info.status === "rejected") throw info.reason;
        const size = Number(info.value.size);
        if (size > sourceFileByteLimit) {
          complete = false;
          warnings.push(name + ": exceeds the 2 MiB per-file limit");
          continue;
        }
        if (bytes + size > preloadLimit && !forced.has(path)) {
          listed.push({
            path: name,
            text: "",
            hash: "",
            loaded: false,
            seen,
            stamp: fileStamp(info.value),
          });
          lazy = true;
          continue;
        }
        const read = reads[i]!;
        if (read.status === "rejected") throw read.reason;
        const file = read.value ?? (await sourceFile(project, name, signal));
        bytes += Buffer.byteLength(file.text);
        listed.push(file);
      } catch (error) {
        signal?.throwIfAborted();
        complete = false;
        warnings.push(
          name +
            ": could not be loaded (" +
            (error instanceof Error ? error.message : String(error)) +
            ")",
        );
      }
    }
  }
  if (lazy)
    warnings.push(
      "Only 8 MiB of source text is preloaded. Other listed files load when opened.",
    );
  listed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files: listed, filesSeen, warnings, complete };
}

export async function save(
  project: ProjectFiles,
  name: string,
  text: string,
  expectedHash: string | null,
): Promise<StudioFile> {
  if (Buffer.byteLength(text) > 2 * 1024 * 1024)
    throw new StudioError(413, "Source exceeds 2 MiB");
  const path = await resolvePath(project, name, true);
  const policy = (await loadConfig(project.root)).config.sources;
  const excluded = relative(project.root, path)
    .split(sep)
    .find((part) => sourceDirectoryExcluded(part, policy));
  if (excluded)
    throw new StudioError(
      400,
      `Folder “${excluded}” is excluded from this workspace. Choose another location.`,
    );
  if (!sourceIncluded(relative(project.root, path), policy))
    throw new StudioError(
      400,
      "This path is outside sources.include/exclude in .pymtheg/settings.json. Choose an included location or update that configuration.",
    );
  let output: StudioFile | undefined;
  await serialize(project, async () => {
    let current: string | null = null;
    const seen = seenNow();
    try {
      current = hash(await readFile(path, "utf8"));
    } catch (e) {
      if (!isMissing(e)) throw e;
    }
    if (current !== expectedHash)
      throw new StudioError(
        409,
        expectedHash === null
          ? `${name} already exists. Choose another name.`
          : current === null
            ? "File was deleted on disk. Recreate it explicitly or save a separate copy; your buffer is preserved."
            : "File changed on disk. Reload or save a separate copy; your buffer is preserved.",
        current === null
          ? { goneAt: seen }
          : expectedHash === null
            ? {}
            : { conflict: "source-file" },
      );
    if ((await resolvePath(project, name, true)) !== path)
      throw new StudioError(
        409,
        "The source location changed; reopen its current folder before saving.",
      );
    await mkdir(dirname(path), { recursive: true });
    if ((await resolvePath(project, name, true)) !== path)
      throw new StudioError(409, "The source location changed before saving.");
    const stamp = await atomicWrite(path, text);
    output = {
      path: relative(project.root, path),
      text,
      hash: hash(text),
      seen: seenNow(),
      stamp,
    };
    project.host.emit({ kind: "saved", file: output });
  });
  return output!;
}

export async function saveScenario(
  project: ProjectFiles,
  name: string,
  value: unknown,
  expectedHash: string | null,
) {
  if (!name.trim() || name.length > 80)
    throw new StudioError(400, "Choose a scenario name of 1–80 characters");
  const selected = scenario(value);
  await resolvePath(project, selected.file);
  let output: Awaited<ReturnType<typeof loadConfig>> | undefined;
  await serialize(project, async () => {
    const current = await loadConfig(project.root);
    if (current.hash !== expectedHash)
      throw new StudioError(
        409,
        "Project scenarios changed on disk. Reload the project before saving; the form is preserved.",
      );
    const config = {
      ...current.config,
      scenarios: { ...current.config.scenarios, [name.trim()]: selected },
    };
    const text = json(config);
    await atomicWrite(storagePath(project.root, "settings", true), text);
    output = { config, hash: hash(text) };
  });
  return output!;
}
