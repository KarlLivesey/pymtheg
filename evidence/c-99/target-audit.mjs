// SPDX-License-Identifier: MIT
// C-99: target audit of a candidate graph against a base graph of the same
// checkout. Every link is matched by file, kind, range, written name and
// order. Each changed link is attributed to the import specifier it depends
// on with the C-82 attribution rules (copied from evidence/c-82/attribute.mjs)
// applied to the base graph.
// Usage: node target-audit.mjs BASE CANDIDATE TYPESCRIPT PREFIX COHORT_REGEX [OUT]
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [basePath, candidatePath, compiler, prefix, cohortPattern, out] = process.argv.slice(2);
const ts = (await import(pathToFileURL(compiler))).default;
const cohort = new RegExp(cohortPattern);
/** Local name -> written specifier, and every module specifier in the file. */
function bindings(source) {
  const names = new Map();
  const specifiers = [];
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      specifiers.push({ specifier, start: node.getStart(), end: node.end, form: ts.isImportDeclaration(node) ? "import" : "export" });
      const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
      if (clause?.name) names.set(clause.name.text, specifier);
      const named = clause?.namedBindings;
      if (named && ts.isNamespaceImport(named)) names.set(named.name.text, specifier);
      if (named && ts.isNamedImports(named)) for (const element of named.elements) names.set(element.name.text, specifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) &&
        ts.isStringLiteralLike(node.moduleReference.expression)) {
      names.set(node.name.text, node.moduleReference.expression.text);
      specifiers.push({ specifier: node.moduleReference.expression.text, start: node.getStart(), end: node.end, form: "import-equals" });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      specifiers.push({ specifier: node.arguments[0].text, start: node.getStart(), end: node.end, form: "dynamic" });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
      specifiers.push({ specifier: node.argument.literal.text, start: node.getStart(), end: node.end, form: "import-type" });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { names, specifiers };
}

