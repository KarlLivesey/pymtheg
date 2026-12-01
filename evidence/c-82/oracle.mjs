// SPDX-License-Identifier: MIT
// C-82 diagnosis: compares, for every bare module specifier written under a
// path prefix of a checkout, three answers:
//   deno      - `deno info --json` (the pinned Deno binary, run separately
//               with and without network), the runtime oracle;
//   compiler  - TypeScript's resolution under the owning project config on
//               the installed checkout, the declaration route;
//   captured  - a candidate rule that reads only captured manifests: the
//               root Deno config's `workspace` members, their package.json
//               `name` and string `exports` (exact keys, one `*` pattern,
//               `null` blocks), and the captured file set.
// Usage: node oracle.mjs <checkout> <graph.sqlite> <typescript.js> <prefix>
//          <deno-online.json> <deno-offline.json> [attribution.json] [out.json]
// The two Deno files are `deno info --json` of a probe importing every
// referrer (see run-oracle.sh). Output paths are checkout-relative.
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [checkout, database, compiler, prefix, onlinePath, offlinePath, attributionPath, out] = process.argv.slice(2);
const ts = (await import(pathToFileURL(compiler))).default;
const root = realpathSync(resolve(checkout));
const rel = (path) => {
  const result = relative(root, path).split("\\").join("/");
  return result.startsWith("..") ? `(outside)/${result.replace(/^(\.\.\/)+/, "")}` : result;
};
const bare = (s) => !/^\.\.?(\/|$)/.test(s) && !/^[a-z][a-z+.-]*:/i.test(s) && !s.startsWith("/");

// 1. Captured texts and the specifiers they write.
const db = new DatabaseSync(database, { readOnly: true });
const captured = new Set(db.prepare("SELECT path FROM graph_files").all().map(({ path }) => path));
const contexts = new Map(db.prepare("SELECT path, body FROM graph_contexts").all()
  .map(({ path, body }) => [path, JSON.parse(body)]));
const sites = [];
for (const { path, text } of db.prepare(
  "SELECT path, json_extract(body,'$.text') AS text FROM graph_files WHERE path LIKE ? ORDER BY path").iterate(`${prefix}%`)) {
  if (!/\.[cm]?[jt]sx?$/.test(path) || text == null) continue;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const add = (literal, form, typeOnly) => { if (bare(literal.text)) sites.push({ file: path, specifier: literal.text, form, typeOnly }); };
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier))
      add(node.moduleSpecifier, ts.isImportDeclaration(node) ? "import" : "export",
        !!(node.importClause?.isTypeOnly || node.isTypeOnly));
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]))
      add(node.arguments[0], "dynamic", false);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal))
      add(node.argument.literal, "import-type", true);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

// 2. Deno's answers by referrer and specifier.
function denoAnswers(path) {
  const info = JSON.parse(readFileSync(path, "utf8"));
  const answers = new Map();
  const answer = (part) => {
    if (!part) return undefined;
    if (part.error) return `error: ${part.error.replace(/ from "file:[^"]*"/, "").replace(/file:\/\/\S+/g, "<file>").slice(0, 120)}`;
    const target = part.specifier;
    return target.startsWith("file:") ? rel(fileURLToPath(target)) : target;
  };
  for (const module of info.modules ?? []) {
    if (!module.specifier?.startsWith("file:")) continue;
    const from = rel(fileURLToPath(module.specifier));
    for (const dependency of module.dependencies ?? [])
      answers.set(`${from}\0${dependency.specifier}`, {
        code: answer(dependency.code), type: answer(dependency.type),
      });
    if (module.error) answers.set(`${from}\0(module)`, { code: `error: ${module.error.slice(0, 120)}` });
  }
  return answers;
}
const online = denoAnswers(onlinePath);
const offline = denoAnswers(offlinePath);

// 3. The compiler's answer under the project config that includes the file.
const configs = [];
for (const path of contexts.keys())
  if (/(^|\/)tsconfig[^/]*\.json$/.test(path)) {
    const parsed = ts.getParsedCommandLineOfConfigFile(join(root, path), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} });
    if (parsed?.fileNames.length) configs.push({ path, options: parsed.options, files: new Set(parsed.fileNames.map((f) => rel(f))) });
  }
