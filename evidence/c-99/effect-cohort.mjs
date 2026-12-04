// SPDX-License-Identifier: MIT
// C-99: runs the presence prototype, read-only, from every directory under a
// prefix whose captured files import a package, on an installed checkout.
// Usage: node effect-cohort.mjs CHECKOUT GRAPH TYPESCRIPT PREFIX PACKAGE
import { DatabaseSync } from "node:sqlite";
import { readFileSync, realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { selectProvider } from "./presence-prototype.mjs";

const [checkout, graph, compiler, prefix, name] = process.argv.slice(2);
const ts = (await import(pathToFileURL(compiler))).default;
const root = realpathSync(checkout);
const db = new DatabaseSync(graph, { readOnly: true });
const unverified = new Map(db.prepare(`SELECT file, count(*) AS n FROM graph_links
  WHERE json_extract(body,'$.data.reason')='deno-import-unverified' AND file LIKE ? GROUP BY file`).all(`${prefix}%`)
  .map(({ file, n }) => [file, n]));
const importers = new Map();
for (const { path, text } of db.prepare("SELECT path, json_extract(body,'$.text') AS text FROM graph_files WHERE path LIKE ?").iterate(`${prefix}%`)) {
  if (text == null || !/\.[cm]?tsx?$/.test(path)) continue;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
  const specifiers = new Set();
  for (const statement of source.statements)
    if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier &&
        ts.isStringLiteralLike(statement.moduleSpecifier) &&
        (statement.moduleSpecifier.text === name || statement.moduleSpecifier.text.startsWith(name + "/")))
      specifiers.add(statement.moduleSpecifier.text);
  if (specifiers.size) importers.set(path, specifiers);
}
const byDirectory = new Map();
const verdicts = new Map();
const subpaths = new Map();
let files = 0, linksInFiles = 0;
for (const [file, specifiers] of importers) {
  const directory = posix.dirname(file);
  if (!byDirectory.has(directory)) byDirectory.set(directory, selectProvider(root, directory, name));
  const proof = byDirectory.get(directory);
  const verdict = proof.state === "present" ? `present ${proof.provider}` : `${proof.state} ${proof.reason}`;
  verdicts.set(verdict, (verdicts.get(verdict) ?? 0) + 1);
  files++;
  linksInFiles += unverified.get(file) ?? 0;
  if (proof.state === "present")
    for (const specifier of specifiers) {
      const manifest = JSON.parse(readFileSync(join(root, proof.provider, "package.json"), "utf8"));
      const sub = "." + specifier.slice(name.length);
      let target = manifest.exports?.[sub];
      if (target === undefined) {
        const key = Object.keys(manifest.exports ?? {}).find((k) => k.split("*").length === 2 && sub.startsWith(k.split("*")[0]) && sub.endsWith(k.split("*")[1]));
        const value = key && manifest.exports[key];
        target = typeof value === "string" ? value.replace("*", sub.slice(key.split("*")[0].length, sub.length - key.split("*")[1].length)) : value;
      }
      const selected = typeof target === "string" ? posix.join(proof.provider, target) : `(${target === null ? "blocked" : typeof target})`;
      const captured = db.prepare("SELECT 1 FROM graph_files WHERE path=?").get(selected) ? "captured" : "not captured";
      subpaths.set(`${specifier} -> ${selected} (${captured})`, (subpaths.get(`${specifier} -> ${selected} (${captured})`) ?? 0) + 1);
    }
}
const deno = (() => { try { return JSON.parse(readFileSync(join(root, "deno.json"), "utf8")); } catch { return null; } })();
console.log(JSON.stringify({
  package: name, prefix, importingFiles: files, directories: byDirectory.size,
  unverifiedLinksInImportingFiles: linksInFiles,
  rootNodeModulesDir: deno?.nodeModulesDir ?? null, rootPackageJson: (() => { try { readFileSync(join(root, "package.json")); return true; } catch { return false; } })(),
  verdictsByFile: Object.fromEntries(verdicts), selectedTargets: Object.fromEntries(subpaths),
  sampleTrace: [...byDirectory.values()][0]?.trace.slice(0, 12),
}, null, 1));
