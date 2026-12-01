// SPDX-License-Identifier: MIT
// Summarize the controlled fixture's exact SCIP and rustc THIR observations.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSymbol, readScip } from "../../dist/graph/languages/rust/scip.js";

const root = process.argv[2];
const source = readFileSync(join(root, "project/probe/src/lib.rs"), "utf8");
const lines = source.split("\n");
const docs = readScip(readFileSync(join(root, "index.scip"))).filter(
  (doc) => doc.path === "probe/src/lib.rs",
);
assert.equal(docs.length, 1);
const occurrences = docs[0].occurrences;
const plain = readFileSync(join(root, "thir-tree.txt"), "utf8");
const tests = readFileSync(join(root, "test-thir-tree.txt"), "utf8");
const hygiene = readFileSync(join(root, "expanded,hygiene.txt"), "utf8");
const expansion = JSON.parse(readFileSync(join(root, "lsp-receipt.json")));
const exact = (line, name) => {
  const start = lines[line].indexOf(name);
  assert.ok(start >= 0);
  return occurrences
    .filter(
      ({ range }) =>
        range[0] === line &&
        range[2] === line &&
        range[1] === start &&
        range[3] === start + name.length,
    )
    .map(({ roles, symbol }) => {
      const parsed = parseSymbol(symbol);
      return {
        kind: parsed.kinds.at(-1),
        crate: parsed.crate,
        target: parsed.path.join("::"),
        definition: Boolean(roles & 1),
      };
    });
};

function calls(thir, owner, written) {
  const body = thir
    .split(/(?=^DefId\()/m)
    .filter((part) =>
      new RegExp(
        `^DefId\\(\\d+:\\d+ ~ attribute_witness\\[[0-9a-f]+\\]::${owner}::run(?:#\\d+)?\\):`,
      ).test(part),
    );
  if (!body.length) return null;
  const directCall =
    /\bCall\s*\{\s*ty: FnDef\(DefId\(\d+:\d+ ~ attribute_witness\[[0-9a-f]+\]::([\w:]+)\), \[\]\)\s*from_hir_call: true\s*fn_span: probe\/src\/lib\.rs:(\d+):(\d+): (\d+):(\d+) \(#(\d+)\)/g;
  return body
    .flatMap((part) => [...part.matchAll(directCall)])
    .map(([, target, a, b, c, d, h]) => ({
      target,
      span: [a, b, c, d].map(Number),
      context: Number(h),
    }))
    .filter(({ span }) => span[0] === written + 1 && span[2] === written + 1);
}

const expected = {
  retained: ["left::chosen"],
  rebound: ["right::chosen"],
  removed: [],
  rewritten: ["replacement"],
  duplicated: ["left::chosen", "right::chosen"],
  native: ["left::chosen"],
  shadowed: [],
};
const results = {};
for (const [name, expectedCalls] of Object.entries(expected)) {
  const start = lines.findIndex((line) => line.startsWith(`pub mod ${name} `));
  const attr = lines.findIndex(
    (line, index) =>
      index > start && /^\s*#\[/.test(line) && !/^\s*#\[cfg\(/.test(line),
  );
  const written = lines.findIndex(
    (line, index) => index > attr && /fn run\(\).*\bchosen\(\)/.test(line),
  );
  const attrName = /[a-z_]+(?=\])/.exec(lines[attr])[0];
  const thir = calls(name === "native" ? tests : plain, name, written);
  assert.deepEqual(
    thir.map((call) => call.target),
    expectedCalls,
  );
  results[name] = {
    attr: exact(attr, attrName),
    writtenCall: exact(written, "chosen"),
    thir,
    expansion: expansion[name],
  };
}
assert.equal(calls(plain, "native"), null);
const nativeOwnerNames = [
  ...tests.matchAll(
    /^DefId\(\d+:\d+ ~ attribute_witness\[[0-9a-f]+\]::native::(run(?:#\d+)?)\):/gm,
  ),
].map(([, name]) => name);
assert.deepEqual(nativeOwnerNames, ["run", "run#1"]);
for (const name of ["removed", "rewritten", "duplicated", "shadowed"]) {
  assert.deepEqual(
    results[name].writtenCall.map(({ target }) => target),
    ["left::chosen"],
  );
}
assert.deepEqual(
  results.duplicated.thir[0].span,
  results.duplicated.thir[1].span,
);
assert.equal(
  results.duplicated.thir[0].context,
  results.duplicated.thir[1].context,
);
assert.deepEqual(
  results.rebound.writtenCall.map(({ target }) => target),
  ["right::chosen"],
);
assert.equal(results.retained.attr[0].target, "keep");
assert.equal(results.rebound.attr[0].target, "rebind");
assert.equal(results.native.attr[0].target, "macros::builtin::test");
assert.equal(results.shadowed.attr[0].target, "erase");
const helperLine = lines.findIndex((line) =>
  line.startsWith("#[receipt_helper]"),
);
const helperTypeLine = lines.findIndex((line) =>
  line.startsWith("pub struct HelperWitness"),
);
const helper = {
  registeredName: exact(helperLine, "receipt_helper"),
  writtenType: exact(helperTypeLine, "FieldType"),
  lspExpansion: expansion.helper,
  hygieneTableUsesAttrLabel: hygiene.includes('Macro(Attr, "receipt_helper")'),
};
assert.equal(helper.registeredName[0].kind, "meta");
assert.equal(helper.writtenType[0].target, "FieldType");
assert.equal(helper.lspExpansion, null);
assert.match(readFileSync(join(root, "competing.stderr"), "utf8"), /E0252/);
const testStatus = readFileSync(join(root, "test.stdout"), "utf8");
assert.match(testStatus, /test native::run \.\.\. ok/);
assert.match(testStatus, /test behavior \.\.\. ok/);

console.log(
  JSON.stringify(
    {
      results,
      helper,
      nativeAbsentOutsideTestBuild: true,
      nativeOwnerNames,
      competingImportError: "E0252",
      cargoTests: ["behavior", "native::run"],
    },
    null,
    2,
  ),
);
