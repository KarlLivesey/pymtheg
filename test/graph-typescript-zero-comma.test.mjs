// SPDX-License-Identifier: MIT
// C-88: the detached call form, its guards, and in-file namespace aliases.
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { graph } from "./zero-comma-fixture.mjs";
test("C-88: installed declared namespaces gain a target at the full written site; checkout namespaces stay open", async (t) => {
  const source =
    'var ns = require("./api");\nvar runtime = require("runtime");\n(0, ns.called)();\n(0, runtime.jsx)({});\n(0, Math.max)(1, 2);\n';
  const { at } = await graph(t, source);
  const direct = at("(0, ns.called)");
  assert.equal(direct.resolution, "unresolved");
  assert.equal(direct.targetName, "(expression)");
  const library = at("(0, runtime.jsx)");
  assert.equal(library.resolution, "library");
  assert.equal(library.targetName, "(expression)");
  assert.equal(library.libraries[0].unit, "runtime");
  assert.equal(library.libraries[0].symbol, "jsx");
  assert.equal(at("(0, Math.max)").resolution, "unresolved");
});
test("C-88: effectful, unsupported and nonordinary callees keep their prior open outcome", async (t) => {
  const source =
    'var ns = require("./api");\nfunction effect() {}\n(effect(), ns.called)();\nnew (0, ns.C)();\n(0, ns.called)`tag`;\n(0, ns["called"])();\n(0, ns.called)?.();\n(0, ns?.called)();\n(1, ns.called)();\n((0), ns.called)();\n(0, 0, ns.called)();\n(0x0, ns.called)();\nconst f = () => ns.called; f()();\n(0, f().called)();\n';
  const { calls, at } = await graph(t, source);
  const commaCalls = calls.filter(
    (l) =>
      l.targetName === "(expression)" &&
      source.slice(l.range.start, l.range.end).includes(","),
  );
  assert.equal(commaCalls.length, 11);
  for (const call of commaCalls)
    assert.equal(
      call.resolution,
      "unresolved",
      source.slice(call.range.start, call.range.end),
    );
  assert.equal(at("f()").resolution, "unresolved");
  assert.equal(
    calls.find((l) => l.targetName === "effect").resolution,
    "resolved",
  );
  assert.ok(
    calls.some(
      (l) => l.targetName === "(expression)" && l.resolution === "unresolved",
    ),
  );
});
test("C-88: dynamic receivers, scope and rebinding do not gain a target", async (t) => {
  const source =
    'var runtime = require("runtime");\nruntime = globalThis.unknown;\n(0, runtime.jsx)();\nfunction f(anything) { (0, anything.jsx)(); }\nwith ({}) { (0, runtime.jsx)(); }\n';
  const { calls } = await graph(t, source);
  const zero = calls.filter((l) => l.targetName === "(expression)");
  assert.equal(zero.length, 3);
  for (const l of zero) assert.equal(l.resolution, "unresolved");
});
test("C-88: union ambiguity and failed declarations remain guarded", async (t) => {
  const source =
    'const { value, missing } = require("./types");\n(0, value.run)();\n(0, missing.run)();\n';
  const { at, report } = await graph(t, source, {
    "src/types.ts":
      'import { Broken } from "./broken";\nexport declare const missing: Broken;\nexport declare const value: { run(): void } | { run(): void };\n',
    "src/broken.ts": "export interface Broken { run(\n",
  });
  assert.ok(report.failed.length >= 1);
  assert.equal(at("(0, value.run)").resolution, "ambiguous");
  const failed = at("(0, missing.run)");
  assert.equal(failed.resolution, "unresolved");
  assert.equal(failed.data.reason, "invalid-code");
});

test("C-88: member writes, global rebinding and direct eval do not become named calls", async (t) => {
  const source =
    'var runtime = require("runtime");\nruntime.jsx = globalThis.unknown;\n(0, runtime.jsx)();\nMath = globalThis.unknown;\n(0, Math.max)();\n';
  const { at } = await graph(t, source);
  assert.equal(at("(0, runtime.jsx)").resolution, "unresolved");
  assert.equal(at("(0, Math.max)").resolution, "unresolved");
  const evaluated = await graph(
    t,
    'var runtime = require("runtime");\neval("runtime = anything");\n(0, runtime.jsx)();\n',
  );
  assert.equal(evaluated.at("(0, runtime.jsx)").resolution, "unresolved");
});

