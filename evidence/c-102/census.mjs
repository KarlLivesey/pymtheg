import ts from "typescript";
import { DatabaseSync } from "node:sqlite";
import { join, posix } from "node:path";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  lstatSync,
  readlinkSync,
} from "node:fs";
import { createHash } from "node:crypto";
const [input, out] = process.argv.slice(2),
  root = join(input, "checkout"),
  db = new DatabaseSync(join(root, ".pymtheg/rebuildable/graph.sqlite"), {
    readOnly: true,
  });
const files = new Map(
  db
    .prepare("SELECT path,body FROM graph_files")
    .all()
    .map((r) => {
      const f = JSON.parse(r.body);
      return [
        r.path,
        { path: r.path, text: f.text, hash: f.hash, metadata: f.result.data },
      ];
    }),
);
const texts = new Map(
  [...files].map(([p, f]) => [
    "/" + p,
    ts.createSourceFile("/" + p, f.text, ts.ScriptTarget.Latest, true),
  ]),
);
const host = {
  getSourceFile: (p) => texts.get(p),
  getDefaultLibFileName: () => "/lib.d.ts",
  writeFile() {},
  getCurrentDirectory: () => "/",
  getDirectories: () => [],
  fileExists: (p) => texts.has(p),
  readFile: (p) => files.get(p.slice(1))?.text,
  getCanonicalFileName: (p) => p,
  useCaseSensitiveFileNames: () => true,
  getNewLine: () => "\n",
};
const program = ts.createProgram({
    rootNames: [...texts.keys()],
    options: {
      noLib: true,
      noResolve: true,
      allowJs: true,
      checkJs: true,
      target: ts.ScriptTarget.ESNext,
    },
    host,
  }),
  checker = program.getTypeChecker();
