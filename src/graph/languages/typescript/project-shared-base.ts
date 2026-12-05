// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import type { ContextFile, GraphFile } from "../../types.js";
import type { ProjectGroup } from "./project.js";

/**
 * Decides which configs are only shared bases, from the configs others
 * extend or reference and the configs package scripts, manifests and code name.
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
  // Any tool may open a config that code or a manifest names: the basename
  // of every literal `.json` path in a checkout source file or a manifest
  // value (scripts are resolved above). Such a config is not a shared base.
  const mentioned = new Set<string>();
  const literal = /["'`]([^"'`\s]*\.json)["'`]/g;
  for (const file of files) {
    if (file.path.endsWith(".json")) continue;
    for (const match of file.text.matchAll(literal))
      mentioned.add(posix.basename(match[1]!));
  }
  for (const file of contexts) {
    if (posix.basename(file.path) !== "package.json") continue;
    let json: unknown;
    try {
      json = JSON.parse(file.text.replace(/^\uFEFF/, ""));
    } catch {
      continue;
    }
    const visit = (value: unknown) => {
      if (typeof value === "string") {
        if (value.endsWith(".json")) mentioned.add(posix.basename(value));
      } else if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object")
        for (const [key, item] of Object.entries(value))
          if (value !== json || key !== "scripts") visit(item);
    };
    visit(json);
  }
  const sharedBase = (group: ProjectGroup) => {
    const config = group.config;
    if (
      config === null ||
      group.failure ||
      group.explicitSelection ||
      !extended.has(config) ||
      referenced.has(config) ||
      scriptConfigs.has(config) ||
      mentioned.has(posix.basename(config))
    )
      return false;
    const name = posix.basename(config);
    return name !== "tsconfig.json" && name !== "jsconfig.json";
  };
  return sharedBase;
}