const depth = (p) => p.split("/").length;
configs.sort((a, b) => depth(b.path) - depth(a.path));
const optionsFor = (file) => configs.find((c) => c.files.has(file));
const compilerAnswer = (specifier, file) => {
  const config = optionsFor(file);
  if (!config) return { project: null, answer: "no-project" };
  const resolved = ts.resolveModuleName(specifier, join(root, file), config.options, ts.sys).resolvedModule;
  if (!resolved) return { project: config.path, answer: "unresolved" };
  let target = resolved.resolvedFileName;
  try { target = realpathSync(target); } catch { /* keep */ }
  return { project: config.path, answer: rel(target) };
};

// 4. The candidate captured rule.
const denoRoot = contexts.get("deno.json") ?? contexts.get("deno.jsonc");
const denoData = denoRoot ? ts.parseConfigFileTextToJson("deno.json", denoRoot.text).config : {};
const memberGlobs = Array.isArray(denoData?.workspace) ? denoData.workspace : [];
const globToRegExp = (glob) => new RegExp(`^${glob.replace(/^\.\//, "").replace(/\/$/, "")
  .replace(/[.+^$()|{}[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+")}$`, "u");
const members = new Map();
for (const [path, context] of contexts) {
  if (!path.endsWith("/package.json")) continue;
  const directory = posix.dirname(path);
  if (!memberGlobs.some((glob) => globToRegExp(glob).test(directory))) continue;
  let manifest;
  try { manifest = JSON.parse(context.text); } catch { continue; }
  if (typeof manifest.name === "string") members.set(manifest.name, { directory, manifest });
}
const manifests = new Map();
for (const [path, context] of contexts)
  if (path === "package.json" || path.endsWith("/package.json"))
    try { manifests.set(posix.dirname(path), JSON.parse(context.text)); } catch { /* unreadable: no evidence */ }
const nearestManifest = (file) => {
  for (let directory = posix.dirname(file); ; directory = posix.dirname(directory)) {
    if (manifests.has(directory)) return { directory, manifest: manifests.get(directory) };
    if (directory === ".") return undefined;
  }
};
const declares = (manifest, name) => ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
  .some((field) => manifest?.[field] && Object.hasOwn(manifest[field], name));
function capturedAnswer(specifier, file) {
  const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
  const member = members.get(name);
  if (!member) return { rule: "not-a-member" };
  const nearest = nearestManifest(file);
  const self = nearest?.manifest?.name === name;
  if (!self && !declares(nearest?.manifest, name) && !declares(manifests.get("."), name))
    return { rule: "member-not-declared" };
  const exports = member.manifest.exports;
  if (!exports || typeof exports !== "object" || Array.isArray(exports)) return { rule: "member-without-export-map" };
  const subpath = "." + specifier.slice(name.length);
  let target = exports[subpath];
  let matched = subpath in exports;
  if (!matched) {
    const patterns = Object.keys(exports).filter((key) => key.split("*").length === 2 &&
      subpath.startsWith(key.split("*")[0]) && subpath.endsWith(key.split("*")[1]) &&
      subpath.length >= key.length - 1)
      .sort((a, b) => b.indexOf("*") - a.indexOf("*") || b.length - a.length);
    if (patterns.length) {
      const key = patterns[0];
      const [before, after] = key.split("*");
      const value = exports[key];
      const middle = subpath.slice(before.length, subpath.length - after.length);
      matched = true;
      target = typeof value === "string" ? value.replace("*", middle) : value;
    }
  }
  if (!matched) return { rule: "subpath-not-exported" };
  if (target === null) return { rule: "subpath-blocked" };
  if (typeof target !== "string") return { rule: "conditional-export" };
  const selected = posix.normalize(posix.join(member.directory, target));
  return captured.has(selected) ? { rule: "member-export", answer: selected } : { rule: "export-target-not-captured", answer: selected };
}

// 5. Classification and aggregation.
const attribution = attributionPath && existsSync(attributionPath)
  ? new Map(JSON.parse(readFileSync(attributionPath, "utf8")).sites.map((s) => [`${s.file}\0${s.specifier}`, s.links]))
  : new Map();