const writes = new Set();
for (const sf of texts.values()) {
  function visit(n) {
    if (ts.isIdentifier(n) && ts.getAssignmentTargetKind(n)) {
      const s = checker.getSymbolAtLocation(n);
      if (s) writes.add(s);
    }
    ts.forEachChild(n, visit);
  }
  visit(sf);
}
const nativeRequires = new Set();
for (const r of db
  .prepare("SELECT file,body FROM graph_links WHERE kind='imports'")
  .iterate()) {
  const l = JSON.parse(r.body);
  if (l.data?.require && typeof l.data.specifier === "string")
    nativeRequires.add(
      JSON.stringify([r.file, l.range.start, l.range.end, l.data.specifier]),
    );
}
function unwrap(n) {
  while (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isNonNullExpression(n) ||
    ts.isAwaitExpression(n)
  )
    n = n.expression;
  return n;
}
function origin(node, seen = new Set()) {
  const n = unwrap(node);
  if (
    ts.isCallExpression(n) &&
    n.arguments.length === 1 &&
    ts.isStringLiteralLike(n.arguments[0]) &&
    nativeRequires.has(
      JSON.stringify([
        n.getSourceFile().fileName.slice(1),
        n.arguments[0].getStart(),
        n.arguments[0].end,
        n.arguments[0].text,
      ]),
    )
  )
    return {
      specifier: n.arguments[0].text,
      imported: "*",
      binding: "(recorded require)",
      through: ["recorded-require"],
    };
  if (
    ts.isCallExpression(n) &&
    n.expression.kind === ts.SyntaxKind.ImportKeyword &&
    n.arguments.length === 1 &&
    ts.isStringLiteralLike(n.arguments[0])
  )
    return {
      specifier: n.arguments[0].text,
      imported: "*",
      binding: "(dynamic import)",
      through: ["dynamic-import"],
    };
  if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
    const o = origin(n.expression, seen);
    return o
      ? {
          ...o,
          through: [
            ...o.through,
            "member:" +
              (ts.isPropertyAccessExpression(n)
                ? n.name.text
                : ts.isStringLiteralLike(n.argumentExpression)
                  ? n.argumentExpression.text
                  : "(computed)"),
          ],
        }
      : undefined;
  }
  if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
    const o = origin(n.expression, seen);
    return o ? { ...o, through: [...o.through, "call"] } : undefined;
  }
  if (!ts.isIdentifier(n)) return undefined;
  const s = checker.getSymbolAtLocation(n);
  if (!s || writes.has(s) || seen.has(s)) return undefined;
  seen.add(s);
  const ds = s.declarations ?? [];
  if (ds.length !== 1) return undefined;
  const d = ds[0];
  let imp = d;
  while (imp && !ts.isImportDeclaration(imp)) imp = imp.parent;
  if (imp && ts.isStringLiteralLike(imp.moduleSpecifier))
    return {
      specifier: imp.moduleSpecifier.text,
      imported: ts.isImportSpecifier(d)
        ? (d.propertyName ?? d.name).text
        : ts.isNamespaceImport(d)
          ? "*"
          : "default",
      binding: n.text,
      through: [],
    };
  if (
    ts.isBindingElement(d) &&
    ts.isObjectBindingPattern(d.parent) &&
    ts.isVariableDeclaration(d.parent.parent) &&
    d.parent.parent.initializer &&
    d.parent.parent.parent.flags & ts.NodeFlags.Const &&
    (!d.propertyName ||
      ts.isIdentifier(d.propertyName) ||
      ts.isStringLiteralLike(d.propertyName))
  ) {
    const o = origin(d.parent.parent.initializer, seen);
    if (o?.imported === "*")
      return {
        ...o,
        imported: (d.propertyName ?? d.name).text,
        through: [...o.through, "destructuring"],
      };
  }
  if (
    ts.isVariableDeclaration(d) &&
    d.initializer &&
    d.parent.flags & ts.NodeFlags.Const
  ) {
    const o = origin(d.initializer, seen);
    return o
      ? { ...o, through: [...o.through, "const-initializer"] }
      : undefined;
  }
  return undefined;
}
function provider(file, spec) {
  const name = spec.startsWith("@")
    ? spec.split("/").slice(0, 2).join("/")
    : spec.split("/")[0];
  if (
    !name ||
    spec.startsWith(".") ||
    spec.startsWith("/") ||
    spec.includes(":")
  )
    return { kind: "non-package", name };
  let dir = posix.dirname(file),
    trace = [];
  for (;;) {
    const entry = posix.join(dir, "node_modules", name),
      p = join(root, entry);
    let link;
    try {
      if (lstatSync(p).isSymbolicLink())
        link = posix.normalize(
          posix.join(posix.dirname(entry), readlinkSync(p)),
        );
    } catch {}
    const exists = existsSync(p);
    const shadow = [".js", ".json", ".node", ".d.ts"].find((ext) =>
      existsSync(p + ext),
    );
    if (shadow)
      return { kind: "file-provider", name, selected: entry + shadow, trace };
    if (link || exists) trace.push({ entry, link, exists });
    if (exists) {
      let manifest;
      try {
        manifest = JSON.parse(readFileSync(join(p, "package.json")));
      } catch {}
      return {
        kind: manifest ? "present-provider" : "opaque-provider",
        name,
        selected: entry,
        manifestName: manifest?.name,
        trace,
      };
    }
    if (dir === ".") break;
    dir = posix.dirname(dir);
  }
  const missing = trace.filter((r) => r.link === "drizzle-orm/dist");
  return {
    kind: missing.length ? "absent-drizzle-dist" : "no-provider",
    name,
    trace,
  };
}
const byFile = new Map();
for (const r of db
  .prepare(
    "SELECT id,file,body FROM graph_links WHERE kind='calls' AND resolution='unresolved' AND json_extract(body,'$.data.reason')='external-package'",
  )
  .iterate()) {
  const l = JSON.parse(r.body),
    a = byFile.get(r.file) ?? [];
  a.push({ ...l, id: r.id });
  byFile.set(r.file, a);
}
const rows = [],
  stats = {},
  names = {},
  projects = {};
