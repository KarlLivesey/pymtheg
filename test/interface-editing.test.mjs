// SPDX-License-Identifier: MIT
// Studio interface editing: building a new interface, rewriting a signature
// or a shared type, and resuming a saved draft after the source changed.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { analyseFile } from "../dist/analysis/index.js";
import { scaffold } from "../dist/contracts/scaffold.js";
import {
  appendInterfaceInput,
  buildInterface,
  validateInterfaceType,
} from "../dist/editing/interface-builder.js";
import {
  readInterfaceDraft,
  readSignatureEdit,
  readSourceEditPreview,
} from "../dist/editing/interface-data.js";
import { defaultRecipeOptions } from "../dist/editing/recipes.js";
import {
  describeSignature,
  describeTypeDefinition,
  resumeSignature,
  rewriteSignature,
} from "../dist/editing/signature.js";
import { rewriteType } from "../dist/editing/type-edit.js";
import * as recoveryStore from "../dist/studio/recovery.js";

const dir = "/tmp/pym-interface-editing";
const file = `${dir}/main.pym`;
const analyse = (text, extra = {}) =>
  analyseFile(file, () => {}, { buffers: { [file]: text, ...extra } });
const errors = (text, extra) =>
  analyse(text, extra).report.diagnostics.filter((d) => d.severity === "error");

test("a built interface is ordinary typed source with an unfinished body", () => {
  const source = buildInterface(
    "quote",
    [
      {
        name: "order",
        type: {
          kind: "record",
          name: "Order",
          fields: [
            { name: "sku", type: "String" },
            { name: "quantity", type: "Nat" },
          ],
        },
      },
      { name: "tags", type: { kind: "list", element: "String" } },
    ],
    {
      kind: "result",
      ok: {
        kind: "record",
        name: "Quote",
        fields: [{ name: "approved", type: "Bool" }],
      },
      error: {
        kind: "choice",
        name: "QuoteErrors",
        variants: [
          { name: "Declined", payload: "String" },
          { name: "Unavailable" },
        ],
      },
    },
    [{ kind: "remote", target: "Payments" }],
  );
  const { report, ir } = analyse(source);
  assert.ok(report.diagnostics.some((d) => d.code === "U001"));
  assert.deepEqual(errors(source), []);
  assert.match(
    scaffold(ir).source,
    /order: Order, tags: ReadonlyArray<string>/,
  );
  assert.match(scaffold(ir).source, /Result<Quote, QuoteErrors>/);
  assert.match(source, /effects\(remote.Payments\)/);

  const inputs = [
    { name: "input1", type: "String" },
    { name: "input3", type: "Nat", mode: "value" },
  ];
  const next = appendInterfaceInput(inputs);
  assert.equal(next[2].name, "input4");
  assert.throws(
    () => buildInterface("created", next, "Unit"),
    /input4.*choose what/,
  );
  next[2].type = "String";
  assert.deepEqual(errors(buildInterface("created", next, "Unit")), []);
});

test("the builder refuses interfaces it cannot write as valid source", () => {
  const record = (fields) => [
    { name: "input", type: { kind: "record", name: "Input", fields } },
  ];
  let deep = "String";
  for (let i = 0; i < 10; i++) deep = { kind: "list", element: deep };
  for (const [build, pattern] of [
    [
      () =>
        buildInterface(
          "bad",
          record([
            { name: "x", type: "Bool" },
            { name: "x", type: "String" },
          ]),
          "Unit",
        ),
      /distinct/,
    ],
    [
      () =>
        buildInterface(
          "bad",
          [{ name: "input", type: { kind: "named", name: "Missing" } }],
          "Unit",
        ),
      /Declare/,
    ],
    [() => validateInterfaceType(deep), /nested/],
    [
      () =>
        buildInterface(
          "main",
          [],
          "Unit",
          Array.from({ length: 21 }, () => ({
            kind: "remote",
            target: "Service",
          })),
        ),
      /at most 20 effects/,
    ],
  ])
    assert.throws(build, pattern);
});

