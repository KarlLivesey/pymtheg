// SPDX-License-Identifier: MIT
// Usage: node evidence/rank-ts-2/scan.mjs SCRATCH_DIR OUTPUT.json
// Reads every finished TypeScript/JavaScript sweep graph under SCRATCH_DIR/{bare,installed}/work
// (read-only) and buckets each link that is not Level 2 by the syntax at its site.
import { hash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { mergedGlobalLevel2, sourceScope, storedLibraryIdentity } from "../../scripts/sweep/coverage-rules.mjs";
import { storedReasons } from "../../scripts/sweep/coverage-refresh-data.mjs";

const [scratch, output] = process.argv.slice(2);
const pins = JSON.parse(readFileSync(new URL("../../sweep/repos-120.json", import.meta.url), "utf8"))
  .filter((pin) => pin.language === "typescript");
const SAMPLES = 6;

// Same redaction as the sweep exporter: public pins, but fixtures can carry addresses.
const excerpt = (text, max = 200) => text.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
  .replace(/(\b(?:https?|wss?|ssh):\/\/)[^/\s`"'?]+/gi, "$1[host]").replace(/\blocalhost\b/gi, "[host]")
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[address]")
  .replace(/(?:\/home\/|\/Users\/|\/root\/)[^\s`"']+/g, "[path]").replace(/\s+/g, " ").trim().slice(0, max);

/** The attempt a finished run record names (records are written once the pin is done). */
const folders = { bare: ["bare"], installed: ["installed"] };
function attemptOf(mode, pin) {
  let unfinished;
  for (const folder of folders[mode]) {
    const attempt = recordedAttempt(folder, mode, pin);
    if (attempt?.path) return attempt;
    unfinished ??= attempt;
  }
  return unfinished;
}
function recordedAttempt(folder, mode, { id, commit }) {
  const records = join(scratch, folder, mode === "bare" ? "build-records" : "installed-records");
  const find = (dir) => {
    for (const entry of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { const found = find(path); if (found) return found; }
      else if (path.endsWith(join(...id.split("/"), `${commit}.json`))) return path;
    }
  };
  const record = find(records);
  if (!record) return;
  const { outcome, attempt } = JSON.parse(readFileSync(record, "utf8"));
  return outcome === "finished" ? { path: join(scratch, folder, attempt), outcome } : { outcome };
}

const strip = (node) => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression?.(node)) node = node.expression;
  return node;
};
const isFunctionLike = (node) => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ||
  ts.isGetAccessor(node) || ts.isSetAccessor(node);

/** The syntactic declaration of `name` visible at `from`, found by walking enclosing scopes. */
function declarationOf(name, from) {
  const bindsName = (binding) => {
    if (ts.isIdentifier(binding)) return binding.text === name ? binding : undefined;
    for (const element of binding.elements ?? []) {
      if (ts.isOmittedExpression(element)) continue;
      const found = bindsName(element.name);
      if (found) return found;
    }
  };
  for (let scope = from.parent; scope; scope = scope.parent) {
    if (isFunctionLike(scope)) {
      for (const parameter of scope.parameters) if (bindsName(parameter.name)) return { parameter, scope };
      if (scope.name && ts.isIdentifier(scope.name) && scope.name.text === name && !ts.isMethodDeclaration(scope))
        return { function: scope };
    }
    if (ts.isCatchClause(scope) && scope.variableDeclaration && bindsName(scope.variableDeclaration.name))
      return { caught: scope };
    if ((ts.isForOfStatement(scope) || ts.isForInStatement(scope) || ts.isForStatement(scope)) &&
        scope.initializer && ts.isVariableDeclarationList(scope.initializer))
      for (const declaration of scope.initializer.declarations)
        if (bindsName(declaration.name)) return { loop: scope, declaration };
    const statements = ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope) || ts.isCaseClause(scope) ||
      ts.isDefaultClause(scope) ? scope.statements : undefined;
    for (const statement of statements ?? []) {
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations) {
          const bound = bindsName(declaration.name);
          if (bound) return { variable: declaration, destructured: bound !== declaration.name };
        }
      if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement) ||
           ts.isModuleDeclaration(statement)) && statement.name?.text === name)
        return { declaration: statement };
      if (ts.isImportDeclaration(statement) && statement.importClause) {
        const clause = statement.importClause;
        if (clause.name?.text === name) return { import: "default", specifier: statement.moduleSpecifier.text };
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === name)
          return { import: "namespace", specifier: statement.moduleSpecifier.text };
        if (bindings && ts.isNamedImports(bindings) && bindings.elements.some((e) => e.name.text === name))
          return { import: "named", specifier: statement.moduleSpecifier.text };
      }
      if (ts.isImportEqualsDeclaration(statement) && statement.name.text === name) return { import: "equals" };
    }
    if (ts.isClassLike(scope) && scope.name?.text === name) return { declaration: scope };
  }
}

