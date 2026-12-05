// SPDX-License-Identifier: MIT
// Which project-wide Rust setup structures one file's decisions read, and
// how much of each: build the resolution pass's setup over a Vector tree,
// wrap every Map/Set field in a recording proxy, then decide one file.
//   node setup-reads.mjs <dist> <root> <file>...
import { readFileSync, readdirSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join, relative } from "node:path";
const [dist, root, ...targets] = process.argv.slice(2);
const load = (p) => import(pathToFileURL(join(dist, "graph/languages/rust", p)).href);
const { parseRust } = await load("parse.js");
const { rustPhases } = await load("index-phases.js");
const { cargoInputs, resolutionInput } = await load("index-input.js");
const { cargoHome, dependencySources, openDependencySources } = await load("dependency-source.js");
const { prepareDependencyParser } = await load("dependency-facts.js");
const { RustResolver } = await load("resolve-state.js");
const { pathOrder, symbolOrder, linkOrder } = await load("order.js");
const steps = [
  ["readAttributeContexts", "resolve-attributes.js"],
  ["indexSymbols", "resolve-places.js"],
  ["layoutCrates", "resolve-layout.js"],
  ["indexMacrosAndImports", "resolve-text-macros.js"],
  ["collectOpaqueCrateAliases", "resolve-lookup-path.js"],
  ["indexStandardMacroUses", "resolve-standard-macros.js"],
  ["collectStandardImportProviders", "resolve-macro-safety.js"],
  ["prepareScopeEffects", "resolve-scope-effects.js"],
  ["finishSetup", "resolve-scope-effects.js"],
  ["indexMembers", "resolve-members.js"],
  ["indexImportsInScope", "resolve-methods.js"],
  ["indexAttributeSites", "resolve-macro-identity.js"],
];
const fns = [];
for (const [name, file] of steps) fns.push((await load(file))[name]);
const { decideLinks } = await load("resolve-decide.js");
const { retryAndReport } = await load("resolve-retry.js");
await prepareDependencyParser();
const sourcePaths = [], contexts = [];
const walk = (d) => {
  for (const e of readdirSync(d)) {
    if (e === ".git" || e === "target") continue;
    const p = join(d, e);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".rs")) sourcePaths.push(p);
    else if (e === "Cargo.toml" || e === "Cargo.lock") contexts.push(p);
  }
};
walk(root);
const files = [];
for (const p of sourcePaths.sort()) {
  const path = relative(root, p);
  files.push({ path, module: "rust", result: await parseRust({ path, text: readFileSync(p, "utf8") }) });
}
const contextFiles = cargoInputs(contexts.map((p) => ({ path: relative(root, p), text: readFileSync(p, "utf8"), hash: "x", status: "clean", diagnostics: [] })));
const sources = dependencySources(contextFiles, cargoHome(process.env));
const analysed = rustPhases.analyze({ projectId: "p", files, contextFiles, dependencySources: sources });
const byPath = new Map(analysed.files.map((f) => [f.path, f.result]));
const records = files.map((f) => ({ ...f, result: byPath.get(f.path) ?? f.result }));
const input = resolutionInput("p", records, contextFiles, sources);
const ctx = {
  ...input, dependencyReader: openDependencySources(sources),
  files: pathOrder(input.files), contextFiles: pathOrder(input.contextFiles),
  symbols: symbolOrder(input.symbols), links: linkOrder(input.links),
};
const fileOf = new Map(ctx.symbols.map((s) => [s.id, s.file]));
for (const target of targets) {
  const st = new RustResolver(ctx, undefined, undefined, undefined, () => {}, undefined, undefined, undefined, undefined, { files: new Set([target]) });
  for (const fn of fns) fn(st);
  st.libraryRefusals = [];
  // Record, per Map/Set field, the keys read during the decisions.
  const touched = new Map();
  const sizes = new Map();
  for (const key of Object.keys(st)) {
    const value = st[key];
    if (!(value instanceof Map || value instanceof Set)) continue;
    sizes.set(key, value.size);
    const seen = new Set();
    touched.set(key, seen);
    st[key] = new Proxy(value, {
      get(target, prop) {
        const member = Reflect.get(target, prop, target);
        if (typeof member !== "function") return member;
        if (prop === "get" || prop === "has")
          return (k) => (seen.add(k), member.call(target, k));
        if (prop === "values" || prop === "entries" || prop === "keys" || prop === "forEach" || prop === Symbol.iterator)
          return (...args) => (seen.add("*all*"), member.apply(target, args));
        return member.bind(target);
      },
    });
  }
  const t = performance.now();
  decideLinks(st);
  retryAndReport(st);
  const ms = Math.round(performance.now() - t);
  const rows = [...touched]
    .filter(([, seen]) => seen.size)
    .map(([key, seen]) => [key, seen.has("*all*") ? "ALL" : seen.size, sizes.get(key)])
    .sort((a, b) => (b[1] === "ALL") - (a[1] === "ALL") || b[2] - a[2]);
  // Of the symbols the decisions named, how many sit in other files.
  console.log(`== ${target}: decide ${ms} ms, fields read ${rows.length}`);
  for (const [key, read, size] of rows) console.log(`  ${key}: ${read} of ${size}`);
}
console.log("files", fileOf.size ? new Set(fileOf.values()).size : 0);
