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
import { atomicWrite } from "../reporting/publish.js";
import { scenario } from "../shared/config.js";
import { loadConfig } from "../project/config.js";
import { StudioError } from "./errors.js";
import type { StudioEvent, StudioFile } from "./protocol.js";

/** What project files borrow from the Studio service that owns them. */
export interface ProjectFilesHost {
  /** Draft paths that the inventory lists first and always loads. */
  recoveryDrafts(): readonly { path: string }[];
  emit(event: StudioEvent): void;
}

export class ProjectFiles {
  private saveQueue: Promise<unknown> = Promise.resolve();
  constructor(
    readonly root: string,
    private readonly host: ProjectFilesHost,
  ) {}
  /** Runs one save after the earlier ones; a failed save does not block later saves. */
  serialize<T>(work: () => Promise<T>): Promise<T> {
    const task = this.saveQueue.then(work);
    this.saveQueue = task.catch(() => {});
    return task;
  }
  /** Settles once the saves queued so far have finished. */
  drained(): Promise<unknown> {
    return this.saveQueue;
  }
  async path(
    name: string,
    allowNew: boolean | "buffer" = false,
  ): Promise<string> {
    if (!name || name.includes("\0") || name.includes("\\"))
      throw new StudioError(400, "Invalid project path");
    const requested = resolve(this.root, name);
    const relativePath = relative(this.root, requested);
    if (relativePath === ".." || relativePath.startsWith(".." + sep))
      throw new StudioError(403, "Path outside project root");
    let canonical: string;
    try {
      canonical = await realpath(requested);
    } catch {
      if (!allowNew) throw new StudioError(404, "File not found");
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
            `Folder “${relative(this.root, dirname(requested)) || "."}” does not exist. Choose an existing folder.`,
          );
        }
      }
    }
    const child = relative(this.root, canonical);
    if (
      child === ".." ||
      child.startsWith(".." + sep) ||
      resolve(canonical) === this.root
    )
      throw new StudioError(403, "Path outside project root");
    if (extname(canonical) !== identity.extension)
      throw new StudioError(400, "Only specification source files are allowed");
    return canonical;
  }
  async sourceFile(
    name: string,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<StudioFile> {
    const path = await this.path(name);
    if ((await stat(path)).size > sourceFileByteLimit)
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
      throw error;
    }
    const text = decodeUtf8(bytes, name);
    return {
      path: relative(this.root, path),
      text,
      hash: hash(text),
      loaded: true,
    };
  }
  async inventory(preferred?: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { config } = await loadConfig(this.root);
    const paths: string[] = [],
      warnings: string[] = [];
    const directories = [this.root];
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
        if (dir === this.root) throw error;
        complete = false;
        warnings.push(
          `${relative(this.root, dir)}: directory could not be listed; files within it are unavailable.`,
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
            directoryMayContainSource(relative(this.root, path), config.sources)
          )
            directories.push(path);
        } else if (
          entry.isFile() &&
          extname(path) === identity.extension &&
          sourceIncluded(relative(this.root, path), config.sources)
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
    const chosen = preferred ? resolve(this.root, preferred) : undefined;
    const forced = new Set([
      ...(chosen ? [chosen] : []),
      ...this.host.recoveryDrafts().map((d) => resolve(this.root, d.path)),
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
    const files: StudioFile[] = [];
    let bytes = 0,
      lazy = false;
    for (const path of paths) {
      signal?.throwIfAborted();
      const name = relative(this.root, path);
      try {
        const size = (await stat(path)).size;
        if (size > 2 * 1024 * 1024) {
          complete = false;
          warnings.push(name + ": exceeds the 2 MiB per-file limit");
          continue;
        }
        if (bytes + size > 8 * 1024 * 1024 && !forced.has(path)) {
          files.push({ path: name, text: "", hash: "", loaded: false });
          lazy = true;
          continue;
        }
        const file = await this.sourceFile(name, signal);
        bytes += Buffer.byteLength(file.text);
        files.push(file);
      } catch (error) {
        complete = false;
        warnings.push(
          name +
            ": could not be loaded (" +
            (error instanceof Error ? error.message : String(error)) +
            ")",
        );
      }
    }
    if (lazy)
      warnings.push(
        "Only 8 MiB of source text is preloaded. Other listed files load when opened.",
      );
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { files, warnings, complete };
  }
  async save(
    name: string,
    text: string,
    expectedHash: string | null,
  ): Promise<StudioFile> {
    if (Buffer.byteLength(text) > 2 * 1024 * 1024)
      throw new StudioError(413, "Source exceeds 2 MiB");
    const path = await this.path(name, true);
    const policy = (await loadConfig(this.root)).config.sources;
    const excluded = relative(this.root, path)
      .split(sep)
      .find((part) => sourceDirectoryExcluded(part, policy));
    if (excluded)
      throw new StudioError(
        400,
        `Folder “${excluded}” is excluded from this workspace. Choose another location.`,
      );
    if (!sourceIncluded(relative(this.root, path), policy))
      throw new StudioError(
        400,
        "This path is outside sources.include/exclude in .pymtheg/settings.json. Choose an included location or update that configuration.",
      );
    let output: StudioFile | undefined;
    await this.serialize(async () => {
      let current: string | null = null;
      try {
        current = hash(await readFile(path, "utf8"));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      if (current !== expectedHash)
        throw new StudioError(
          409,
          expectedHash === null
            ? `${name} already exists. Choose another name.`
            : current === null
              ? "File was deleted on disk. Recreate it explicitly or save a separate copy; your buffer is preserved."
              : "File changed on disk. Reload or save a separate copy; your buffer is preserved.",
        );
      if ((await this.path(name, true)) !== path)
        throw new StudioError(
          409,
          "The source location changed; reopen its current folder before saving.",
        );
      await mkdir(dirname(path), { recursive: true });
      if ((await this.path(name, true)) !== path)
        throw new StudioError(
          409,
          "The source location changed before saving.",
        );
      await atomicWrite(path, text);
      output = { path: relative(this.root, path), text, hash: hash(text) };
      this.host.emit({ kind: "saved", file: output });
    });
    return output!;
  }
  async saveScenario(
    name: string,
    value: unknown,
    expectedHash: string | null,
  ) {
    if (!name.trim() || name.length > 80)
      throw new StudioError(400, "Choose a scenario name of 1–80 characters");
    const selected = scenario(value);
    await this.path(selected.file);
    let output: Awaited<ReturnType<typeof loadConfig>> | undefined;
    await this.serialize(async () => {
      const current = await loadConfig(this.root);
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
      await atomicWrite(storagePath(this.root, "settings", true), text);
      output = { config, hash: hash(text) };
    });
    return output!;
  }
}
