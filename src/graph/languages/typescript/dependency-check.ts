// SPDX-License-Identifier: MIT
// Packages a JavaScript or TypeScript project declares that are not in its
// node_modules. Each folder with a lockfile is an install root, and so is
// the project root; the lockfile names the package manager. An install
// root's own package.json and its workspace members are checked: a
// declared dependency (normal or dev) is downloaded when node_modules/<name>
// exists in its package's folder or a folder above it, up to the root.
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { DependencyGap } from "../../../project/dependencies.js";
import {
  pnpmSettings,
  record,
  validPackageName,
  workspaceMember,
} from "./workspace.js";

type Manager = { command: string; writes: string };

/** The lockfile each package manager writes, and its install command. */
const LOCKED: [string, Manager][] = [
  ["package-lock.json", { command: "npm ci", writes: "node_modules/" }],
  ["npm-shrinkwrap.json", { command: "npm ci", writes: "node_modules/" }],
  [
    "pnpm-lock.yaml",
    { command: "pnpm install --frozen-lockfile", writes: "node_modules/" },
  ],
  [
    "yarn.lock",
    { command: "yarn install --frozen-lockfile", writes: "node_modules/" },
  ],
  ["bun.lock", { command: "bun install", writes: "node_modules/" }],
  ["bun.lockb", { command: "bun install", writes: "node_modules/" }],
];

/** Without a lockfile: the manager package.json names, else npm. */
const UNLOCKED: Record<string, Manager> = {
  npm: {
    command: "npm install",
    writes: "package-lock.json and node_modules/",
  },
  pnpm: { command: "pnpm install", writes: "pnpm-lock.yaml and node_modules/" },
  yarn: { command: "yarn install", writes: "yarn.lock and node_modules/" },
  bun: { command: "bun install", writes: "bun.lock and node_modules/" },
};

function readJson(root: string, path: string): Record<string, unknown> {
  try {
    return record(JSON.parse(readFileSync(join(root, path), "utf8")));
  } catch {
    return {};
  }
}
function readText(root: string, path: string): string {
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    return "";
  }
}
const inFolder = (folder: string, path: string) =>
  folder === "." || path === folder || path.startsWith(folder + "/");

/** The manager of an install root, or undefined when it keeps no node_modules. */
function manager(
  root: string,
  folder: string,
  files: ReadonlySet<string>,
): Manager | undefined {
  const at = (name: string) => posix.join(folder, name);
  const named = /^(npm|pnpm|yarn|bun)@/.exec(
    String(readJson(root, at("package.json")).packageManager),
  )?.[1];
  const locked = LOCKED.filter(([lock]) => files.has(at(lock)));
  const chosen =
    locked.find(([, m]) => named && m.command.startsWith(named + " ")) ??
    locked[0];
  if (chosen?.[0] === "yarn.lock") {
    // Yarn 2 and later (a lockfile with __metadata) keep no node_modules
    // unless the project sets nodeLinker: node-modules.
    if (/^__metadata:/m.test(readText(root, at("yarn.lock")))) {
      const linker = /^nodeLinker:\s*["']?([\w-]+)/m.exec(
        readText(root, at(".yarnrc.yml")),
      )?.[1];
      return linker === "node-modules"
        ? { command: "yarn install --immutable", writes: "node_modules/" }
        : undefined;
    }
  }
  return chosen?.[1] ?? UNLOCKED[named ?? "npm"];
}

export function nodeGaps(
  root: string,
  paths: readonly string[],
): DependencyGap[] {
  const files = new Set(paths);
  const manifests = paths.filter((p) => posix.basename(p) === "package.json");
  const folders = new Set(
    paths
      .filter((p) => LOCKED.some(([lock]) => posix.basename(p) === lock))
      .map((p) => posix.dirname(p)),
  );
  if (files.has("package.json")) folders.add(".");
  const roots = [...folders].sort();
  const gaps: DependencyGap[] = [];
  for (const folder of roots) {
    const install = manager(root, folder, files);
    if (!install || !files.has(posix.join(folder, "package.json"))) continue;
    // Members: the root's package and its workspaces, never a deeper root's.
    const own = readJson(root, posix.join(folder, "package.json"));
    const pnpm = pnpmSettings(
      readText(root, posix.join(folder, "pnpm-workspace.yaml")),
    );
    const declared = Array.isArray(own.workspaces)
      ? own.workspaces
      : record(own.workspaces).packages;
    const patterns = [
      ...(files.has(posix.join(folder, "pnpm-workspace.yaml"))
        ? (pnpm?.patterns ?? [])
        : []),
      ...(Array.isArray(declared)
        ? declared.filter((p): p is string => typeof p === "string")
        : []),
    ];
    const members = manifests
      .map((path) => posix.dirname(path))
      .filter(
        (dir) =>
          inFolder(folder, dir) &&
          (dir === folder || workspaceMember(folder, patterns, dir)) &&
          !roots.some(
            (other) =>
              other !== folder &&
              inFolder(folder, other) &&
              inFolder(other, dir),
          ),
      );
    const json = members.map((dir) => ({
      dir,
      json: readJson(root, posix.join(dir, "package.json")),
    }));
    const local = new Set(json.map(({ json }) => json.name));
    const missing = new Set<string>();
    let checked = 0;
    for (const { dir, json: manifest } of json)
      for (const [name, spec] of Object.entries({
        ...record(manifest.devDependencies),
        ...record(manifest.dependencies),
      })) {
        if (!validPackageName(name) || local.has(name)) continue;
        if (typeof spec !== "string") continue;
        if (/^(?:workspace|file|link|portal):/.test(spec)) continue;
        checked++;
        let found = false;
        for (let at = dir; ; at = posix.dirname(at)) {
          if (existsSync(join(root, at, "node_modules", name))) {
            found = true;
            break;
          }
          if (at === folder || at === ".") break;
        }
        if (!found) missing.add(name);
      }
    gaps.push({
      language: "typescript",
      directory: folder,
      missing: [...missing].sort(),
      checked,
      command: install.command,
      writes: install.writes,
    });
  }
  return gaps;
}