function initializerShape(init) {
  if (!init) return "no initializer";
  init = strip(init);
  if (ts.isAwaitExpression(init)) init = strip(init.expression);
  if (ts.isCallExpression(init)) {
    const callee = strip(init.expression);
    const text = ts.isPropertyAccessExpression(callee) ? `${callee.expression.getText?.() ?? ""}.${callee.name.text}` :
      ts.isIdentifier(callee) ? callee.text : "";
    if (text === "JSON.parse") return "JSON.parse result";
    if (text === "require") return "require() result";
    if (/^(?:Object\.(?:assign|create|freeze|fromEntries|entries|keys|values))$/.test(text)) return "Object.* builtin result";
    return "call result";
  }
  if (ts.isNewExpression(init)) return "new instance";
  if (ts.isObjectLiteralExpression(init)) return "object literal";
  if (ts.isArrayLiteralExpression(init)) return "array literal";
  if (ts.isPropertyAccessExpression(init) || ts.isElementAccessExpression(init)) return "member value";
  if (ts.isIdentifier(init)) return "alias of another name";
  if (isFunctionLike(init) || ts.isClassExpression(init)) return "function/class expression";
  if (ts.isConditionalExpression(init) || ts.isBinaryExpression(init)) return "conditional/logical expression";
  return "other expression";
}

const anyType = (type) => type && (type.kind === ts.SyntaxKind.AnyKeyword || type.kind === ts.SyntaxKind.UnknownKeyword);

/** Plain-language feature of a name (receiver root or callee). */
function nameOrigin(identifier, js) {
  const found = declarationOf(identifier.text, identifier);
  if (!found) return "undeclared global";
  if (found.import) return found.specifier && /^\.\.?\//.test(found.specifier) ? "imported binding (relative module)" :
    "imported binding (package or alias)";
  if (found.parameter) {
    const { parameter, scope } = found;
    if (anyType(parameter.type)) return "parameter typed any/unknown";
    if (parameter.type) return ts.isTypeReferenceNode(parameter.type) ? "parameter with named type" : "parameter with structural type";
    const callback = (ts.isArrowFunction(scope) || ts.isFunctionExpression(scope)) &&
      (ts.isCallExpression(scope.parent) || ts.isNewExpression(scope.parent)) && scope.parent.expression !== scope;
    if (callback) return "callback parameter (no annotation)";
    if (parameter.initializer) return "unannotated parameter with default";
    return js ? "unannotated parameter (JavaScript)" : "unannotated parameter (contextual or implicit any)";
  }
  if (found.caught) return "caught exception";
  if (found.loop) return ts.isForOfStatement(found.loop) ? "for-of element" : "loop variable";
  if (found.variable) {
    const variable = found.variable;
    if (anyType(variable.type)) return "variable typed any/unknown";
    if (variable.type) return "variable with declared type";
    const shape = initializerShape(variable.initializer);
    return `${found.destructured ? "destructured from " : "variable from "}${shape}`;
  }
  if (found.function) return "local function";
  if (found.declaration) return ts.isClassLike(found.declaration) ? "class name (static member)" :
    ts.isEnumDeclaration(found.declaration) ? "enum" : ts.isModuleDeclaration(found.declaration) ? "namespace" : "local function";
  return "other declaration";
}

