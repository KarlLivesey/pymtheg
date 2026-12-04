// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import type { ContextFile, GraphFile } from "../../types.js";
import type { ProjectGroup } from "./project.js";

/**
 * Decides which configs are only shared bases, from the configs others
 * extend or reference and the configs package scripts and test runners name.
 */
export function sharedBaseRule(
  files: readonly GraphFile[],
  contexts: readonly ContextFile[],
  extended: ReadonlySet<string>,
  referenced: ReadonlySet<string>,
): (group: ProjectGroup) => boolean {
  // A shared base: a config that other configs extend, that names no files
  // of its own (so the compiler's default selects everything below it), and
  // that no tool opens as a project. The editor opens only `tsconfig.json`
  // and `jsconfig.json` files and the projects they reference; `tsc --build`
  // builds only referenced projects; a package script may name it with
  // `-p`. Such a config is never compiled as a project, so it does not
  // compete for a file that a project config also includes.
  // Config files a package script names (`tsc -p tsconfig.check.json`),
  // resolved from the package directory and any `cd` earlier in the script.
  const scriptConfigs = new Set<string>();
  const runnerConfigs = new Set<string>();
  for (const file of contexts) {
    if (posix.basename(file.path) !== "package.json") continue;
    let scripts: unknown;
    try {
      scripts = (
        JSON.parse(file.text.replace(/^\uFEFF/, "")) as { scripts?: unknown }
      ).scripts;
    } catch {
      continue;
    }
    if (!scripts || typeof scripts !== "object") continue;
    for (const script of Object.values(scripts)) {
      if (typeof script !== "string") continue;
      let directory = posix.dirname(file.path);
      for (const command of script.split(/&&|\|\||;/)) {
        const words = command
          .trim()
          .split(/[\s"'=]+/)
          .filter(Boolean);
        if (words[0] === "cd" && words[1]) {
          directory = posix.normalize(posix.join(directory, words[1]));
          continue;
        }
        for (const word of words)
          if (word.endsWith(".json"))
            scriptConfigs.add(posix.normalize(posix.join(directory, word)));
      }
    }
  }
  // Configs a test runner is told to type-check or compile with: Vitest's
  // `typecheck.tsconfig` and ts-jest's `tsconfig`, in a runner config file or
  // a manifest's `jest` block. Only literal paths are read; a runner config
  // whose `tsconfig` setting is not a literal could name any config, so then
  // no config counts as a shared base.
  let runnerUnreadable = false;
  const runnerPath = (directory: string, value: string) =>
    posix.normalize(posix.join(directory, value.replace(/^<rootDir>\//, "")));
  for (const file of files) {
    const name = posix.basename(file.path);
    if (
      !/^(?:vitest|vite|jest)(?:\.[\w-]+)*\.(?:config|workspace|projects)(?:\.[\w-]+)*\.[cm]?[jt]s$/.test(
        name,
      )
    )
      continue;
    const directory = posix.dirname(file.path);
    // The runner resolves the path from its root, which a config may move.
    const moved = [
      ...file.text.matchAll(/\broot(?:Dir)?\b["']?\s*:\s*([^,}\n]*)/g),
    ].some((match) => !/^["'`]\.?\/?["'`]$/.test(match[1]!.trim()));
    for (const match of file.text.matchAll(/\btsconfig\b["']?\s*:\s*(\S)/g)) {
      const quote = match[1]!;
      const rest = file.text.slice(match.index + match[0].length);
      const literal =
        quote === '"' || quote === "'" || quote === "`"
          ? new RegExp(`^([^${quote}\\n$]*)${quote}`).exec(rest)?.[1]
          : undefined;
      if (literal === undefined || moved) runnerUnreadable = true;
      else runnerConfigs.add(runnerPath(directory, literal));
    }
  }
  for (const file of contexts) {
    if (posix.basename(file.path) !== "package.json") continue;
    let jest: unknown;
    try {
      jest = (
        JSON.parse(file.text.replace(/^\uFEFF/, "")) as { jest?: unknown }
      ).jest;
    } catch {
      continue;
    }
    const visit = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object")
        for (const [key, item] of Object.entries(value)) {
          if (key === "tsconfig") {
            if (typeof item === "string")
              runnerConfigs.add(runnerPath(posix.dirname(file.path), item));
            else if (item !== false) runnerUnreadable = true;
          } else visit(item);
        }
    };
    visit(jest);
  }
  const sharedBase = (group: ProjectGroup) => {
    const config = group.config;
    if (
      config === null ||
      runnerUnreadable ||
      group.failure ||
      group.explicitSelection ||
      !extended.has(config) ||
      referenced.has(config) ||
      scriptConfigs.has(config) ||
      runnerConfigs.has(config)
    )
      return false;
    const name = posix.basename(config);
    return name !== "tsconfig.json" && name !== "jsconfig.json";
  };
  return sharedBase;
}
