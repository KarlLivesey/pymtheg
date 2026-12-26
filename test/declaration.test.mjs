// SPDX-License-Identifier: MIT
import { json, hash } from "../dist/shared/identity.js";
import test from "node:test";
import assert from "node:assert/strict";
import { analyseFile } from "../dist/analysis/index.js";
import { readSourceEditPreview } from "../dist/editing/interface-data.js";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  initialDeclaration,
  declarationDraftSchema,
} from "../dist/editing/declaration-data.js";
import { previewDeclarationImports } from "../dist/studio/declaration-imports.js";
import * as recoveryStore from "../dist/studio/recovery.js";

// ---- declaration-authoring
const file = "/tmp/pym-new-declaration.pym";
const source =
  "// Keep the existing design byte-for-byte.\nflow main() -> Unit { return unit; }\n";
const model = (text = source) =>
  analyseFile(file, () => {}, { buffers: { [file]: text } });
test("new operation is a real checked signature, with explicit effects and unknown work", async () => {
  const { createDeclaration } = await import(
    "../dist/editing/declaration-authoring.js"
  );
  const { ir } = model();
  const preview = readSourceEditPreview(
    createDeclaration(
      ir,
      file,
      {
        kind: "operation",
        signature: {
          name: "send",
          inputs: [{ name: "amount", type: "Nat" }],
          output: {
            kind: "result",
            ok: "Unit",
            error: {
              kind: "choice",
              name: "SendErrors",
              variants: [{ name: "Declined" }, { name: "OutcomeUnknown" }],
            },
          },
          effects: [{ kind: "remote", target: "Provider" }],
        },
        costs: [],
        atomic: false,
      },
      ir.snapshot.sources[0].hash,
    ),
  );
  assert.ok(preview.text.startsWith(source));
  const called = preview.text.replace(
    "return unit;",
    "call send(1) as result; return unit;",
  );
  const checked = model(called);
  assert.ok(checked.report.diagnostics.some((d) => d.code === "E002"));
  assert.ok(
    [...checked.ir.symbols.values()].some(
      (d) => d.kind === "op" && d.name === "send",
    ),
  );
  assert.equal(preview.text.includes("atomic"), false);
  assert.equal(preview.text.includes("cost "), false);
  assert.deepEqual(model(preview.text).report.diagnostics, []);
  assert.throws(
    () =>
      createDeclaration(
        ir,
        file,
        {
          kind: "component",
          signature: { name: "main", inputs: [], output: "Unit", effects: [] },
        },
        ir.snapshot.sources[0].hash,
      ),
    /already exists/,
  );
});
test("data and lifecycle creation preserve existing source and expose real ownership obligations", async () => {
  const { createDeclaration } = await import(
    "../dist/editing/declaration-authoring.js"
  );
  let { ir } = model();
  const shape = createDeclaration(
    ir,
    file,
    {
      kind: "type",
      definition: {
        kind: "record",
        name: "Request",
        fields: [
          {
            name: "lines",
            type: {
              kind: "list",
              element: {
                kind: "record",
                name: "Line",
                fields: [{ name: "quantity", type: "Nat" }],
              },
            },
          },
        ],
      },
    },
    ir.snapshot.sources[0].hash,
  );
  assert.ok(shape.text.startsWith(source));
  assert.deepEqual(model(shape.text).report.diagnostics, []);
  ir = model(shape.text).ir;
  const resource = {
    kind: "resource",
    name: "Log",
    states: ["Open", "Closed"],
    initial: "Open",
    terminal: ["Closed"],
    transitions: [{ from: "Open", to: "Closed" }],
  };
  const preview = createDeclaration(
    ir,
    file,
    resource,
    ir.snapshot.sources[0].hash,
  );
  assert.deepEqual(model(preview.text).report.diagnostics, []);
  assert.ok(
    model(
      preview.text.replace("return unit;", "own log: Log; return unit;"),
    ).report.diagnostics.some((d) => d.code === "O004"),
  );
  assert.throws(
    () =>
      createDeclaration(
        ir,
        file,
        { ...resource, initial: "Missing" },
        ir.snapshot.sources[0].hash,
      ),
    /declared state/,
  );
  assert.throws(
    () => createDeclaration(ir, file, resource, "stale"),
    /snapshot/,
  );
});

test("an undeclared operation metric stays unresolved when that metric is checked", async () => {
  const { createDeclaration } = await import(
    "../dist/editing/declaration-authoring.js"
  );
  const { ir } = model();
  const preview = createDeclaration(
    ir,
    file,
    {
      kind: "operation",
      signature: { name: "send", inputs: [], output: "Unit", effects: [] },
      costs: [],
      atomic: false,
    },
    ir.snapshot.sources[0].hash,
  );
  const called =
    preview.text.replace(
      "flow main() -> Unit { return unit; }",
      "flow main() -> Unit budget calls <= 4 { call send(); return unit; }",
    ) +
    `
op counted() -> Unit cost calls exact 1;
`;
  const report = model(called).report;
  assert.ok(
    report.results.some(
      (r) => r.analysisKind === "cost" && r.completion !== "complete",
    ),
  );
  assert.ok(json(report).includes("no calls summary for send"));
});