test("an unfinished interface draft is saved and reopened, but cannot be applied", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-blank-form-"));
  let store;
  try {
    const options = {
      ...defaultRecipeOptions,
      inputs: [
        {
          name: "customer",
          type: {
            kind: "record",
            name: "",
            fields: [{ name: "", type: "Nat" }],
          },
        },
      ],
    };
    assert.throws(
      () => readSignatureEdit({ ...options, effects: [] }),
      /name|identifier/,
    );
    store = await recoveryStore.openRecoveryStore(root);
    recoveryStore.save(store, 0, {
      drafts: [],
      context: {
        file: "",
        entry: "",
        tab: "findings",
        settings: {
          seed: "42",
          maxSteps: 6,
          maxSamples: 10,
          timeoutMs: 45000,
          scope: "{}",
        },
        newDesign: {
          id: "component",
          options,
          path: "new.pym",
          choosing: false,
        },
        interfaceDraft: {
          file: "main.pym",
          symbolId: "symbol",
          snapshotId: "snapshot",
          edit: { ...options, effects: [] },
        },
      },
    });
    recoveryStore.close(store);
    store = await recoveryStore.openRecoveryStore(root);
    const { context } = recoveryStore.read(store);
    assert.equal(context.newDesign.options.inputs[0].type.name, "");
    assert.equal(context.interfaceDraft.edit.inputs[0].type.fields[0].name, "");
  } finally {
    store && recoveryStore.close(store);
    await rm(root, { recursive: true, force: true });
  }
});

test("a signature rewrite keeps the body, cancellation, contracts and the rest of the file", () => {
  const source = `// 😀 hand-written context
rule unrelated() -> Bool = true;
flow route(value: Nat) -> Bool effects(io.Log) bound value <= 100 {
  // Keep this body exactly, including its formatting.
  if value > 10 { return true; }
  return false;
} on cancel { return false; }
`;
  const { ir } = analyse(source);
  const description = describeSignature(ir, file + "#route");
  const hash = ir.snapshot.sources[0].hash;
  const rewrite = (edit, at = hash) =>
    rewriteSignature(ir, description.symbolId, edit, at).text;
  assert.equal(rewrite(description), source);
  const edit = {
    ...description,
    inputs: [
      { name: "value", mode: "value", type: "Int" },
      { name: "note", type: "String" },
    ],
    effects: [{ kind: "io", target: "Audit" }],
  };
  const changed = rewrite(edit);
  assert.match(
    changed,
    /route\(value: Int, note: String\) -> Bool effects\(io.Audit\) bound value <= 100/,
  );
  assert.equal(
    changed.slice(changed.indexOf("{")),
    source.slice(source.indexOf("{")),
  );
  assert.ok(changed.startsWith("// 😀 hand-written context\nrule unrelated()"));
  assert.deepEqual(errors(changed), []);
  // A result the body does not return is written, then reported by check.
  assert.ok(errors(rewrite({ ...description, output: "String" })).length);
  assert.throws(() => rewrite(edit, "wrong"), /different source snapshot/);

  const plain = 'flow run() -> Unit { unknown "body decision"; }';
  const run = analyse(plain).ir;
  const runSig = describeSignature(run, file + "#run");
  assert.equal(
    rewriteSignature(
      run,
      runSig.symbolId,
      { ...runSig, effects: [{ kind: "remote", target: "Payments" }] },
      run.snapshot.sources[0].hash,
    ).text,
    'flow run() -> Unit effects(remote.Payments) { unknown "body decision"; }',
  );
});

