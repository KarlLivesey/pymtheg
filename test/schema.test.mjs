// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import ts from "typescript";
const schema = JSON.parse(readFileSync("docs/report.schema.json", "utf8"));
const validate = new Ajv({ allErrors: true }).compile(schema);
test("CLI JSON satisfies independent published schema for errors, unknowns and costs", () => {
  for (const file of [
    "examples/mvp/algorithm.pym",
    "examples/mvp/files-buggy.pym",
    "examples/mvp/checkout.pym",
  ]) {
    const p = spawnSync(
      process.execPath,
      ["dist/cli/main.js", "check", file, "--format", "json"],
      { encoding: "utf8" },
    );
    assert.ifError(p.error);
    const r = JSON.parse(p.stdout);
    assert.equal(validate(r), true, JSON.stringify(validate.errors));
    for (const property of r.results)
      assert.equal(property.scope.snapshotHash, r.snapshot.id);
  }
});
test("schema rejects incomplete evidence dressed up as established", () => {
  const p = spawnSync(
      process.execPath,
      [
        "dist/cli/main.js",
        "check",
        "examples/mvp/algorithm.pym",
        "--format",
        "json",
      ],
      { encoding: "utf8" },
    ),
    r = JSON.parse(p.stdout);
  r.results[0].completion = "incomplete";
  r.results[0].outcome = "established";
  assert.equal(validate(r), false);
});
test("the schema knows all that a finding can be about, with its fields", () => {
  // As the source declares it: a kind that is new there is asked for here.
  const declared = new Map();
  const visit = (node) => {
    if (ts.isTypeLiteralNode(node) || ts.isInterfaceDeclaration(node)) {
      const fields = node.members.filter(ts.isPropertySignature),
        kind = fields.find(({ name }) => name.getText() === "kind")?.type;
      if (kind && ts.isLiteralTypeNode(kind))
        declared.set(kind.literal.text, {
          fields: fields.map(({ name }) => name.getText()).sort(),
          required: fields
            .filter(({ questionToken }) => !questionToken)
            .map(({ name }) => name.getText())
            .sort(),
        });
    }
    ts.forEachChild(node, visit);
  };
  const path = "src/shared/finding.ts";
  visit(
    ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    ),
  );
  assert.ok(declared.has("covers-outcome") && declared.has("not-tried"));
  assert.deepEqual(
    new Map(
      schema.definitions.about.oneOf.map(({ properties, required }) => [
        properties.kind.const,
        {
          fields: Object.keys(properties).sort(),
          required: [...required].sort(),
        },
      ]),
    ),
    declared,
  );
});