function receiverFeature(receiver, js) {
  receiver = strip(receiver);
  if (receiver.kind === ts.SyntaxKind.ThisKeyword) {
    for (let up = receiver.parent; up; up = up.parent) {
      if (ts.isClassLike(up)) return "this in class";
      if (ts.isObjectLiteralExpression(up)) return "this in object literal";
      if (ts.isFunctionDeclaration(up) || ts.isFunctionExpression(up)) return "this in plain function";
    }
    return "this at top level";
  }
  if (receiver.kind === ts.SyntaxKind.SuperKeyword) return "super";
  if (ts.isIdentifier(receiver)) return nameOrigin(receiver, js);
  if (ts.isCallExpression(receiver)) return "result of a call (fluent/chained)";
  if (ts.isNewExpression(receiver)) return "new expression";
  if (ts.isElementAccessExpression(receiver)) return "indexed element";
  if (ts.isPropertyAccessExpression(receiver)) {
    let root = receiver;
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isNonNullExpression(root)) root = strip(root.expression);
    const inner = ts.isIdentifier(root) ? nameOrigin(root, js) : root.kind === ts.SyntaxKind.ThisKeyword ? "this" :
      ts.isCallExpression(root) ? "call result" : "expression";
    return `nested member of ${inner}`;
  }
  if (ts.isAwaitExpression(receiver)) return "awaited value";
  if (ts.isStringLiteralLike(receiver) || ts.isTemplateExpression(receiver)) return "string literal";
  if (ts.isArrayLiteralExpression(receiver)) return "array literal";
  if (ts.isObjectLiteralExpression(receiver)) return "object literal";
  return "other expression";
}

function siteFeature(source, start, end, kind, js) {
  let node = source, exact;
  outer: for (;;) {
    for (const child of node.getChildren(source)) {
      if (child.pos <= start && start < child.end) {
        node = child;
        if (node.getStart(source) === start && node.end === end && !exact) exact = node;
        continue outer;
      }
    }
    break;
  }
  // A link whose range is a whole expression (the callee is not a name).
  const expressionCallee = (n) => ts.isCallExpression(n) || ts.isElementAccessExpression(n) || ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || ts.isSatisfiesExpression?.(n) ||
    ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isConditionalExpression(n) || ts.isBinaryExpression(n) ||
    ts.isTaggedTemplateExpression(n);
  if (exact && expressionCallee(exact)) {
    const inner = strip(exact);
    if (ts.isCallExpression(inner)) return "call of a function returned by a call (f(a)(b))";
    if (ts.isElementAccessExpression(inner)) return "computed member call (obj[key]())";
    if (ts.isPropertyAccessExpression(inner)) return "call through a cast or parenthesized member";
    if (isFunctionLike(inner)) return "immediately invoked function expression";
    if (ts.isConditionalExpression(inner) || ts.isBinaryExpression(inner)) return "call of a conditional/logical expression";
    if (ts.isTaggedTemplateExpression(inner) || ts.isTemplateExpression(inner)) return "tagged template";
    return `expression callee (${ts.SyntaxKind[inner.kind]})`;
  }
  if (node.getStart(source) !== start) return "token not at start";
  const parent = node.parent;
  if (!parent) return "no syntax";
  if (kind === "imports" || ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent) ||
      ts.isExportSpecifier(parent) || ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) {
    const declaration = ts.findAncestor(node, (n) => ts.isImportDeclaration(n) || ts.isExportDeclaration(n) ||
      ts.isCallExpression(n) || ts.isImportTypeNode(n) || ts.isImportEqualsDeclaration(n));
    const spec = declaration?.moduleSpecifier ?? declaration?.arguments?.[0] ?? declaration?.argument?.literal ??
      declaration?.moduleReference?.expression;
    const text = spec && ts.isStringLiteralLike(spec) ? spec.text : undefined;
    const target = text === undefined ? "computed specifier" : /^\.\.?(?:\/|$)/.test(text) ? "relative path" :
      /^(?:node:|bun:|https?:|npm:|jsr:)/.test(text) ? "scheme specifier" : /^[#~@]\//.test(text) || text.startsWith("#") ? "path alias" :
        "bare package";
    const form = !declaration ? "import" : ts.isExportDeclaration(declaration) ? "re-export" :
      ts.isCallExpression(declaration) ? (declaration.expression.kind === ts.SyntaxKind.ImportKeyword ? "dynamic import()" : "require()") :
        ts.isImportTypeNode(declaration) ? "import type node" : "import";
    return `${form} of ${target}`;
  }
  if (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent) || ts.isJsxClosingElement(parent))
    return "JSX element tag";
  if (ts.isJsxAttribute(parent)) return "JSX attribute";
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    const use = ts.isCallExpression(parent.parent) && strip(parent.parent.expression) === parent ? "call" : "member";
    return `${use} through ${receiverFeature(parent.expression, js)}`;
  }
  if (ts.isQualifiedName(parent) && parent.right === node) return "qualified type name (A.B)";
  if (ts.isElementAccessExpression(parent)) return "computed member access";
  if (ts.isTypeReferenceNode(parent) || ts.isExpressionWithTypeArguments(parent) || ts.isTypeQueryNode(parent))
    return ts.isHeritageClause(parent.parent) ? "extends/implements clause" : "type reference";
  if (ts.isDecorator(parent) || ts.isDecorator(parent.parent)) return "decorator";
  if (ts.isNewExpression(parent) && parent.expression === node) return `new of ${nameOrigin(node, js)}`;
  if (ts.isCallExpression(parent) && strip(parent.expression) === node && ts.isIdentifier(node))
    return `bare call of ${nameOrigin(node, js)}`;
  if (ts.isTaggedTemplateExpression(parent)) return "tagged template";
  if (ts.isShorthandPropertyAssignment(parent)) return "shorthand property value";
  if (ts.isPropertyAssignment(parent) && parent.name === node) return "object literal property key";
  if (ts.isBindingElement(parent)) return "destructuring pattern element";
  if (ts.isIdentifier(node)) return `name reference to ${nameOrigin(node, js)}`;
  return `other (${ts.SyntaxKind[parent.kind]})`;
}