test("C-88: a write beneath the receiver namespace stays open", async (t) => {
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nruntime.nested.jsx = globalThis.unknown;\n(0, runtime.nested.jsx)();\n',
  );
  assert.equal(at("(0, runtime.nested.jsx)").resolution, "unresolved");
});

test("C-88: a rebound const alias does not bypass its binding write", async (t) => {
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nconst alias = runtime;\nalias = globalThis.unknown;\n(0, alias.jsx)();\n',
  );
  assert.equal(at("(0, alias.jsx)").resolution, "unresolved");
});

test("C-88: mutable namespace aliases cannot hide object writes", async (t) => {
  for (const setup of [
    "var alias = runtime;",
    "let alias = runtime;",
    "var alias; alias = runtime;",
    "var alias = runtime.nested;",
  ]) {
    const { at } = await graph(
      t,
      `var runtime = require("runtime");\n${setup}\nalias.jsx = globalThis.unknown;\n(0, runtime.jsx)();\n`,
    );
    assert.equal(at("(0, runtime.jsx)").resolution, "unresolved", setup);
  }
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nvar alias = runtime; alias = globalThis.unknown;\n(0, runtime.jsx)();\n',
  );
  assert.equal(at("(0, runtime.jsx)").resolution, "library");
});

test("C-88: escaped namespace objects and sharing aliases stay open", async (t) => {
  for (const escape of [
    "function mutate(x) { x.jsx = replacement; } mutate(runtime);",
    "const holder = { x: runtime }; holder.x.jsx = replacement;",
    "const alias = runtime; function mutate(x) { x.jsx = replacement; } mutate(alias);",
    "let alias; alias = runtime; const holder = [alias]; holder[0].jsx = replacement;",
    "class Holder { field = runtime; } const holder = new Holder(); holder.field.jsx = replacement;",
    "function expose() { return runtime; } expose().jsx = replacement;",
    "module.exports = runtime;",
    "export { runtime };",
    "export const exported = runtime;",
    'Reflect.set(runtime, "jsx", replacement);',
    'const alias = runtime; Object.defineProperty(alias, "jsx", { value: replacement });',
    "const nested = { x: runtime.nested }; nested.x.jsx = replacement;",
    "var alias = runtime || {}; alias.jsx = replacement;",
    "var alias = globalThis.condition ? runtime : {}; alias.jsx = replacement;",
    "var alias = (0, runtime); alias.jsx = replacement;",
    "var [alias] = [runtime]; alias.jsx = replacement;",
  ]) {
    await t.test(escape, async (sub) => {
      const { at } = await graph(
        sub,
        `var runtime = require("runtime");\nconst replacement = globalThis.unknown;\n${escape}\n(0, runtime.jsx)();\n`,
      );
      assert.equal(at("(0, runtime.jsx)").resolution, "unresolved");
    });
  }
});

test("C-88: member uses and binding-only alias reassignment preserve the namespace", async (t) => {
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nvar alias = runtime;\nconst used = runtime.jsx; used(); consume(used); consume(runtime.jsx);\nalias = globalThis.unknown;\n(0, runtime.jsx)();\n',
  );
  assert.equal(at("(0, runtime.jsx)").resolution, "library");
});

test("C-88: an escaped callable namespace member stays open", async (t) => {
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nfunction mutate(x) { x.jsx = globalThis.unknown; }\nmutate(runtime.factory);\n(0, runtime.factory.jsx)();\n',
    {
      "node_modules/runtime/index.d.ts":
        "export declare function factory(): void;\nexport declare namespace factory { function jsx(): object; }\n",
    },
  );
  assert.equal(at("(0, runtime.factory.jsx)").resolution, "unresolved");
});

test("C-88: global namespace member aliases do not hide escapes or writes", async (t) => {
  for (const setup of [
    "globalThis.Math.max = globalThis.unknown;",
    "const alias = globalThis.Math; alias.max = globalThis.unknown;",
    "function mutate(x) { x.max = globalThis.unknown; } mutate(globalThis.Math);",
  ]) {
    const { at } = await graph(t, setup + "\n(0, Math.max)();\n");
    assert.equal(at("(0, Math.max)").resolution, "unresolved", setup);
  }
});
