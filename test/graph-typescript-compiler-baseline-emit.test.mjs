// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import { heading, indexLinks, lines } from "./compiler-baseline-fixtures.mjs";

const baseline = "tsc/testdata/baselines/reference/compiler/case.js";
const witness = "tsc/testdata/tests/cases/compiler/case.ts";
const input = lines(
  "function answer(value: number) { return value; }",
  "answer(42);",
);
const output = lines("function answer(value) { return value; }", "answer(42);");
const transcript = (js = output) =>
  heading("//// [case.ts]", input, "", "//// [case.js]", js, "");
const annotated = input.replace(") {", "): number {");
const declaration = "declare function answer(value: number): number;";
const declarationInput = lines("// @declaration: true", annotated);
const declarationTranscript = (js = output, dts = declaration) =>
  heading(
    "//// [case.ts]",
    annotated,
    "",
    "//// [case.js]",
    js,
    "",
    "//// [case.d.ts]",
    dts,
    "",
  );

const calls = (links) =>
  links.filter(({ file, kind }) => file === baseline && kind === "calls");

test("captured input and exact emit establish separate program scopes", async () => {
  for (const [authored, fixture] of [
    [input, transcript()],
    [
      lines("// @target: esnext", input).replaceAll("\n", "\r\n"),
      transcript(lines('"use strict";', output)).replaceAll("\n", "\r\n"),
    ],
  ]) {
    const links = calls(
      await indexLinks({ [baseline]: fixture, [witness]: authored }),
    );
    assert.equal(links.length, 2);
    assert.ok(links.every(({ resolution }) => resolution === "resolved"));
    assert.ok(links.every(({ target }) => target?.startsWith(baseline + "#")));
    assert.equal(new Set(links.map(({ target }) => target)).size, 2);
    assert.ok(links.every(({ text }) => text === "answer"));
  }
});

test("the shared-scope check stands if input, layout or emit does not match", async () => {
  for (const [label, authored, fixture] of [
    ["missing", undefined, transcript()],
    ["edited source", input.replace("42", "43"), transcript()],
    ["edited emit", input, transcript(output.replace("42", "43"))],
    [
      "another input",
      lines("// @filename: case.ts", input, "// @filename: case.js", output),
      transcript(),
    ],
    ["matrix options", lines("// @target: es5,esnext", input), transcript()],
    ["unknown options", lines("// @fullEmitPaths: false", input), transcript()],
    [
      "path traversal",
      input,
      transcript().replace("compiler/case.ts", "compiler/../compiler/case.ts"),
    ],
  ]) {
    const files = { [baseline]: fixture };
    if (authored !== undefined) files[witness] = authored;
    const links = calls(await indexLinks(files));
    assert.equal(links.length, 2, label);
    assert.ok(
      links.every(
        ({ data }) => data?.reason === "compiler-baseline-shared-scope",
      ),
      label,
    );
  }
});

test("a declaration transcript separates scopes only after reproducing both outputs", async () => {
  const positive = calls(
    await indexLinks({
      [baseline]: declarationTranscript(),
      [witness]: declarationInput,
    }),
  );
  assert.equal(positive.length, 2);
  assert.ok(positive.every(({ resolution }) => resolution === "resolved"));
  assert.equal(new Set(positive.map(({ target }) => target)).size, 2);
  for (const [authored, fixture] of [
    [annotated, declarationTranscript()],
    [declarationInput, declarationTranscript(output.replace("42", "43"))],
    [
      declarationInput,
      declarationTranscript(
        output,
        declaration.replace(": number;", ": string;"),
      ),
    ],
    [
      declarationInput,
      declarationTranscript().replace("[case.d.ts]", "[foreign.d.ts]"),
    ],
    [declarationInput, declarationTranscript().split("//// [case.d.ts]")[0]],
  ]) {
    const links = calls(
      await indexLinks({ [baseline]: fixture, [witness]: authored }),
    );
    assert.equal(links.length, 2);
    assert.ok(
      links.every(
        ({ data }) => data?.reason === "compiler-baseline-shared-scope",
      ),
      fixture,
    );
  }
});

test("adding, editing and removing a witness refreshes the unchanged baseline", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-baseline-emit-"));
  const root = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "base");
  const registry = new LanguageRegistry([typescript]);
  const write = async (path, text) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  const outcomes = async (expected) => {
    await indexProject(root, registry, store);
    assert.deepEqual(
      calls(store.links()).map(({ resolution, data }) =>
        resolution === "resolved" ? resolution : data?.reason,
      ),
      [expected, expected],
    );
  };
  const shared = "compiler-baseline-shared-scope";
  try {
    await write(baseline, transcript());
    await outcomes(shared);
    await write(witness, input);
    await outcomes("resolved");
    await outcomes("resolved");
    await write(witness, input.replace("42", "43"));
    await outcomes(shared);
    await write(witness, input);
    await outcomes("resolved");
    await rm(join(root, witness));
    await outcomes(shared);
    await write(baseline, declarationTranscript());
    await outcomes(shared);
    await write(witness, declarationInput);
    await outcomes("resolved");
    await write(witness, annotated);
    await outcomes(shared);
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
