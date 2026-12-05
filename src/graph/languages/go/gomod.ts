// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import type { ContextFile } from "../../types.js";
import {
  directoryOf,
  type GoProjectLayout,
  type GoReplacement,
  joinDirectory,
} from "./gomod-layout.js";
import { vendorsByDefault } from "./gomod-versions.js";

export {
  directoryOf,
  importPathOf,
  joinDirectory,
  moduleOf,
  within,
} from "./gomod-layout.js";
export type {
  GoModule,
  GoModuleRoot,
  GoProjectLayout,
  GoReplacement,
  GoWorkspace,
} from "./gomod-layout.js";
export {
  directoryOfImport,
  libraryOrigin,
  STD_ROOTS,
} from "./gomod-imports.js";
export type {
  ImportDestinations,
  ImportProvider,
  LibraryOrigin,
} from "./gomod-imports.js";
export { compareVersions } from "./gomod-versions.js";

const strip = (line: string) => line.replace(/\/\/.*$/, "").trim();
const unquote = (value: string) =>
  /^".*"$|^`.*`$/.test(value) ? value.slice(1, -1) : value;

/** Splits go.mod/go.work text into directives, expanding `verb ( ... )` blocks. */
function directives(text: string): { verb: string; args: string }[] {
  const output: { verb: string; args: string }[] = [];
  let block: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = strip(raw);
    if (!line) continue;
    if (block !== undefined) {
      if (line === ")") block = undefined;
      else output.push({ verb: block, args: line });
      continue;
    }
    const match = /^(\S+)\s*(.*)$/.exec(line)!;
    if (match[2] === "(") block = match[1]!;
    else output.push({ verb: match[1]!, args: match[2]!.trim() });
  }
  return output;
}

/**
 * A directive's operands: whitespace-separated (`=>` is its own), a quoted
 * operand (`"a b"` or a raw string) whole and unquoted.
 */
export function operands(args: string): string[] {
  const out: string[] = [];
  const pattern = /"((?:[^"\\]|\\.)*)"|`([^`]*)`|(=>|(?:[^\s"`=]|=(?!>))+)/g;
  for (const match of args.matchAll(pattern))
    out.push(
      match[1] !== undefined
        ? match[1].replace(/\\(.)/g, "$1")
        : (match[2] ?? match[3]!),
    );
  return out;
}

function replacement(
  directory: string,
  args: string,
): GoReplacement | undefined {
  const parts = operands(args);
  const arrow = parts.indexOf("=>");
  if (arrow < 0) return undefined;
  const fromPath = parts[0] ?? "";
  const version = arrow > 1 ? parts[1] : undefined;
  const toPath = parts[arrow + 1] ?? "";
  if (!fromPath || !toPath) return undefined;
  // A directory path, as Go reads one (modfile.IsDirectoryPath): `.`, `..`,
  // or beginning with `./` or `../` (gopls: `replace golang.org/x/tools => ..`).
  const local =
    toPath === "." ||
    toPath === ".." ||
    toPath.startsWith("./") ||
    toPath.startsWith("../");
  // A module path, or a directory leaving the project: outside (no directory).
  const target = local ? joinDirectory(directory, toPath) : undefined;
  // Any filesystem path, relative or absolute (`/src/x`, `C:\x`): the
  // package may be checkout code, so never a library target (C-14).
  const filesystem =
    local ||
    toPath.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(toPath) ||
    toPath.startsWith("\\");
  return {
    path: fromPath,
    ...(version ? { version } : {}),
    ...(target === undefined ? {} : { directory: target }),
    ...(filesystem ? { filesystem: true as const } : {}),
  };
}

export function readLayout(
  contextFiles: readonly ContextFile[],
): GoProjectLayout {
  const layout: GoProjectLayout = { modules: [], workspaces: [] };
  for (const file of contextFiles) {
    if (file.status !== "clean") continue;
    const directory = directoryOf(file.path);
    const name = posix.basename(file.path);
    const replacements: GoReplacement[] = [];
    const requires = new Map<string, string>();
    const uses: string[] = [];
    let path: string | undefined;
    let go: string | undefined;
    let outside = false;
    for (const { verb, args } of directives(file.text)) {
      if (verb === "module" && name === "go.mod")
        path = unquote(args.split(/\s+/)[0] ?? "") || undefined;
      else if (verb === "go" && name === "go.mod")
        go = args.split(/\s+/)[0] || undefined;
      else if (verb === "require") {
        const [path, version] = args.split(/\s+/);
        if (path && version) requires.set(unquote(path), version);
      } else if (verb === "replace") {
        const item = replacement(directory, args);
        if (item) replacements.push(item);
      } else if (verb === "use" && name === "go.work") {
        const used = operands(args)[0] ?? "";
        // An absolute path (`/src/m`, `C:\m`) is never a checkout
        // directory, whatever it joins to.
        const absolute =
          used.startsWith("/") ||
          used.startsWith("\\") ||
          /^[A-Za-z]:[\\/]/.test(used);
        const target = absolute ? undefined : joinDirectory(directory, used);
        if (target !== undefined) uses.push(target);
        // A module outside the checkout: its requirements are unseen.
        else outside = true;
      }
    }
    if (name === "go.mod" && path !== undefined)
      layout.modules.push({
        directory,
        path,
        replacements,
        requires,
        ...(go === undefined ? {} : { go }),
      });
    if (name === "go.work")
      layout.workspaces.push({
        directory,
        uses,
        replacements,
        ...(outside ? { outside: true as const } : {}),
      });
  }
  // vendor/modules.txt beside a go.mod whose `go` directive turns vendor
  // mode on: `# module version` lines, then that module's package lines.
  for (const file of contextFiles) {
    if (file.status !== "clean" || !file.path.endsWith("vendor/modules.txt"))
      continue;
    const vendor = directoryOf(file.path);
    const module = layout.modules.find(
      (item) =>
        joinDirectory(item.directory, "vendor") === vendor &&
        vendorsByDefault(item.go),
    );
    if (!module) continue;
    const packages = new Map<string, string>();
    let current: string | undefined;
    for (const raw of file.text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith("## ") || !line) continue;
      if (line.startsWith("# ")) current = line.slice(2).split(/\s+/)[0];
      else if (current) packages.set(line, current);
    }
    module.vendored = packages;
  }
  const order = (a: { directory: string }, b: { directory: string }) =>
    b.directory.length - a.directory.length ||
    (a.directory < b.directory ? -1 : a.directory > b.directory ? 1 : 0);
  layout.modules.sort(order);
  layout.workspaces.sort(order);
  return layout;
}
