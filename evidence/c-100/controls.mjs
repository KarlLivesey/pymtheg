import assert from "node:assert/strict";
import ts from "typescript";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
const [scratch, dist] = process.argv.slice(2),
  load = (p) => import(pathToFileURL(join(dist, p)));
const { indexProject, LanguageRegistry, SqliteGraphStore } =
  await load("graph/index.js");
const { default: typescript } = await load(
  "graph/languages/typescript/index.js",
);
const { projectModel, fromVirtual, releaseLibraryFiles } = await load(
  "graph/languages/typescript/project.js",
);
const { DependencyInputs } = await load("graph/dependency-inputs.js");
const variants = {
  "missing-base": {
    code: "class Parser extends MissingRuntime { own() {} run() { this.match(); this.own(); } }\nexport {Parser};",
  },
  "written-base": {
    code: "class Runtime { match() {} } class Parser extends Runtime { run() { this.match(); } }\nexport {Parser};",
  },
  "missing-member": {
    code: "class Parser { run() { this.match(); } }\nexport {Parser};",
  },
  "plain-plugin": {
    code: 'export default { plugins: [{ buildStart() { this.warn("x"); } }] };',
  },
  "typed-plugin": {
    code: '/** @type {import("./api.js").Options} */\nconst options = { plugins: [{ buildStart() { this.warn("x"); } }] }; export default options;',
  },
  "explicit-js-this": {
    code: '/** @this {import("./api.js").Context} */\nfunction hook() { this.warn("x"); const arrow = () => this.warn("x"); function nested() { this.warn("x"); } } export {hook};',
  },
  "explicit-ts-this": {
    extension: "ts",
    code: 'import type {Context} from "./api.js";\nexport function hook(this: Context) { this.warn("x"); const arrow = () => this.warn("x"); function nested() { this.warn("x"); } }',
  },
  "rebound-plugin": {
    code: 'const plugin = { buildStart() { this.warn("x"); } }; const a = { warn() {} }; const b = { warn() {} }; plugin.buildStart.call(a); plugin.buildStart.call(b); export {plugin};',
  },
  "missing-context-import": {
    extension: "ts",
    code: 'import type {Context} from "./absent.js"; export function hook(this: Context) { this.warn("x"); }',
  },
  "ambiguous-base": {
    extension: "ts",
    code: "class A { match() {} } class B { match() {} } declare const Runtime: typeof A | typeof B; class Parser extends Runtime { run() { this.match(); } } export {Parser};",
  },
  "failed-base": {
    code: 'import {Runtime} from "./broken"; class Parser extends Runtime { run() { this.match(); } } export {Parser};',
    extra: { "src/broken.ts": "export class Runtime { match(\n" },
  },
  "written-base-with-unrelated-failed-script": {
    code: "class Runtime { match() {} } class Parser extends Runtime { run() { this.match(); } } export {Parser};",
    extra: { "src/broken.js": "function unrelated(\n" },
  },
};
const results = [];
for (const [name, fixture] of Object.entries(variants))
  for (const checkJs of [false, true]) {
    const root = join(scratch, "controls", name + "-" + checkJs),
      ext = fixture.extension ?? "js",
      path = "src/main." + ext;
    const contents = {
      "package.json": '{"type":"module"}',
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          allowJs: true,
          checkJs,
          strict: false,
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
        },
        include: ["src"],
      }),
      "src/api.ts":
        "export interface Context { warn(message: string): void; } export interface Plugin { buildStart(this: Context): void; } export interface Options { plugins: Plugin[]; }",
      [path]: fixture.code,
      ...fixture.extra,
    };
    for (const [p, text] of Object.entries(contents)) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), text);
    }
    const store = new SqliteGraphStore(
      join(root, "graph.sqlite"),
      "c100-controls",
    );
    const report = await indexProject(
      root,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(
      [...report.errors, ...report.analysisErrors, ...report.resolutionErrors],
      [],
    );
    const calls = store
      .moduleLinks("typescript")
      .filter(
        (l) =>
          l.file === path &&
          l.kind === "calls" &&
          l.targetName.startsWith("this."),
      )
      .map((l) => ({
        name: l.targetName,
        range: l.range,
        resolution: l.resolution,
        data: l.data,
        target: l.targetId ? store.getSymbol(l.targetId)?.identity : undefined,
        libraries: l.libraries,
      }));
    store.close();
    const files = Object.entries(contents)
        .filter(([p]) => p.startsWith("src/"))
        .map(([path, text]) => ({ path, text })),
      contexts = Object.entries(contents)
        .filter(([p]) => !p.startsWith("src/"))
        .map(([path, text]) => ({ path, text }));
    const model = projectModel(
        files,
        contexts,
        new DependencyInputs(root, "typescript"),
      ),
      group = model.groups.find((g) => g.config === "tsconfig.json");
    const program = ts.createProgram({
        rootNames: group.roots,
        options: group.options,
        host: model.host(group),
      }),
      checker = program.getTypeChecker(),
      source = program.getSourceFile("/" + path),
      observations = [];
    function visit(n) {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      ) {
        const e = n.expression,
          t = checker.getTypeAtLocation(e.expression),
          s = checker.getSymbolAtLocation(e.name),
          p = checker.getPropertyOfType(t, e.name.text);
        observations.push({
          name: e.getText(source),
          receiver: checker.typeToString(t),
          typeFlags: t.flags,
          symbolDeclarations: (s?.declarations ?? []).map((d) => ({
            file: fromVirtual(d.getSourceFile().fileName),
            kind: ts.SyntaxKind[d.kind],
            name: d.name?.getText(),
          })),
          propertyDeclarations: (p?.declarations ?? []).map((d) => ({
            file: fromVirtual(d.getSourceFile().fileName),
            kind: ts.SyntaxKind[d.kind],
            name: d.name?.getText(),
          })),
        });
      }
      ts.forEachChild(n, visit);
    }
    visit(source);
    results.push({
      case: name,
      checkJs,
      failed: report.failed,
      calls,
      observations,
    });
    releaseLibraryFiles();
  }
for (const row of results) {
  if (row.case === "missing-base") {
    assert.equal(
      row.calls.find((r) => r.name === "this.match").resolution,
      "unresolved",
    );
    assert.equal(
      row.calls.find((r) => r.name === "this.own").resolution,
      "resolved",
    );
  }
  if (row.case === "written-base")
    assert.equal(row.calls[0].resolution, "resolved");
  if (row.case === "missing-member")
    assert.equal(row.calls[0].resolution, "unresolved");
  if (row.case === "failed-base")
    assert.equal(row.calls[0].resolution, "unresolved");
}
writeFileSync(join(scratch, "controls.json"), JSON.stringify(results, null, 2));
console.log(
  JSON.stringify(
    results.map((r) => ({
      case: r.case,
      checkJs: r.checkJs,
      calls: r.calls.map((c) => ({
        name: c.name,
        resolution: c.resolution,
        reason: c.data?.reason,
      })),
      receivers: r.observations.map((o) => o.receiver),
    })),
  ),
);