for (const [file, links] of byFile) {
  const sf = texts.get("/" + file),
    at = new Map();
  function visit(n) {
    if (
      ts.isCallExpression(n) ||
      ts.isNewExpression(n) ||
      ts.isTaggedTemplateExpression(n)
    ) {
      const e = unwrap(ts.isTaggedTemplateExpression(n) ? n.tag : n.expression),
        site = ts.isPropertyAccessExpression(e) ? e.name : e;
      at.set(`${site.getStart(sf)}:${site.end}`, n);
    }
    ts.forEachChild(n, visit);
  }
  visit(sf);
  for (const l of links) {
    const call = at.get(`${l.range.start}:${l.range.end}`),
      o = call
        ? origin(
            ts.isTaggedTemplateExpression(call) ? call.tag : call.expression,
          )
        : undefined,
      p = o ? provider(file, o.specifier) : undefined;
    const category = !o
      ? "unattributed"
      : p.kind === "absent-drizzle-dist" && p.name === "drizzle-orm"
        ? "absent-drizzle-dist"
        : p.kind === "absent-drizzle-dist"
          ? "wrong-name-link"
          : p.kind === "present-provider"
            ? "present-provider"
            : p.kind;
    let unresolvedOrigin;
    if (!o && call) {
      let n = unwrap(
        ts.isTaggedTemplateExpression(call) ? call.tag : call.expression,
      );
      while (
        ts.isPropertyAccessExpression(n) ||
        ts.isElementAccessExpression(n) ||
        ts.isCallExpression(n)
      ) {
        n = unwrap(n.expression);
      }
      if (ts.isIdentifier(n)) {
        const s = checker.getSymbolAtLocation(n),
          d = s?.declarations?.[0];
        unresolvedOrigin = {
          root: n.text,
          written: !!s && writes.has(s),
          declarations: s?.declarations?.length ?? 0,
          declarationKind: d ? ts.SyntaxKind[d.kind] : undefined,
          bindingParentKind: d?.parent?.parent
            ? ts.SyntaxKind[d.parent.parent.kind]
            : undefined,
          holderInitializerKind: d?.parent?.parent?.initializer
            ? ts.SyntaxKind[d.parent.parent.initializer.kind]
            : undefined,
          holderFlags: d?.parent?.parent?.parent?.flags,
          initializerKind: d?.initializer
            ? ts.SyntaxKind[d.initializer.kind]
            : undefined,
        };
      }
    }
    const row = {
      unresolvedOrigin,
      id: l.id,
      file,
      range: l.range,
      name: l.targetName,
      project: files.get(file).metadata?.project,
      category,
      origin: o,
      provider: p,
      data: l.data,
    };
    rows.push(row);
    stats[category] = (stats[category] ?? 0) + 1;
    names[l.targetName] = (names[l.targetName] ?? 0) + 1;
    projects[row.project ?? "(none)"] =
      (projects[row.project ?? "(none)"] ?? 0) + 1;
  }
}
const hash = (q) =>
  createHash("sha256")
    .update(JSON.stringify(db.prepare(q).all()))
    .digest("hex");
const summary = {
  pin: "3bcb6a27ec1f4f1602aeeb0af2f5aec61010d72d",
  externalPackageCalls: rows.length,
  categories: stats,
  names: Object.entries(names)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20),
  projects,
  sourceInventorySha256: hash(
    "SELECT path,json_extract(body,'$.hash') hash FROM graph_files ORDER BY path",
  ),
  contextInventorySha256: hash("SELECT * FROM graph_contexts ORDER BY path"),
};
writeFileSync(out + ".json", JSON.stringify(summary, null, 2));
writeFileSync(out + ".rows.json", JSON.stringify(rows));
console.log(JSON.stringify(summary));
db.close();
