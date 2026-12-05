// SPDX-License-Identifier: MIT
// The packages a project's manifests declare that are not installed on disk.

import { lstat, readFile, readlink, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Review round 3 of C-42: whether the install is complete. For the root and
 * every workspace, every package its manifest declares in `dependencies` and
 * `devDependencies` (the direct dependencies its lockfile lists for it) must
 * resolve on disk from that workspace's directory, as Node resolves a
 * package: its own `node_modules`, then each parent's up to the root.
 * Optional and peer dependencies may be absent. Returns the missing ones.
 */
export async function missingPackages(root) {
  const read = async (path) => {
    try {
      return await readFile(join(root, path), "utf8");
    } catch {
      return undefined;
    }
  };
  const manifest = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };
  const rootManifest = manifest(await read("package.json")) ?? {};
  // Workspace patterns: package.json `workspaces` (npm, yarn, bun) and
  // pnpm-workspace.yaml `packages`.
  const declared = Array.isArray(rootManifest.workspaces)
    ? rootManifest.workspaces
    : rootManifest.workspaces?.packages ?? [];
  const yaml = (await read("pnpm-workspace.yaml")) ?? "";
  const listed = workspacePatterns(yaml);
  // Equivalent spellings (`./packages/*`, `packages//*/`) compare equal;
  // a pattern that leaves the root is ignored.
  const normalize = (pattern) => {
    const parts = [];
    for (const part of pattern.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") return undefined;
      parts.push(part);
    }
    return parts.join("/");
  };
  const all = [...declared, ...listed].filter((pattern) => typeof pattern === "string");
  const patterns = all.filter((pattern) => !pattern.startsWith("!")).map(normalize)
    .filter((pattern) => pattern !== undefined);
  const excluded = all.filter((pattern) => pattern.startsWith("!")).map((pattern) => normalize(pattern.slice(1)))
    .filter((pattern) => pattern !== undefined);
  const { readdir } = await import("node:fs/promises");
  const directories = async (path) => {
    try {
      return (await readdir(join(root, path), { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
        .map((entry) => (path ? `${path}/${entry.name}` : entry.name));
    } catch {
      return [];
    }
  };
  const expand = async (pattern) => {
    let found = [""];
    for (const part of pattern ? pattern.split("/") : []) {
      const next = [];
      for (const base of found)
        if (part === "*") next.push(...(await directories(base)));
        else if (part.includes("*") && part !== "**") {
          // A wildcard inside a segment, as in TanStack Query's `!examples/vue/2*`.
          const match = new RegExp(`^${part.split("*").map((text) =>
            text.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
          next.push(...(await directories(base)).filter((path) => match.test(path.slice(path.lastIndexOf("/") + 1))));
        } else if (part === "**") {
          const every = [base];
          for (let i = 0; i < every.length; i++)
            every.push(...(await directories(every[i])));
          next.push(...every);
        } else next.push(base ? `${base}/${part}` : part);
      found = next;
    }
    return found;
  };
  const workspaces = new Set([""]);
  const skip = new Set();
  for (const pattern of excluded)
    for (const path of await expand(pattern)) skip.add(path);
  for (const pattern of patterns)
    for (const path of await expand(pattern))
      if (!skip.has(path) && (await read(`${path}/package.json`)) !== undefined)
        workspaces.add(path);
  const manifests = new Map();
  const named = new Map();
  for (const workspace of workspaces) {
    const own = manifest(await read(`${workspace ? `${workspace}/` : ""}package.json`)) ?? {};
    manifests.set(workspace, own);
    if (typeof own.name === "string") named.set(own.name, workspace);
  }
  const top = resolve(root);
  const topReal = await realpath(top);
  const within = (base, path) => {
    const inside = relative(base, path);
    return inside === "" || (inside !== ".." && !inside.startsWith("../") && !isAbsolute(inside));
  };
  const exists = (path) => lstat(path).then(() => true, (error) =>
    error.code === "ENOENT" ? false : Promise.reject(error));
  // pnpm links a workspace dependency to the package's publish directory,
  // which only the project's build creates: Material UI's
  // `packages/mui-material/build` (`publishConfig.directory`) and Drizzle's
  // `drizzle-orm/dist` (`workspace:./drizzle-orm/dist`, and
  // `link:../drizzle-orm/dist` in its integrations). Such a link counts as
  // installed only when its target is missing, lies strictly inside the
  // same-named workspace, and is exactly that workspace's declared
  // `publishConfig.directory` or the path the dependency itself declares
  // (`workspace:` with an explicit `./` or `../` path, or `link:`).
  //
  // The declared path may come from the dependent workspace or from the
  // workspace whose `node_modules` holds the link (`level`). Node skips a
  // dangling link and looks further up: Drizzle's drizzle-kit declares
  // `workspace:./drizzle-orm/dist`, which pnpm resolves under drizzle-kit,
  // and drizzle-kit then resolves through the root's link, which the root
  // declares with the same text.
  const explicitPath = (owner, specifier) => {
    const path = typeof specifier === "string" &&
      (/^workspace:(\.\.?\/.*)$/.exec(specifier) ?? /^link:([^/].*)$/.exec(specifier));
    return path ? resolve(top, owner, path[1]) : undefined;
  };
  const unbuilt = async (entry, target, name, workspace, specifier, level) => {
    const owner = named.get(name);
    if (owner === undefined) return false;
    const ownerDirectory = resolve(top, owner);
    const declared = [explicitPath(workspace, specifier)];
    const directory = manifests.get(owner)?.publishConfig?.directory;
    if (typeof directory === "string") declared.push(resolve(ownerDirectory, directory));
    const holder = manifests.get(level);
    if (holder && level !== workspace)
      declared.push(explicitPath(level, holder.dependencies?.[name] ?? holder.devDependencies?.[name]));
    if (!declared.includes(target) || target === ownerDirectory || !within(ownerDirectory, target)) return false;
    // The paths as written must be where the files are: the link's own
    // directory and the workspace are real directories from the checkout
    // root down, with no symbolic link among them, and so is every existing
    // directory on the way to the output, which must be missing. A link out
    // and back (`out -> /elsewhere -> …/dist`) does not count.
    return (await plainPath(dirname(entry))) === "present" && (await plainPath(ownerDirectory)) === "present" &&
      (await plainPath(target)) === "missing";
  };
  // "present" when every component of `path` below the checkout root is a
  // directory that is not a symbolic link, "missing" when such components
  // lead to one that does not exist, otherwise undefined.
  const plainPath = async (path) => {
    if (!within(top, path)) return undefined;
    let current = top;
    for (const part of relative(top, path).split(sep).filter(Boolean)) {
      current = join(current, part);
      let info;
      try {
        info = await lstat(current);
      } catch (error) {
        return error.code === "ENOENT" ? "missing" : undefined;
      }
      if (info.isSymbolicLink() || !info.isDirectory()) return undefined;
    }
    return "present";
  };
  // A link's target as Node follows it, for a raw target in the forms pnpm
  // writes: relative, with `..` only as its leading segments
  // (`../../packages/mui-material/build`). A later `..` (`bridge/../dist`)
  // would be resolved by the system after following `bridge`, not as written,
  // so such a target is not used. Text made only of `..` segments
  // (`../..`) is used only for an explicit `link:` dependency
  // (`ascending`), whose declared path the caller then requires it to be:
  // Nitro's playground declares `nitro: link:..` and pnpm writes
  // `playground/node_modules/nitro -> ../..`.
  const linkTarget = async (path, ascending = false) => {
    let raw;
    try {
      if (!(await lstat(path)).isSymbolicLink()) return undefined;
      raw = await readlink(path);
    } catch {
      return undefined;
    }
    const parts = raw.split("/");
    const climb = parts.findIndex((part) => part !== "..");
    if (climb < 0) return ascending ? resolve(dirname(path), raw) : undefined;
    if (isAbsolute(raw) || parts.slice(climb).some((part) => part === ".." || part === "." || part === ""))
      return undefined;
    return resolve(dirname(path), raw);
  };
  // A `link:` dependency is decided by the nearest `node_modules` entry,
  // which must be a symbolic link to exactly the declared path inside the
  // checkout, whatever it holds. Node loads it from its manifest or, without
  // one, from an index file (Drizzle's
  // `link:eslint/eslint-plugin-drizzle-internal` holds only an index.js).
  const resolves = async (workspace, name, specifier) => {
    const link = typeof specifier === "string" && specifier.startsWith("link:");
    const declared = link ? resolve(top, workspace, specifier.slice(5)) : undefined;
    if (link && (specifier.length === 5 || isAbsolute(specifier.slice(5)) || !within(top, declared)))
      return false;
    for (let path = workspace; ; path = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "") {
      const entry = resolve(top, path, "node_modules", name);
      const target = await linkTarget(entry, link);
      if (link) {
        if (target !== undefined || (await exists(entry))) {
          if (target !== declared) return false;
          // Where Node really loads it from: the entry with every link on
          // the way followed (an aliased `node_modules` parent leads
          // elsewhere) must be the declared directory's real location, in
          // the checkout, and the file it loads must sit there itself.
          let loaded, declaredReal;
          try {
            loaded = await realpath(entry);
          } catch {
            return unbuilt(entry, target, name, workspace, specifier, path);
          }
          try {
            declaredReal = await realpath(declared);
          } catch {
            return false;
          }
          if (loaded !== declaredReal || !within(topReal, loaded)) return false;
          // Node reads package.json first whenever it exists (its `main` may
          // name another file), so an index file is a fallback only when no
          // manifest is there at all. An existing manifest that is a link or
          // not a regular file declines the load.
          let manifestInfo;
          try {
            manifestInfo = await lstat(join(loaded, "package.json"));
          } catch (error) {
            if (error.code !== "ENOENT") return false;
          }
          if (manifestInfo) return manifestInfo.isFile();
          // Without a manifest Node tries index.js, index.json, then
          // index.node, skipping what is missing or a directory, and loads
          // the first other entry, following a link. That first entry
          // decides here: a plain regular file counts, anything else (a
          // link to a file anywhere, or, conservatively, a link to a
          // directory or a dangling link) declines the load, whatever
          // follows it.
          for (const file of ["index.js", "index.json", "index.node"]) {
            let info;
            try {
              info = await lstat(join(loaded, file));
            } catch (error) {
              if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
              return false;
            }
            if (info.isDirectory()) continue;
            return info.isFile();
          }
          return false;
        }
      } else if ((await read(relative(top, join(entry, "package.json")))) !== undefined ||
          (target !== undefined && (await unbuilt(entry, target, name, workspace, specifier, path))))
        return true;
      if (!path) return false;
    }
  };
  const missing = [];
  for (const workspace of [...workspaces].sort()) {
    const own = manifests.get(workspace);
    for (const field of ["dependencies", "devDependencies"])
      for (const [name, specifier] of Object.entries(own[field] ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        if (!(await resolves(workspace, name, specifier)))
          missing.push(`${workspace || "."}: ${name}`);
  }
  return missing;
}

/**
 * The `packages` list of a pnpm-workspace.yaml, in block style
 * (`packages:` then `- "packages/*"` lines, indented or not) or flow style
 * (`packages: ["packages/*", apps/*]`, also over several lines). Quotes and
 * trailing comments are removed, on every line (the first of a flow list
 * too). Lines may end in CRLF, and a UTF-8 byte order mark is ignored.
 */
export function workspacePatterns(yaml) {
  const uncomment = (text) => text.replace(/(^|\s)#.*$/, "");
  const clean = (item) =>
    uncomment(item)
      .trim()
      .replace(/^(['"])(.*)\1$/, "$2")
      .trim();
  const lines = yaml.replace(/^\uFEFF/, "").split(/\r?\n/);
  const start = lines.findIndex((line) => /^packages\s*:/.test(line));
  if (start < 0) return [];
  const rest = uncomment(lines[start].replace(/^packages\s*:\s*/, ""));
  if (rest.startsWith("[")) {
    // Flow style: up to the closing bracket.
    let text = rest;
    for (let i = start + 1; !text.includes("]") && i < lines.length; i++)
      text += " " + uncomment(lines[i]);
    const inner = text.slice(1, text.indexOf("]"));
    return inner.split(",").map(clean).filter(Boolean);
  }
  const items = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const item = /^\s*-\s*(.*)$/.exec(line);
    if (!item) break;
    items.push(clean(item[1]));
  }
  return items.filter(Boolean);
}
