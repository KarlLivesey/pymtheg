// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  validateInterfaceType,
  buildInterface,
  appendDefinitionMember,
  appendInterfaceInput,
} from "../dist/editing/interface-builder.js";
import { interfaceTypeSource } from "../dist/editing/interface-syntax.js";
import { declarationDraftSchema } from "../dist/editing/declaration-data.js";
import { createDeclaration } from "../dist/editing/declaration-authoring.js";
import { typecheck } from "../dist/semantic/core.js";
import { loadProject } from "../dist/language/project.js";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  readTypeDraft,
  mergeTypeDefinitions,
} from "../dist/editing/type-edit-data.js";
import { typeChoices } from "../dist/studio/type-choices.js";
import * as recoveryStore from "../dist/studio/recovery.js";

// ---- unfinished-type-authoring
const unanswered = { kind: "unselected" };
const source = "flow keep() -> Unit { return unit; }\n";
const definition = {
  kind: "record",
  name: "Request",
  fields: [
    { name: "id", type: "Nat" },
    { name: "amount", type: unanswered },
  ],
};
test("unanswered types are recoverable drafts and cannot be emitted as source", () => {
  validateInterfaceType(definition, { draft: true });
  assert.throws(
    () => validateInterfaceType(definition),
    /amount.*Request.*choose what/,
  );
  assert.throws(
    () =>
      interfaceTypeSource(unanswered, () =>
        assert.fail("must not resolve unanswered type"),
      ),
    /choose what/i,
  );
  assert.throws(
    () =>
      buildInterface("send", [{ name: "request", type: definition }], "Unit"),
    /amount.*Request.*choose what/,
  );
  for (const value of [
    { kind: "list", element: unanswered },
    {
      kind: "result",
      ok: unanswered,
      error: {
        kind: "choice",
        name: "Failure",
        variants: [{ name: "Denied" }],
      },
    },
    {
      kind: "choice",
      name: "Reply",
      variants: [{ name: "Found", payload: unanswered }],
    },
  ]) {
    validateInterfaceType(value, { draft: true });
    assert.throws(() => validateInterfaceType(value), /choose what/);
  }
  const complete = {
    ...definition,
    fields: [definition.fields[0], { name: "amount", type: "Nat" }],
  };
  assert.match(
    buildInterface("send", [{ name: "request", type: complete }], "Unit"),
    /amount: Nat/,
  );
});
test("new slots ask for a type and leave existing selected values alone", () => {
  const input = [{ name: "input2", type: "Bool" }];
  const next = appendInterfaceInput(input);
  assert.equal(next[1].name, "input3");
  assert.deepEqual(next[1].type, unanswered);
  assert.deepEqual(input, [{ name: "input2", type: "Bool" }]);
  const nextRecord = appendDefinitionMember({
    kind: "record",
    name: "Data",
    fields: [{ name: "field2", type: "Int" }],
  });
  assert.equal(nextRecord.fields[1].name, "field3");
  assert.deepEqual(nextRecord.fields[1].type, unanswered);
});
test("unfinished declaration survives a real restart and preview cannot write a partial type", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-unselected-type-"));
  let store;
  try {
    const file = join(root, "main.pym"),
      draft = declarationDraftSchema.parse({
        file: "main.pym",
        declaration: { kind: "type", definition },
      });
    const ir = typecheck(loadProject(file, { buffers: { [file]: source } }));
    store = await recoveryStore.openRecoveryStore(root);
    recoveryStore.save(store, 0, {
      drafts: [],
      context: {
        file: "main.pym",
        entry: "",
        tab: "findings",
        settings: {
          seed: "1",
          maxSteps: 10,
          maxSamples: 10,
          timeoutMs: 1000,
          scope: "{}",
        },
        declarationDraft: draft,
      },
    });
    recoveryStore.close(store);
    store = await recoveryStore.openRecoveryStore(root);
    const recovered = recoveryStore.read(store).context.declarationDraft;
    assert.deepEqual(recovered, draft);
    assert.throws(
      () =>
        createDeclaration(
          ir,
          file,
          recovered.declaration,
          ir.snapshot.sources[0].hash,
        ),
      /amount.*choose what/,
    );
    assert.equal(ir.snapshot.sources[0].text, source);
    recovered.declaration.definition.fields[1].type = "Nat";
    const preview = createDeclaration(
      ir,
      file,
      recovered.declaration,
      ir.snapshot.sources[0].hash,
    );
    assert.match(preview.text, /amount: Nat/);
    assert.ok(preview.text.startsWith(source));
  } finally {
    store && recoveryStore.close(store);
    await rm(root, { recursive: true, force: true });
  }
});

