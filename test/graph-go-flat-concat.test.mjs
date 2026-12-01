// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import go from "../dist/graph/languages/go/index.js";
import { call, project } from "./fixtures/graph-go/harness.mjs";

const APPENDS = ' +\n\t"\\x00" /* descriptor bytes */ + `raw`'.repeat(350);

test("Go indexes long descriptor concatenations and retains operand links", async () => {
  const file = "p/descriptor.go";
  const source = [
    "package p",
    `const Descriptor = "header"${APPENDS}`,
    'func first() string { return "first" }',
    'func second() string { return "second" }',
    `func Joined(first func() string) string { return first() + second()${APPENDS} }`,
    "",
  ].join("\n");
  const parsed = await go.parse({ path: file, text: source });
  assert.equal(parsed.status, "clean");
  const joined = parsed.symbols.find((symbol) => symbol.name === "Joined");
  assert.ok(joined);
  assert.deepEqual(
    parsed.links
      .filter((link) => link.kind === "calls" && link.sourceKey === joined.key)
      .map((link) => source.slice(link.range.start, link.range.end)),
    ["first", "second"],
  );
  const { report, links } = await project({
    "go.mod": "module example.com/m\n\ngo 1.22\n",
    [file]: source,
    "p/use.go":
      "package p\nfunc Use() string { return Descriptor + Joined(first) }\n",
  });
  assert.deepEqual(report.failed, []);
  const local = call(links, file, "first");
  assert.equal(local.target, null);
  assert.equal(local.data.reason, "local");
  assert.equal(call(links, file, "second").target, `${file}:function:second`);
  assert.equal(
    call(links, "p/use.go", "Joined").target,
    `${file}:function:Joined`,
  );
});

test("a flat tail does not exempt genuinely nested operands from the Go walk limit", async () => {
  const cases = [
    `${'"a" + ('.repeat(600)}"z"${")".repeat(600)}`,
    `${"(".repeat(600)}"a"${' + "b")'.repeat(600)}`,
  ];
  for (const expression of cases) {
    const parsed = await go.parse({
      path: "p/descriptor.go",
      text: `package p\nconst Descriptor = ${expression}${APPENDS}\nfunc Good() {}\n`,
    });
    assert.equal(parsed.status, "failed");
    assert.match(
      parsed.diagnostics[0].message,
      /nesting deeper than 500 levels/,
    );
    assert.deepEqual(parsed.symbols, []);
    assert.deepEqual(parsed.links, []);
  }
});
