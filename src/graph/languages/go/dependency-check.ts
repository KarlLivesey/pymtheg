// SPDX-License-Identifier: MIT
// Modules a Go module requires directly that are not in Go's module cache.
// Each go.mod is a root (none under testdata/ or vendor/, which Go ignores,
// and none whose requirements are vendored). A requirement is downloaded
// when <module cache>/<escaped path>@<version> exists; a replacement by a
// local folder needs nothing, one by another module is checked instead.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, posix } from "node:path";
import type { DependencyGap } from "../../../project/dependencies.js";

/** Go's module cache: GOMODCACHE, else the first GOPATH's pkg/mod. */
export function goModuleCache(env: NodeJS.ProcessEnv): string {
  if (env.GOMODCACHE && isAbsolute(env.GOMODCACHE)) return env.GOMODCACHE;
  const gopath =
    (env.GOPATH ?? "").split(delimiter).find((p) => isAbsolute(p)) ??
    join(env.HOME || homedir(), "go");
  return join(gopath, "pkg", "mod");
}

/** Go's case encoding for cache paths: each capital becomes !lower. */
const escape = (path: string) =>
  path.replace(/[A-Z]/g, (c) => "!" + c.toLowerCase());

type Requirement = { path: string; version: string };

/** Direct requirements, and replacements, of one go.mod. */
export function readGoMod(text: string): {
  requires: Requirement[];
  replaces: Map<string, Requirement | "local">;
} {
  const requires: Requirement[] = [];
  const replaces = new Map<string, Requirement | "local">();
  let block: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const comment = raw.indexOf("//");
    const indirect = comment >= 0 && /\bindirect\b/.test(raw.slice(comment));
    const line = (comment >= 0 ? raw.slice(0, comment) : raw).trim();
    if (!line) continue;
    if (block) {
      if (line === ")") block = undefined;
      else take(block, line, indirect);
      continue;
    }
    const open = /^(require|replace)\s*\($/.exec(line);
    if (open) block = open[1];
    else {
      const single = /^(require|replace)\s+(.+)$/.exec(line);
      if (single) take(single[1]!, single[2]!, indirect);
    }
  }
  function take(kind: string, body: string, indirect: boolean) {
    const words = body.split(/\s+/).map((w) => w.replace(/^"|"$/g, ""));
    if (kind === "require") {
      if (!indirect && words.length >= 2)
        requires.push({ path: words[0]!, version: words[1]! });
      return;
    }
    const arrow = words.indexOf("=>");
    if (arrow < 1) return;
    const [target, version] = words.slice(arrow + 1);
    if (!target) return;
    replaces.set(
      words[0]!,
      /^\.{1,2}(?:\/|$)|^\//.test(target) || !version
        ? "local"
        : { path: target, version },
    );
  }
  return { requires, replaces };
}

/** Direct requirements of a go.mod not in the cache: name and `path@version` to fetch. */
export function missingModules(
  text: string,
  cache: string,
): { requires: Requirement[]; absent: { name: string; target: string }[] } {
  const { requires, replaces } = readGoMod(text);
  const absent: { name: string; target: string }[] = [];
  for (const requirement of requires) {
    const replaced = replaces.get(requirement.path);
    if (replaced === "local") continue;
    const { path: module, version } = replaced ?? requirement;
    if (!existsSync(join(cache, `${escape(module)}@${escape(version)}`)))
      absent.push({ name: requirement.path, target: `${module}@${version}` });
  }
  return { requires, absent };
}

export function goGaps(
  root: string,
  paths: readonly string[],
): DependencyGap[] {
  const files = new Set(paths);
  const cache = goModuleCache(process.env);
  const gaps: DependencyGap[] = [];
  for (const path of paths) {
    if (posix.basename(path) !== "go.mod") continue;
    if (
      path.split("/").some((part) => part === "testdata" || part === "vendor")
    )
      continue;
    const folder = posix.dirname(path);
    if (files.has(posix.join(folder, "vendor", "modules.txt"))) continue;
    let text: string;
    try {
      text = readFileSync(join(root, path), "utf8");
    } catch {
      continue;
    }
    const { requires, absent } = missingModules(text, cache);
    const missing = absent.map(({ name }) => name);
    gaps.push({
      language: "go",
      directory: folder,
      missing: missing.sort(),
      checked: requires.length,
      command: "go mod download",
      writes: "Go's module cache (and any missing go.sum lines)",
      tempCopy: `Go's module cache (${cache})`,
    });
  }
  return gaps;
}