// ---- declaration-draft
test("unfinished declaration fields survive recovery without becoming validated source", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-new-decl-recovery-"));
  let store;
  try {
    store = await recoveryStore.openRecoveryStore(root);
    const declaration = {
      ...initialDeclaration("resource"),
      name: "",
      initial: "",
      terminal: [],
    };
    const draft = { file: "main.pym", declaration };
    assert.deepEqual(declarationDraftSchema.parse(draft), draft);
    const state = {
      drafts: [],
      context: {
        file: "main.pym",
        entry: "main",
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
    };
    recoveryStore.save(store, 0, state);
    recoveryStore.close(store);
    store = await recoveryStore.openRecoveryStore(root);
    assert.deepEqual(recoveryStore.read(store).context.declarationDraft, draft);
    assert.equal(
      declarationDraftSchema.safeParse({
        ...draft,
        declaration: { ...declaration, states: Array(41).fill("s") },
      }).success,
      false,
    );
  } finally {
    store && recoveryStore.close(store);
    await rm(root, { recursive: true, force: true });
  }
});

test("unfinished operation rules survive a real recovery-store restart verbatim", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-operation-recovery-"));
  let store;
  try {
    const draft = {
      file: "main.pym",
      declaration: {
        ...initialDeclaration("operation"),
        requires: ["", "amount >"],
        ensures: ["result >= amount"],
      },
    };
    store = await recoveryStore.openRecoveryStore(root);
    recoveryStore.save(store, 0, {
      drafts: [],
      context: {
        file: "main.pym",
        entry: "main",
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
    assert.deepEqual(recoveryStore.read(store).context.declarationDraft, draft);
    assert.deepEqual(declarationDraftSchema.parse(draft), draft);
  } finally {
    store && recoveryStore.close(store);
    await rm(root, { recursive: true, force: true });
  }
});

// ---- declaration-import-preview
async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), "pym-import-preview-"));
  const file = join(root, "main.pym"),
    lib = join(root, "types.pym");
  const main = "flow keep() -> Unit { return unit; }",
    library = "type Order = { id: Nat };";
  try {
    await writeFile(file, main);
    await writeFile(lib, library);
    const { ir } = analyseFile(file);
    const base = {
      ir,
      root,
      file,
      sourceHash: hash(main),
      value: {
        kind: "component",
        signature: {
          name: "process",
          inputs: [
            {
              name: "order",
              type: { kind: "named", name: "Order", symbolId: lib + "#Order" },
            },
          ],
          output: "Unit",
          effects: [],
        },
      },
      selections: [
        { symbolId: lib + "#Order", file: lib, sourceHash: hash(library) },
      ],
      signal: new AbortController().signal,
    };
    await fn({ base, root, file, lib, main, library });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test("import preview checks selected type sources in one expanded snapshot without changing files", () =>
  fixture(async ({ base, file, lib, main, library }) => {
    const result = readSourceEditPreview(await previewDeclarationImports(base));
    assert.equal(result.baseSnapshotId, base.ir.snapshot.id);
    assert.notEqual(result.snapshotId, base.ir.snapshot.id);
    assert.deepEqual(result.importedSources, [
      { file: lib, hash: hash(library) },
    ]);
    assert.match(result.text, /import "\.\/types.pym"/);
    assert.equal(await readFile(file, "utf8"), main);
    assert.equal(await readFile(lib, "utf8"), library);
  }));
test("changed, removed and outside-project selections cannot become silent replacements", () =>
  fixture(async ({ base, lib, root }) => {
    await writeFile(lib, "type Order = { changed: Bool };");
    await assert.rejects(
      previewDeclarationImports(base),
      /selected type source changed/,
    );
    await writeFile(lib, "type Replacement = { id: Nat };");
    await assert.rejects(
      previewDeclarationImports({
        ...base,
        selections: [
          {
            ...base.selections[0],
            sourceHash: hash("type Replacement = { id: Nat };"),
          },
        ],
      }),
      /no longer present/,
    );
    await assert.rejects(
      previewDeclarationImports({
        ...base,
        selections: [
          { ...base.selections[0], file: join(root, "..", "elsewhere.pym") },
        ],
      }),
      /inside this project/,
    );
  }));
test("unsaved external type buffers are checked as selected, and cancellation wins", () =>
  fixture(async ({ base, lib }) => {
    const text = "type Order = { unsaved: String };";
    const result = await previewDeclarationImports({
      ...base,
      buffers: { [lib]: text },
      selections: [{ ...base.selections[0], sourceHash: hash(text) }],
    });
    assert.deepEqual(result.importedSources, [{ file: lib, hash: hash(text) }]);
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(
      previewDeclarationImports({ ...base, signal: abort.signal }),
      /aborted/,
    );
  }));