const family = (specifier) => {
  const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
  return members.has(name) ? `${name} (workspace member)` : `${name} (package)`;
};
const rows = [];
for (const site of sites) {
  const key = `${site.file}\0${site.specifier}`;
  const denoOnline = online.get(key) ?? { code: "(not in deno graph)" };
  const denoOffline = offline.get(key) ?? { code: "(not in deno graph)" };
  const tsc = compilerAnswer(site.specifier, site.file);
  const proposal = capturedAnswer(site.specifier, site.file);
  const runtime = denoOnline.code ?? denoOnline.type;
  const declared = denoOnline.type ?? denoOnline.code;
  let verdict;
  if (String(runtime).startsWith("error") || String(runtime).startsWith("("))
    verdict = proposal.rule === "member-export" ? "captured-rule-answers-deno-refuses" : "deno-unresolved";
  else if (JSON.stringify(denoOnline) !== JSON.stringify(denoOffline)) verdict = "network-dependent";
  else if (proposal.rule !== "member-export" && proposal.rule !== "not-a-member" && proposal.rule !== "export-target-not-captured")
    verdict = "captured-rule-withholds-deno-answers";
  else if (proposal.answer && proposal.rule === "member-export")
    verdict = proposal.answer === runtime && (tsc.answer === runtime || tsc.answer === declared)
      ? "captured-rule-agrees" : proposal.answer === runtime ? "captured-rule-agrees-deno-only" : "captured-rule-disagrees";
  else if (tsc.answer === runtime || tsc.answer === declared) verdict = "deno-and-compiler-agree-outside-rule";
  else if (/node_modules\//.test(String(runtime)) && /node_modules\/.*\.d\.[cm]?ts$/.test(tsc.answer)) verdict = "runtime-js-declaration-dts";
  else verdict = "deno-and-compiler-differ";
  rows.push({ ...site, deno: denoOnline, denoOffline: JSON.stringify(denoOnline) === JSON.stringify(denoOffline) ? "same" : denoOffline,
    compiler: tsc, captured: proposal, verdict });
}
const summary = new Map();
for (const row of rows) {
  const key = `${family(row.specifier)}\0${row.verdict}`;
  const entry = summary.get(key) ?? { family: family(row.specifier), verdict: row.verdict, sites: 0, specifiers: new Set(), pairs: new Set() };
  entry.sites++;
  entry.specifiers.add(row.specifier);
  entry.pairs.add(`${row.file}\0${row.specifier}`);
  summary.set(key, entry);
}
const table = [...summary.values()].map((entry) => ({
  family: entry.family, verdict: entry.verdict, importSites: entry.sites, specifiers: entry.specifiers.size,
  attributedLinks: [...entry.pairs].reduce((sum, pair) => sum + (attribution.get(pair) ?? 0), 0),
})).sort((a, b) => b.attributedLinks - a.attributedLinks || b.importSites - a.importSites);
const disagreements = rows.filter((row) => /differ|disagree|network|deno-unresolved/.test(row.verdict));
// A (file, specifier) pair whose sites got different verdicts would be
// counted twice; report how many there are.
const verdictsByPair = new Map();
for (const row of rows) {
  const key = `${row.file}\0${row.specifier}`;
  verdictsByPair.set(key, new Set([...(verdictsByPair.get(key) ?? []), row.verdict]));
}
const mixedPairs = [...verdictsByPair.values()].filter((set) => set.size > 1).length;
const attributedTotal = [...attribution.values()].reduce((a, b) => a + b, 0);
const linkedPairs = [...verdictsByPair.keys()].reduce((sum, key) => sum + (attribution.get(key) ?? 0), 0);
const result = { prefix, sites: rows.length, mixedPairs, attributedTotal, linkedPairs, members: [...members.keys()].sort(), table,
  disagreements: disagreements.slice(0, 120), rows };
if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
console.log(JSON.stringify({ sites: rows.length, mixedPairs, attributedTotal, linkedPairs, members: result.members.length }));
for (const row of table) console.log([row.attributedLinks, row.importSites, row.specifiers, row.verdict, row.family].join("\t"));