/** A name's import specifier, through local initialisers in scope order. */
function follow(name, at, depth) {
  if (!name || depth > 6) return undefined;
  if (info.names.has(name)) return info.names.get(name);
  // The nearest preceding declaration of the name in the file.
  let best;
  const visit = (node) => {
    if ((ts.isVariableDeclaration(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name) &&
        node.name.text === name && node.getStart(source) <= at.getStart(source)) best = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!best) return undefined;
  let init = ts.isBindingElement(best) ? best.parent.parent.initializer : best.initializer;
  while (init && (ts.isYieldExpression(init) || ts.isAwaitExpression(init))) init = init.expression;
  return init ? follow(root(init), best, depth + 1) : undefined;
}

/** The innermost node spanning [start, end). */
function nodeAt(source, start, end) {
  let found = source;
  const visit = (node) => {
    if (node.getStart(source) <= start && node.end >= end) {
      found = node;
      ts.forEachChild(node, visit);
    }
  };
  ts.forEachChild(source, visit);
  return found;
}

/** The identifier an expression or type name starts from. */
function root(node) {
  for (let current = node; current; ) {
    if (ts.isIdentifier(current)) return current.text;
    if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current) ||
        ts.isCallExpression(current) || ts.isNewExpression(current) || ts.isNonNullExpression(current) ||
        ts.isParenthesizedExpression(current) || ts.isExpressionWithTypeArguments(current) ||
        ts.isTaggedTemplateExpression(current) || ts.isAsExpression(current)) {
      current = current.expression ?? current.tag;
    } else if (ts.isQualifiedName(current)) current = current.left;
    else if (ts.isTypeReferenceNode(current)) current = current.typeName;
    else if (ts.isTypeQueryNode(current)) current = current.exprName;
    else return undefined;
  }
  return undefined;
}
function read(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const rows = db.prepare(`SELECT l.file,l.kind,l.resolution,l.body,s.file AS tfile,json_extract(s.body,'$.identity') AS tid,
      t.ecosystem,t.unit,t.symbol FROM graph_links l LEFT JOIN graph_symbols s ON s.id=l.target
      LEFT JOIN graph_library_targets t ON t.link=l.id AND t.role='target' ORDER BY l.file,l.id`).all();
  const texts = new Map(db.prepare("SELECT path, json_extract(body,'$.text') AS text FROM graph_files").all().map((r) => [r.path, r.text]));
  db.close();
  const links = new Map();
  for (const row of rows) {
    const body = JSON.parse(row.body);
    const site = [row.file, row.kind, body.range?.start, body.range?.end, body.targetName].join("\0");
    let key = site;
    for (let n = 1; links.has(key); n++) key = `${site}\0${n}`;
    const target = row.resolution === "resolved" && row.tfile ? `${row.tfile}#${row.tid}`
      : row.resolution === "library" && row.unit ? `${row.ecosystem}:${row.unit}#${row.symbol ?? ""}` : null;
    links.set(key, { file: row.file, kind: row.kind, range: body.range, data: body.data ?? {}, outcome: row.resolution, target });
  }
  return { links, texts };
}
const base = read(basePath);
const candidate = read(candidatePath);
let source, info, currentFile;
function attribute(link) {
  if (link.file !== currentFile) {
    currentFile = link.file;
    source = ts.createSourceFile(link.file, base.texts.get(link.file) ?? "", ts.ScriptTarget.Latest, true);
    info = bindings(source);
    info.unverified = new Set(info.specifiers.map((item) => item.specifier)
      .filter((value) => !/^\.\.?(\/|$)/.test(value) && !/^(?:npm|jsr|node):/.test(value)));
  }
  const { range, data } = link;
  let specifier = data.specifier;
  if (!specifier) {
    const declaration = info.specifiers.find((item) => item.start <= range.start && item.end >= range.end);
    if (declaration) specifier = declaration.specifier;
  }
  if (!specifier) {
    let node = nodeAt(source, range.start, range.end);
    if (ts.isIdentifier(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
      node = node.parent.expression;
    specifier = follow(root(node), node, 0);
    if (!specifier && info.unverified.size === 1) specifier = `(file) ${[...info.unverified][0]}`;
    else if (!specifier && info.unverified.size > 1) specifier = "(file) several unverified specifiers";
  }
  return specifier ?? `(unattributed ${link.kind})`;
}
const strip = (s) => s.replace(/^\(file\) /, "");
const counts = new Map();
const add = (key, n = 1) => counts.set(key, (counts.get(key) ?? 0) + n);
const targetFiles = new Map();
const outside = [];
const gains = new Map();
let cohortBase = 0;
const keys = [...base.links.keys()].sort();
for (const key of keys) {
  const before = base.links.get(key);
  const after = candidate.links.get(key);
  const inPrefix = before.file.startsWith(prefix);
  const deno = before.data.reason === "deno-import-unverified";
  const specifier = inPrefix && deno ? attribute(before) : undefined;
  const inCohort = specifier !== undefined && cohort.test(strip(specifier));
  if (inCohort) cohortBase++;
  if (!after) { add("missing in candidate"); continue; }
  const same = before.outcome === after.outcome && before.target === after.target && (before.data.reason ?? "") === (after.data.reason ?? "");
  if (same) continue;
  const change = before.target && !after.target ? "lost" : before.target && after.target ? "changed" : !before.target && after.target ? "gained" : "outcome";
  add(`${inCohort ? "cohort" : "outside cohort"} ${change}`);
  if (inCohort && change === "gained") {
    const file = after.target.replace(/#.*/, "");
    targetFiles.set(file, (targetFiles.get(file) ?? 0) + 1);
  }
  if (!inCohort && change === "gained") {
    const top = before.file.split("/").slice(0, before.file.startsWith("packages/") ? 3 : 1).join("/");
    const name = specifier ? strip(specifier).replace(/^((?:@[^/]+\/)?[^/]+).*$/, "$1") : "(not deno-unverified before)";
    const declared = after.target.replace(/#.*/, "").split("/").slice(0, after.target.startsWith("packages/") ? 3 : 1).join("/");
    const key = `${top} | ${name} | ${before.data.reason ?? ""} | ${declared}`;
    gains.set(key, (gains.get(key) ?? 0) + 1);
  }
  if (!inCohort && outside.length < 60)
    outside.push({ file: before.file, start: before.range?.start, kind: before.kind, specifier: specifier ?? null,
      before: `${before.outcome}:${before.data.reason ?? ""} ${before.target ?? ""}`.trim(),
      after: `${after.outcome}:${after.data.reason ?? ""} ${after.target ?? ""}`.trim() });
}
let added = 0;
for (const key of candidate.links.keys()) if (!base.links.has(key)) added++;
const result = {
  baseLinks: base.links.size, candidateLinks: candidate.links.size, addedInCandidate: added,
  cohortPattern, cohortLinksInBase: cohortBase,
  changes: Object.fromEntries([...counts].sort()),
  cohortGainedTargetFiles: Object.fromEntries([...targetFiles].sort((a, b) => b[1] - a[1]).slice(0, 25)),
  outsideCohortGains: Object.fromEntries([...gains].sort((a, b) => b[1] - a[1])),
  outsideCohortSample: outside,
};
if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
console.log(JSON.stringify({ ...result, outsideCohortSample: outside.slice(0, 12) }, null, 1));
