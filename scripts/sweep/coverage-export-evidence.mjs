// SPDX-License-Identifier: MIT
// Per-repository evidence the export reads: the project's package readers,
// source clues and the observations it remembers per link.

import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { cargoPathLocations, checkoutLocation, npmPathLocation, yarnArchivePackages } from "./coverage-locations.mjs";
import { rustPreludeMacros, rustPreludeTypes, workspaceNames } from "./coverage-rules.mjs";

export const readJson = (name) => JSON.parse(name.endsWith(".gz") ? gunzipSync(readFileSync(name)) : readFileSync(name, "utf8"));
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export async function loadReaders(packageRoot) {
  const load = (name) => import(pathToFileURL(join(packageRoot, name)));
  const [ts, go, rust, toml] = await Promise.all([
    import(pathToFileURL(resolve(packageRoot, "../typescript/lib/typescript.js"))),
    load("dist/graph/languages/go/gomod.js"), load("dist/graph/languages/rust/cargo.js"),
    load("dist/graph/languages/rust/toml.js"),
  ]);
  return { ts: ts.default, go, rust, toml };
}

export function projectEvidence(db, readers, files, paths, symlinks, checkout) {
  const contexts = db.prepare("SELECT body FROM graph_contexts").all().map(({ body }) => JSON.parse(body));
  const tsPackages = new Set();
  const tsExternal = new Set();
  const tsAliasStrings = new Set();
  const tsManifests = new Map();
  const tsConfigs = new Map();
  const cargoManifests = new Map();
  const rustLocal = new Set();
  const rustShadows = new Set();
  let explicitPrelude = false, opaqueMacroImports = false, noStd = false;
  const rustByDirectory = new Map();
  const normalise = (name) => name.replaceAll("-", "_");
  for (const context of contexts) {
    if (context.status !== "clean" || context.dependency) continue;
    if (context.path.endsWith("Cargo.toml")) {
      const doc = readers.toml.readToml(context.text);
      if (doc) cargoManifests.set(context.path, doc);
      for (const name of [doc?.package?.name, doc?.lib?.name]) if (typeof name === "string") rustLocal.add(normalise(name));
    }
    if (context.path.endsWith("package.json")) {
      try {
        const doc = JSON.parse(context.text.replace(/^\ufeff/, ""));
        tsManifests.set(context.path, doc);
        if (typeof doc?.name === "string") tsPackages.add(doc.name);
      } catch { /* An unreadable manifest establishes no package binding. */ }
    }
    if (/(?:ts|js)config[^/]*\.json$/.test(context.path)) {
      const { config } = readers.ts.parseConfigFileTextToJson(context.path, context.text);
      if (config?.extends) tsConfigs.set(context.path, [config.extends].flat().filter((part) => typeof part === "string"));
      for (const alias of Object.keys(config?.compilerOptions?.paths ?? {})) {
        const literal = alias.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
        tsAliasStrings.add(`^${literal}$`);
      }
    }
  }
  const pnpmFiles = new Map();
  if (files.some(({ module }) => module === "typescript")) for (const path of paths) {
    if (posix.basename(path) === "pnpm-workspace.yaml") pnpmFiles.set(path, readFileSync(join(checkout, path), "utf8"));
    if (posix.basename(path) !== "package.json" || tsManifests.has(path)) continue;
    try { tsManifests.set(path, JSON.parse(readFileSync(join(checkout, path), "utf8").replace(/^\ufeff/, ""))); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
  const workspace = workspaceNames(tsManifests, pnpmFiles);
  for (const name of workspace) tsPackages.add(name);
  const tracked = new Set([".", ...paths]);
  for (const path of paths) {
    for (let dir = posix.dirname(path); !tracked.has(dir); dir = posix.dirname(dir)) tracked.add(dir);
  }
  const tsLocations = new Map();
  for (const [manifest, doc] of tsManifests) {
    const directory = posix.dirname(manifest);
    const local = new Map();
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const [name, value] of Object.entries(doc?.[field] ?? {})) {
        if (typeof value !== "string") continue;
        const location = npmPathLocation(directory, value, tracked, symlinks) ??
          (value.startsWith("workspace:") ? workspace.has(name) ? "inside" : "unclassified" : undefined);
        if (location === undefined) tsExternal.add(name);
        else local.set(name, local.has(name) && local.get(name) !== location ? "unclassified" : location);
      }
    }
    if (local.size) tsLocations.set(directory, local);
  }
  const tsLocation = (file, name) => {
    for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
      const value = tsLocations.get(dir)?.get(name);
      if (value || dir === ".") return value;
    }
  };
  let tsArchiveUnknown = false;
  for (const path of paths.filter((file) => /(?:^|\/)\.yarn\/cache\/[^/]+\.zip$/i.test(file))) {
    const packages = yarnArchivePackages(join(checkout, path));
    if (packages) for (const name of packages) tsPackages.add(name);
    else tsArchiveUnknown = true;
  }
  const rustContexts = readers.rust.crates(contexts, new Set(files.filter(({ module }) => module === "rust").map(({ path }) => path)));
  const cargoLocations = cargoPathLocations(cargoManifests, tracked, symlinks);
  for (const crate of rustContexts) {
    const dir = posix.dirname(crate.manifest);
    const entries = rustByDirectory.get(dir) ?? new Map();
    for (const dependency of crate.dependencies ?? []) {
      const known = entries.get(dependency.name) ?? new Set();
      const destination = dependency.manifest ? cargoLocations.get(dependency.manifest) ?? checkoutLocation(".", dependency.manifest, tracked, symlinks)
        : dependency.registryVersion || dependency.registryRequirement ? "outside" : "unclassified";
      known.add(destination === "outside" && dependency.packageName && rustLocal.has(normalise(dependency.packageName)) ? "unclassified" : destination);
      entries.set(dependency.name, known);
    }
    rustByDirectory.set(dir, entries);
  }
  for (const { name } of db.prepare("SELECT DISTINCT name FROM graph_symbols WHERE json_extract(body,'$.module')='rust' AND json_extract(body,'$.kind')='module'").iterate()) rustLocal.add(name);
  if (files.some(({ module }) => module === "rust")) {
    for (const { source } of db.prepare("SELECT json_extract(body,'$.text') AS source FROM graph_files WHERE json_extract(body,'$.module')='rust'").iterate()) {
      const text = source ?? "";
      explicitPrelude ||= /\bno_implicit_prelude\b/.test(text);
      opaqueMacroImports ||= /#\s*\[\s*macro_use\b/.test(text);
      noStd ||= /\bno_std\b/.test(text);
      for (const [, name] of text.matchAll(/\b(?:macro_rules\s*!|macro|struct|enum|type|trait|mod|union)\s+(?:r#)?(\w+)/g)) {
        if (rustPreludeMacros.has(name) || rustPreludeTypes.has(name)) rustShadows.add(name);
      }
    }
    for (const { body } of db.prepare("SELECT body FROM graph_links WHERE module='rust' AND kind='imports'").iterate()) {
      const { targetName, data } = JSON.parse(body);
      const name = data?.alias;
      if (name && (rustPreludeMacros.has(name) || rustPreludeTypes.has(name)) && !/^(?:::)?(?:std|core|alloc)::/.test(targetName)) rustShadows.add(name);
    }
  }
  const layout = readers.go.readLayout(contexts);
  const goMemo = new Map();
  const goExternalMemo = new Map();
  const vendoredGo = new Set();
  for (const path of paths) {
    const parts = path.split("/");
    if (parts.includes("vendor") && path.endsWith(".go")) vendoredGo.add(parts.slice(parts.lastIndexOf("vendor") + 1, -1).join("/"));
    const vendored = /(?:^|\/)(?:vendor|node_modules)\/(@[^/]+\/[^/]+|[^/]+)/.exec(path)?.[1];
    if (vendored) tsPackages.add(vendored);
  }
  // Internal path overrides and local workspace names defeat external guesses.
  const goModules = layout.modules.map(({ path }) => path);
  const goDestinations = (file, path) => {
    const directory = posix.dirname(file) === "." ? "" : posix.dirname(file);
    const key = `${directory}\0${path}`;
    if (!goMemo.has(key)) goMemo.set(key, readers.go.directoryOfImport(layout, directory, path));
    return goMemo.get(key);
  };
  const goExternal = (file, path) => {
    const dir = posix.dirname(file);
    const key = `${dir}\0${path}`;
    if (!goExternalMemo.has(key)) {
      const own = readers.go.moduleOf(layout, dir === "." ? "" : dir);
      goExternalMemo.set(key, own && [...own.requires.keys()].some((name) => path === name || path.startsWith(`${name}/`)));
    }
    return goExternalMemo.get(key);
  };
  const ownerMemo = new Map();
  const rustBindings = (file, name) => {
    let dir = posix.dirname(file);
    const original = dir;
    if (!ownerMemo.has(dir)) {
      while (!rustByDirectory.has(dir) && dir !== ".") dir = posix.dirname(dir);
      ownerMemo.set(original, rustByDirectory.get(dir));
    }
    const options = ownerMemo.get(original)?.get(name);
    return options?.size === 1 ? options.values().next().value : options?.size ? "unclassified" : undefined;
  };
  return { tsPackages, workspace, tsConfigs, tsExternal, tsLocation, tsArchiveUnknown,
    tsAliases: [...tsAliasStrings].map((pattern) => new RegExp(pattern)),
    goModules, goDestinations, goExternal, vendoredGo, rustLocal, rustBindings,
    rustPrelude: (name, kind) => !explicitPrelude && !rustShadows.has(name) && !rustLocal.has(name) &&
      (kind === "macros" ? !opaqueMacroImports && (!noStd || !/^(?:e?print(?:ln)?|dbg|vec|format)$/.test(name))
        : !noStd || !/^(?:Vec|String|Box|ToOwned|ToString)$/.test(name)),
  };
}

export function remember(samples, stratum, key, makeSample, limit) {
  if (limit === 0) return;
  const entries = samples.get(stratum) ?? [];
  if (entries.length === limit && compare(key, entries.at(-1).key) >= 0) return;
  const existing = entries.findIndex((entry) => entry.key === key);
  if (existing !== -1) return;
  entries.push({ key, ...makeSample() });
  entries.sort((a, b) => compare(a.key, b.key));
  if (entries.length > limit) entries.pop();
  samples.set(stratum, entries);
}

export function addObservation(observations, identity, make) {
  let entry = observations.get(identity);
  if (!entry) {
    entry = { ...make(), links: 0 };
    observations.set(identity, entry);
  }
  entry.links++;
}

// Classify a lost legacy credit without changing its historical score. A
// path beyond a written export needs a declaring member from the checker.
export function legacyTypeScriptProof(link, evidence) {
  if (["imports", "exports"].includes(link.kind)) return "written-name";
  const [head, ...tail] = link.targetName.replace(/^new\s+/, "").replaceAll("?.", ".").split(".");
  const binding = evidence.tsImportMember(head);
  if (binding && (tail.length === 0 || tail.length === 1 &&
      (binding.member === "*" || binding.member === "default" && isBuiltin(binding.specifier)))) {
    return "written-name";
  }
  return "unproved-member";
}

export function sourceClues(source, at, names) {
  if (!names.length) return [];
  const pattern = new RegExp(`\\b(?:${names.join("|")})\\b`);
  const lines = [];
  let offset = 0;
  for (const line of source.split("\n")) {
    if (line.length < 520 && pattern.test(line) && /\b(use|import|from|let|const|var|fn|func|class|type|struct|enum|trait)\b|\w+\s*[:=]/.test(line)) {
      lines.push({ code: line.trim(), distance: Math.abs(offset - at) });
    }
    offset += line.length + 1;
  }
  return lines.sort((a, b) => a.distance - b.distance).slice(0, 7).map((line) => line.code);
}

export function tsCallSite(ts, source, range) {
  if (!range) return undefined;
  const { start, end } = range;
  const visit = (node) => {
    if (node.pos > start || node.end < end) return undefined;
    if (node.getStart(source) === start && node.end === end) return node;
    return ts.forEachChild(node, visit);
  };
  const node = visit(source);
  if (!node) return undefined;
  const unwrap = (value) => {
    while (ts.isParenthesizedExpression(value) || ts.isNonNullExpression(value)) value = value.expression;
    return value;
  };
  const expression = unwrap(node);
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return { kind: "inline-function" };
  if (ts.isElementAccessExpression(expression)) {
    return { kind: ts.isStringLiteralLike(expression.argumentExpression) ? "literal-property" : "computed-property" };
  }
  const member = node.parent;
  if (!member || !ts.isPropertyAccessExpression(member) || member.name !== node) return undefined;
  const receiver = unwrap(member.expression);
  return { kind: "member", receiver: receiver.getText(source).slice(0, 160), syntax: ts.SyntaxKind[receiver.kind] };
}

export function location(text, offset) {
  const at = Math.max(0, Number.isInteger(offset) ? offset : 0);
  const stop = text.indexOf("\n", at);
  const start = text.lastIndexOf("\n", Math.max(0, at - 1)) + 1;
  const line = text.slice(0, start).split("\n").length;
  const before = text.slice(Math.max(0, at - 1100), at);
  return { line, code: text.slice(Math.max(start, at - 85), Math.min(stop < 0 ? text.length : stop, at + 146)).trim(), before };
}