// ---- unfinished-type-conflict
const noAction = () => {};
async function view(component, props) {
  const root = await mkdtemp(join(tmpdir(), "pym-type-conflict-render-"));
  try {
    const require = createRequire(import.meta.url),
      outfile = join(root, "view.mjs");
    await build({
      entryPoints: [resolve(`web/src/${component}.tsx`)],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      jsx: "automatic",
      plugins: [
        {
          name: "no-network-in-render",
          setup(builder) {
            builder.onResolve({ filter: /^\.\/api$/ }, () => ({
              path: "api",
              namespace: "render-test",
            }));
            builder.onLoad({ filter: /.*/, namespace: "render-test" }, () => ({
              contents:
                'export function api() { throw new Error("Render must not call the network"); }',
              loader: "js",
            }));
          },
        },
        {
          name: "one-react",
          setup(builder) {
            builder.onResolve({ filter: /^react(?:\/|$)/ }, (args) => ({
              path: require.resolve(args.path),
              external: true,
            }));
          },
        },
      ],
    });
    const module = await import(pathToFileURL(outfile).href);
    return renderToStaticMarkup(createElement(module[component], props));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test("saved unanswered type and concurrent field change render both choices instead of crashing", async () => {
  const base = {
    kind: "record",
    name: "Request",
    fields: [{ name: "amount", type: "Nat" }],
  };
  const html = await view("TypeEditor", {
    description: {
      name: "Request",
      definition: { ...base, fields: [{ name: "amount", type: "Int" }] },
    },
    file: "main.pym",
    runId: "run",
    knownTypes: [],
    onDraft: noAction,
    onClose: noAction,
    onApply: noAction,
    initialDraft: {
      schema: "pymtheg.type-draft/v1",
      file: "main.pym",
      name: "Request",
      baseline: base,
      definition: { ...base, fields: [{ name: "amount", type: unanswered }] },
    },
  });
  assert.match(html, /The source and saved form both changed/);
  assert.match(html, /amount: .*type not chosen/);
  assert.match(html, /amount: Int/);
  assert.match(html, /Continue with these choices/);
});
test("saved unanswered input and output render in interface conflict choices", async () => {
  const base = {
    name: "charge",
    inputs: [{ name: "amount", type: "Nat" }],
    output: "Bool",
    effects: [],
  };
  const html = await view("InterfaceConflict", {
    value: {
      draft: {
        edit: {
          ...base,
          inputs: [{ name: "amount", type: unanswered }],
          output: { kind: "list", element: unanswered },
        },
        baseline: { signature: base },
      },
      description: {
        ...base,
        inputs: [{ name: "amount", type: "Int" }],
        output: "Int",
      },
      conflicts: ["Changed"],
      candidates: [],
    },
    onClose: noAction,
    onChoose: noAction,
    onContinue: noAction,
  });
  assert.match(html, /Review changed interface/);
  assert.match(html, /amount: .*type not chosen/);
  assert.match(html, /amount: Int/);
  assert.match(html, /List&lt;.*type not chosen/);
  assert.doesNotMatch(html, /&quot;kind&quot;:&quot;unselected&quot;/);
});

// ---- type-draft
const base = {
  kind: "record",
  name: "Request",
  fields: [
    { name: "count", type: "Nat" },
    { name: "label", type: "String" },
  ],
};
test("add/remove/add keeps default member names unique for records and outcomes", () => {
  const record = appendDefinitionMember({
    kind: "record",
    name: "Data",
    fields: [
      { name: "field3", type: "Nat" },
      { name: "id", type: "Nat" },
    ],
  });
  assert.equal(record.fields.at(-1).name, "field4");
  assert.deepEqual(record.fields.at(-1).type, { kind: "unselected" });
  validateInterfaceType(record, { draft: true });
  assert.throws(() => validateInterfaceType(record), /field4.*choose what/);
  const choice = appendDefinitionMember({
    kind: "choice",
    name: "Decision",
    variants: [{ name: "Outcome3" }, { name: "Ready" }],
  });
  assert.equal(choice.variants.at(-1).name, "Outcome4");
  validateInterfaceType(choice);
});
test("data-shape merge preserves independent changes and requires a choice for conflicting members", () => {
  const saved = {
    ...base,
    fields: [...base.fields, { name: "enabled", type: "Bool" }],
  };
  const current = {
    ...base,
    fields: [{ name: "count", type: "Int" }, base.fields[1]],
  };
  const merged = mergeTypeDefinitions(base, saved, current);
  assert.deepEqual(merged.unresolved, []);
  assert.deepEqual(merged.definition.fields, [
    ...current.fields,
    { name: "enabled", type: "Bool" },
  ]);
  const conflict = {
    ...base,
    fields: [{ name: "count", type: "String" }, base.fields[1]],
  };
  assert.equal(
    mergeTypeDefinitions(base, conflict, current).unresolved[0].key,
    "member:count",
  );
  assert.equal(
    mergeTypeDefinitions(base, conflict, current, { "member:count": "saved" })
      .definition.fields[0].type,
    "String",
  );
  const deleted = { ...base, fields: [base.fields[1]] };
  assert.ok(
    mergeTypeDefinitions(base, deleted, current).unresolved.some(
      (item) => item.key === "member:count",
    ),
  );
});
test("unfinished data-shape fields survive the durable recovery store", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-type-draft-"));
  let store;
  try {
    const draft = readTypeDraft({
      schema: "pymtheg.type-draft/v1",
      file: "types.pym",
      name: "Request",
      baseline: base,
      definition: { ...base, fields: [{ name: "", type: "String" }] },
    });
    store = await recoveryStore.openRecoveryStore(root);
    recoveryStore.save(store, 0, {
      drafts: [],
      context: {
        file: "types.pym",
        entry: "",
        tab: "findings",
        settings: {
          seed: "42",
          maxSteps: 12,
          maxSamples: 1000,
          timeoutMs: 45000,
          scope: "{}",
        },
        typeDraft: draft,
      },
    });
    recoveryStore.close(store);
    store = null;
    store = await recoveryStore.openRecoveryStore(root);
    assert.deepEqual(recoveryStore.read(store).context.typeDraft, draft);
    assert.throws(
      () => readTypeDraft({ ...draft, file: "../elsewhere.pym" }),
      /identity/,
    );
  } finally {
    store && recoveryStore.close(store);
    await rm(root, { recursive: true, force: true });
  }
});

// ---- type-choices
test("same-name choices preserve nominal identity and file labels", () => {
  const types = [
    { name: "Order", kind: "record", symbolId: "a.pym#Order", file: "a.pym" },
    { name: "Order", kind: "record", symbolId: "b.pym#Order", file: "b.pym" },
  ];
  const choices = typeChoices(types, "", {
    name: "Order",
    symbolId: "b.pym#Order",
  });
  assert.equal(choices.selectedValue, "b.pym#Order");
  assert.deepEqual(
    choices.items.map((t) => t.label),
    ["Order · a.pym", "Order · b.pym"],
  );
  assert.equal(typeChoices(types, "", { name: "Order" }).selectedValue, "");
  assert.equal(
    typeChoices(types, "a.pym", { name: "" }).items[0].symbolId,
    "a.pym#Order",
  );
});
test("unique choices retain their names as values and selected identities remain outside the search page", () => {
  const types = Array.from({ length: 1000 }, (_, i) => ({
    name: "T" + i,
    kind: "record",
    symbolId: "types.pym#T" + i,
    file: "types.pym",
  }));
  const choices = typeChoices(types, "T1", {
    name: "T999",
    symbolId: "types.pym#T999",
  });
  assert.equal(choices.selectedValue, "T999");
  assert.ok(choices.items.some((t) => t.symbolId === "types.pym#T999"));
  assert.ok(choices.items.length <= 26);
  assert.equal(
    typeChoices([...types, types[0]], "", { name: "" }).all.length,
    1000,
  );
});