test("a shared type edit previews its new source, names affected callers and refuses stale or renamed edits", () => {
  const source =
    "// Shared request\ntype Request = { count: Nat, // quota\n label: String }; // public contract\n";
  const { ir } = analyse(source);
  const request = describeTypeDefinition(ir, file + "#Request");
  const preview = readSourceEditPreview(
    rewriteType(
      ir,
      request.symbolId,
      {
        ...request.definition,
        fields: [
          { name: "count", type: "Nat" },
          { name: "enabled", type: "Bool" },
        ],
      },
      request.sourceHash,
    ),
  );
  assert.match(preview.text, /enabled: Bool/);
  assert.doesNotMatch(preview.text, /label: String/);
  assert.match(preview.text, /\/\/ quota/);
  assert.match(preview.text, /public contract/);
  assert.deepEqual(analyse(preview.text).report.diagnostics, []);

  const types = `${dir}/types.pym`;
  const main =
    'import "types.pym"; op send() -> Result<Unit, Errors>; flow main() -> Result<Unit, Errors> { call send() as r; match r { Ok(value) => { return Ok(value); } Failed => { return Failed; } } }';
  const caller = analyse(main, { [types]: "type Errors = Failed;\n" }).ir;
  const errorsType = describeTypeDefinition(caller, types + "#Errors");
  const next = {
    ...errorsType.definition,
    variants: [...errorsType.definition.variants, { name: "Unknown" }],
  };
  const added = rewriteType(
    caller,
    errorsType.symbolId,
    next,
    errorsType.sourceHash,
  );
  assert.ok(added.affected.some((d) => d.name === "main"));
  assert.ok(
    analyse(main, { [types]: added.text }).report.diagnostics.some(
      (d) => d.code === "C002" && /Unknown/.test(d.message),
    ),
  );
  assert.throws(
    () => rewriteType(caller, errorsType.symbolId, next, "stale"),
    /snapshot/,
  );
  assert.throws(
    () =>
      rewriteType(
        caller,
        errorsType.symbolId,
        { ...next, name: "Renamed" },
        errorsType.sourceHash,
      ),
    /name/,
  );

  const broken = analyse(
    "type Request = { id: Nat }; flow broken() -> Unit { call ; }",
  ).ir;
  const partial = describeTypeDefinition(broken, file + "#Request");
  const recovered = rewriteType(
    broken,
    partial.symbolId,
    {
      ...partial.definition,
      fields: [...partial.definition.fields, { name: "label", type: "String" }],
    },
    partial.sourceHash,
  );
  assert.equal(recovered.affectedComplete, false);
});

test("a saved draft resumes across body edits and reports header, type and name changes", () => {
  const original =
    "type Customer = {id: Nat};\nflow quote(value: Nat) -> Bool {return value > 0;}";
  const ir = analyse(original).ir;
  const d = describeSignature(ir, file + "#quote");
  const customer = describeTypeDefinition(ir, file + "#Customer");
  const draft = readInterfaceDraft({
    file: "main.pym",
    symbolId: d.symbolId,
    snapshotId: d.snapshotId,
    baseline: {
      signature: d,
      headerHash: d.headerHash,
      types: [
        {
          symbolId: customer.symbolId,
          definition: customer.definition,
          declarationHash: customer.declarationHash,
        },
      ],
    },
    edit: {
      ...d,
      inputs: [...d.inputs, { name: "urgent", type: "Bool" }],
      typeEdits: [
        {
          symbolId: customer.symbolId,
          definition: {
            ...customer.definition,
            fields: [
              ...customer.definition.fields,
              { name: "label", type: "String" },
            ],
          },
        },
      ],
    },
  });
  const resume = (text) => resumeSignature(analyse(text).ir, draft);

  const bodyEdit = original.replace("value > 0", "value > 5");
  const resumed = resume(bodyEdit);
  assert.deepEqual(resumed.conflicts, []);
  const applied = rewriteSignature(
    analyse(bodyEdit).ir,
    d.symbolId,
    resumed.draft.edit,
    resumed.description.sourceHash,
  ).text;
  assert.match(applied, /urgent: Bool/);
  assert.match(applied, /value > 5/);
  assert.deepEqual(errors(applied), []);

  for (const [text, conflict] of [
    [original.replace("value: Nat", "value: Int"), /inputs, output/],
    [original.replace("(value:", "(// new note\n value:"), /inputs, output/],
    [
      original.replace("{id: Nat}", "{// new note\n id: Nat}"),
      /Shared type Customer/,
    ],
  ]) {
    const result = resume(text);
    assert.ok(
      result.conflicts.some((c) => conflict.test(c)),
      text,
    );
    assert.deepEqual(result.draft.edit, draft.edit);
  }

  const renamed = resume(original.replace("flow quote", "flow price"));
  assert.equal(renamed.description, null);
  assert.match(renamed.conflicts[0], /removed or renamed/);
  assert.deepEqual(
    renamed.candidates.map((c) => c.name),
    ["price"],
  );
});