function scan(graph, repo, mode) {
  const db = new DatabaseSync(graph, { readOnly: true });
  const totals = { links: 0, level2: 0, moduleLinks: 0, js: 0, jsLevel2: 0, bundleLinks: 0, bundleLevel2: 0, assumes: {}, libraryFactsOnly: {} };
  const buckets = new Map();
  const ambiguous = { links: 0, closedNamed: 0, byReason: {} };
  const libraryCandidates = db.prepare("SELECT ecosystem,unit,symbol FROM graph_library_targets WHERE link=? AND role='candidate'");
  const checkoutCandidates = db.prepare("SELECT count(*) AS n FROM graph_candidates WHERE link=?");
  const sourceFor = db.prepare("SELECT json_extract(body,'$.text') AS text FROM graph_files WHERE path=?");
  const rows = db.prepare(`SELECT l.file,l.id,l.kind,l.resolution,l.body,t.unit,t.symbol,t.evidence FROM graph_links l
    LEFT JOIN graph_library_targets t ON l.resolution='library' AND t.link=l.id AND t.role='target'
    WHERE l.module='typescript' ORDER BY l.file`).iterate();
  let currentFile, text, sourceFile, lineStarts, bundle;
  try {
    for (const row of rows) {
      const { file, id, kind, resolution: outcome } = row;
      const { data = {}, range } = JSON.parse(row.body);
      const js = /\.[cm]?jsx?$/.test(file);
      if (file !== currentFile) {
        currentFile = file;
        text = sourceFor.get(file)?.text ?? "";
        sourceFile = undefined;
        lineStarts = [0];
        for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
        // The scoreboard's bundle scope (scripts/sweep/coverage-rules.mjs), per file.
        bundle = sourceScope(repo.id, file, text) === "bundle";
      }
      totals.links++;
      if (bundle) totals.bundleLinks++;
      if (js) totals.js++;
      const library = outcome === "library" ? storedLibraryIdentity({ file, resolution: outcome, library: row }) : null;
      const reasons = storedReasons(data);
      let level2 = outcome === "resolved" || library?.level === 2;
      if (!level2 && outcome === "library" && kind === "imports" && reasons.length === 0) { level2 = true; totals.moduleLinks++; }
      let candidates, checkout;
      if (outcome === "ambiguous") {
        candidates = libraryCandidates.all(id);
        checkout = checkoutCandidates.get(id).n;
        if (data.mergedGlobal === true && mergedGlobalLevel2(data, candidates, checkout)) level2 = true;
      }
      if (level2) {
        totals.level2++;
        if (js) totals.jsLevel2++;
        if (bundle) totals.bundleLevel2++;
        // Level 2 links that rest on a recorded convention (the price of removing it).
        for (const label of Array.isArray(data.assumes) ? data.assumes : [])
          totals.assumes[label] = (totals.assumes[label] ?? 0) + 1;
        if (library?.evidence) {
          const key = library.evidence === "declared-builtin" ? `declared-builtin ${library.unit}` : library.evidence;
          totals.libraryFactsOnly[key] = (totals.libraryFactsOnly[key] ?? 0) + 1;
        }
        continue;
      }
      if (outcome === "ambiguous") {
        // Every stored member names a target: a checkout symbol, or a library unit with a symbol.
        const named = candidates.every(({ unit, symbol }) => unit && symbol);
        const reason = reasons[0] ?? "(none)";
        const entry = ambiguous.byReason[reason] ??= { links: 0, closedNamed: 0, checkoutOnly: 0, withLibrary: 0, unitOnlyMember: 0 };
        ambiguous.links++; entry.links++;
        if (checkout + candidates.length >= 2 && named) { ambiguous.closedNamed++; entry.closedNamed++; }
        if (candidates.length === 0) entry.checkoutOnly++;
        else entry.withLibrary++;
        if (!named) entry.unitOnlyMember++;
      }
      let feature;
      if (!text) feature = "file text not stored";
      else if (!range) feature = "no source range";
      else {
        try {
          sourceFile ??= ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true,
            /\.[cm]?tsx$|\.jsx$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
          feature = siteFeature(sourceFile, range.start, range.end ?? range.start, kind, js);
        } catch (error) {
          feature = `classifier error: ${error.message.slice(0, 60)}`;
        }
      }
      const reason = reasons[0] ?? (outcome === "library" ? "(unit only)" : outcome === "ambiguous" ? "(candidate set)" : "(no reason)");
      let lo = 0, hi = lineStarts.length;
      const start = range?.start ?? 0;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (lineStarts[mid] <= start) lo = mid; else hi = mid; }
      const key = JSON.stringify([`${js ? "js" : "ts"}${bundle ? "-minified" : ""}`, kind, outcome, reason, feature]);
      const bucket = buckets.get(key) ?? { count: 0, only: 0, samples: [] };
      bucket.count++;
      // The only blocker: every stored reason is this one (fixing it alone resolves the link).
      if (new Set(reasons).size <= 1) bucket.only++;
      const rank = hash("sha256", `${repo.id}\0${id}`);
      if (bucket.samples.length < SAMPLES || rank < bucket.samples.at(-1).rank) {
        const sample = { rank, repo: repo.id, file, line: lo + 1, target: excerpt(JSON.parse(row.body).targetName ?? "", 80),
          code: excerpt(text.slice(lineStarts[lo], lineStarts[lo + 1] ?? text.length)), reasons };
        if (outcome === "ambiguous") sample.candidates = { checkout, library: candidates.length };
        bucket.samples.push(sample);
        bucket.samples.sort((a, b) => (a.rank < b.rank ? -1 : 1));
        if (bucket.samples.length > SAMPLES) bucket.samples.pop();
      }
      buckets.set(key, bucket);
    }
  } finally {
    db.close();
  }
  return { totals, ambiguous, buckets: [...buckets].map(([key, value]) => [...JSON.parse(key), value.count,
    value.samples.map(({ rank, ...sample }) => sample), value.only]) };
}

const result = { pins: [] };
for (const pin of pins) {
  const entry = { id: pin.id, commit: pin.commit };
  for (const mode of ["bare", "installed"]) {
    const attempt = attemptOf(mode, pin);
    if (!attempt?.path) { entry[mode] = attempt ? { outcome: attempt.outcome } : null; continue; }
    console.error(`${mode} ${pin.id}`);
    entry[mode] = { outcome: "finished", ...scan(join(attempt.path, "checkout/.pymtheg/rebuildable/graph.sqlite"), pin, mode) };
  }
  result.pins.push(entry);
}
writeFileSync(output, JSON.stringify(result));
