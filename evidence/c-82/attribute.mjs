// SPDX-License-Identifier: MIT
// C-82 diagnosis: attributes each stored `deno-import-unverified` link under a
// path prefix to the module specifier it depends on.
// Usage: node attribute.mjs <graph.sqlite> <typescript.js> <prefix> [out.json]
// Reads only the stored graph (file text and links). Paths stay relative.
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [database, compiler, prefix = "", out] = process.argv.slice(2);
if (!database || !compiler) throw Error("Use: attribute.mjs <graph> <typescript.js> [prefix] [out]");
const ts = (await import(pathToFileURL(compiler))).default;
const db = new DatabaseSync(database, { readOnly: true });
const links = db
  .prepare(
    `SELECT file,kind,body FROM graph_links
     WHERE json_extract(body,'$.data.reason')='deno-import-unverified' AND file LIKE ?
     ORDER BY file`,
  )
  .all(`${prefix}%`);
const textOf = db.prepare("SELECT json_extract(body,'$.text') AS text FROM graph_files WHERE path=?");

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

const bySpecifier = new Map();
const byFile = new Map();
const specifiersSeen = new Map();
let currentFile;
let source;
let info;
const add = (map, key, count = 1) => map.set(key, (map.get(key) ?? 0) + count);
let unattributed = 0;
for (const row of links) {
  if (row.file !== currentFile) {
    currentFile = row.file;
    const text = textOf.get(row.file)?.text ?? "";
    source = ts.createSourceFile(row.file, text, ts.ScriptTarget.Latest, true);
    info = bindings(source);
    // Bare specifiers module 26 leaves unverified: not relative, not a
    // protocol the selector passes through.
    info.unverified = new Set(info.specifiers.map((item) => item.specifier)
      .filter((value) => !/^\.\.?(\/|$)/.test(value) && !/^(?:npm|jsr|node):/.test(value)));
    for (const { specifier } of info.specifiers) add(specifiersSeen, specifier);
  }
  const { range, data = {}, targetName } = JSON.parse(row.body);
  let specifier = data.specifier;
  if (!specifier) {
    const declaration = info.specifiers.find((item) => item.start <= range.start && item.end >= range.end);
    if (declaration) specifier = declaration.specifier;
  }
  if (!specifier) {
    let node = nodeAt(source, range.start, range.end);
    // A member call's range is its name: start from the receiver.
    if (ts.isIdentifier(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
      node = node.parent.expression;
    specifier = follow(root(node), node, 0);
    if (!specifier && info.unverified.size === 1) specifier = `(file) ${[...info.unverified][0]}`;
    else if (!specifier && info.unverified.size > 1) specifier = "(file) several unverified specifiers";
  }
  if (!specifier) {
    unattributed++;
    specifier = `(unattributed ${row.kind})`;
  }
  add(bySpecifier, specifier);
  add(byFile, `${specifier}\0${row.file}`);
}
const files = new Map();
for (const key of byFile.keys()) add(files, key.split("\0")[0]);
const result = {
  prefix,
  links: links.length,
  unattributed,
  sites: [...byFile].map(([key, count]) => {
    const [specifier, file] = key.split("\0");
    return { file, specifier, links: count };
  }),
  specifiers: [...bySpecifier]
    .sort((a, b) => b[1] - a[1])
    .map(([specifier, count]) => ({ specifier, links: count, files: files.get(specifier) ?? 0 })),
};
const json = JSON.stringify(result, null, 1);
if (out) writeFileSync(out, json + "\n");
console.log(JSON.stringify({ links: result.links, unattributed, distinct: result.specifiers.length,
  top: result.specifiers.slice(0, 40) }, null, 0));
