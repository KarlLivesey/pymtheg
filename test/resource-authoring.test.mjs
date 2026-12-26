// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { analyseFile } from "../dist/analysis/index.js";
import {
  describeResourceDefinition,
  rewriteResourceDefinition,
  resourceDefinitionSource,
} from "../dist/editing/resource-authoring.js";
import { formatSource } from "../dist/language/format.js";
import {
  mergeResourceDefinitions,
  resourceChanges,
} from "../dist/editing/resource-merge.js";

// ---- resource-authoring
const file = "/tmp/pym-lifecycle-edit.pym";
const source = `// Keep this purpose.
resource File {
  states Open, Closed;
  initial Open;
  terminal Closed;
  // Close before returning.
  Open -> Closed;
} // The file owns a cleanup obligation.
flow process(take file: File) -> Unit effects(state.File) {
  transition file -> Closed;
  return unit;
}
flow untouched() -> Unit { return unit; }
`;
const model = (text = source) =>
  analyseFile(file, () => {}, { buffers: { [file]: text } });
test("editing an existing lifecycle exposes real invalid callers and preserves unrelated source", () => {
  const original = model();
  assert.deepEqual(original.report.diagnostics, []);
  const resource = original.ir.declarations.find((d) => d.kind === "resource");
  const context = describeResourceDefinition(original.ir, resource.id);
  const unchanged = rewriteResourceDefinition(
    original.ir,
    resource.id,
    context.definition,
    context.sourceHash,
  );
  assert.equal(unchanged.text, source);
  assert.equal(unchanged.edits.length, 0);
  const preview = rewriteResourceDefinition(
    original.ir,
    resource.id,
    { ...context.definition, transitions: [] },
    context.sourceHash,
  );
  assert.ok(preview.affected.some((item) => item.name === "process"));
  assert.ok(
    preview.text.endsWith(source.slice(source.indexOf("flow process"))),
  );
  assert.ok(preview.text.startsWith("// Keep this purpose.\n"));
  assert.match(preview.text, /Previous File comment from line 6/);
  assert.match(preview.text, /The file owns a cleanup obligation/);
  assert.match(preview.notices.join("\n"), /comments retained/);
  const changed = model(preview.text);
  assert.ok(
    changed.report.diagnostics.some((d) => /transition/i.test(d.message)),
    JSON.stringify(changed.report.diagnostics),
  );
  const fixedContext = describeResourceDefinition(changed.ir, resource.id);
  const fixed = rewriteResourceDefinition(
    changed.ir,
    resource.id,
    context.definition,
    fixedContext.sourceHash,
  );
  assert.deepEqual(model(fixed.text).report.diagnostics, []);
  assert.equal(
    formatSource(
      file,
      resourceDefinitionSource({ ...context.definition, transitions: [] }),
    ),
    resourceDefinitionSource({
      ...context.definition,
      transitions: [],
    }),
  );
});
test("lifecycle editing rejects stale hashes, accidental renames and invalid state relationships", () => {
  const { ir } = model();
  const resource = ir.declarations.find((d) => d.kind === "resource");
  const context = describeResourceDefinition(ir, resource.id);
  const write = (definition) =>
    rewriteResourceDefinition(ir, resource.id, definition, context.sourceHash);
  assert.throws(
    () =>
      rewriteResourceDefinition(ir, resource.id, context.definition, "stale"),
    /source changed/,
  );
  assert.throws(
    () => write({ ...context.definition, name: "Other" }),
    /renaming/,
  );
  assert.throws(
    () => write({ ...context.definition, states: ["Open", "Open"] }),
    /different name/,
  );
  assert.throws(
    () => write({ ...context.definition, terminal: [] }),
    /cleanup-complete/,
  );
  assert.throws(
    () => write({ ...context.definition, initial: "Missing" }),
    /declared state/,
  );
  assert.throws(
    () =>
      write({
        ...context.definition,
        transitions: [{ from: "Missing", to: "Closed" }],
      }),
    /declared state/,
  );
  assert.throws(
    () =>
      write({
        ...context.definition,
        transitions: [
          ...context.definition.transitions,
          ...context.definition.transitions,
        ],
      }),
    /transition once/,
  );
});
test("saved lifecycle edits retain their original identity and incomplete fields", async () => {
  const { declarationDraftSchema } = await import(
    "../dist/editing/declaration-data.js"
  );
  const { ir } = model();
  const declaration = ir.declarations.find((d) => d.kind === "resource");
  const context = describeResourceDefinition(ir, declaration.id);
  const draft = {
    file: "main.pym",
    declaration: { ...context.definition, states: ["Open", ""] },
    resourceEdit: {
      name: "File",
      baseline: context.definition,
      declarationHash: context.declarationHash,
    },
  };
  assert.equal(declarationDraftSchema.parse(draft).declaration.states[1], "");
  assert.throws(
    () =>
      declarationDraftSchema.parse({
        ...draft,
        declaration: { ...draft.declaration, name: "Other" },
      }),
    /identity/,
  );
});

// ---- resource-merge
const base = {
  kind: "resource",
  name: "File",
  states: ["Open", "Closed"],
  initial: "Open",
  terminal: ["Closed"],
  transitions: [{ from: "Open", to: "Closed" }],
};

test("independent lifecycle rules combine without dropping either version and the real checker accepts them", () => {
  const local = structuredClone(base),
    current = structuredClone(base);
  local.transitions.push({ from: "Closed", to: "Closed" });
  current.transitions.push({ from: "Open", to: "Open" });
  const before = JSON.stringify([base, local, current]);
  const merged = mergeResourceDefinitions(base, local, current);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.definition.transitions.length, 3);
  assert.equal(JSON.stringify([base, local, current]), before);
  const file = "/tmp/resource-merge.pym";
  const text =
    resourceDefinitionSource(merged.definition) +
    "flow finish(take file: File) -> Unit effects(state.File) { transition file -> Closed; } on cancel { transition file -> Closed; }";
  assert.deepEqual(
    analyseFile(file, () => {}, { buffers: { [file]: text } }).report
      .diagnostics,
    [],
  );
  assert.deepEqual(resourceChanges(base, local), [
    "Add transition Closed→Closed",
  ]);
});

test("independent state additions combine while preserving both new states and rules", () => {
  const local = structuredClone(base),
    current = structuredClone(base);
  local.states.push("Failed");
  local.transitions.push({ from: "Open", to: "Failed" });
  current.states.push("Archived");
  current.transitions.push({ from: "Closed", to: "Archived" });
  const result = mergeResourceDefinitions(base, local, current);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.definition.states, [
    "Open",
    "Closed",
    "Archived",
    "Failed",
  ]);
  assert.equal(result.definition.transitions.length, 3);
});

test("combined dangling transitions still require explicit resolution", () => {
  const local = structuredClone(base),
    current = structuredClone(base);
  current.states = ["Closed"];
  current.initial = "Closed";
  current.transitions = [];
  local.transitions.push({ from: "Open", to: "Open" });
  assert.equal(mergeResourceDefinitions(base, local, current).definition, null);
  assert.match(
    mergeResourceDefinitions(base, local, current).conflicts.join(" "),
    /declared state/,
  );
});

test("one-sided removals and independent additions stay explicit", () => {
  const local = structuredClone(base),
    current = structuredClone(base);
  local.transitions = [];
  current.transitions.push({ from: "Closed", to: "Closed" });
  const merged = mergeResourceDefinitions(base, local, current);
  assert.deepEqual(merged.definition.transitions, [
    { from: "Closed", to: "Closed" },
  ]);
  assert.deepEqual(resourceChanges(base, merged.definition), [
    "Add transition Closed→Closed",
    "Remove transition Open→Closed",
  ]);
});

test("combining cannot silently normalize an invalid edited lifecycle", () => {
  const local = structuredClone(base);
  local.transitions.push({ ...local.transitions[0] });
  const merged = mergeResourceDefinitions(base, local, base);
  assert.equal(merged.definition, null);
  assert.match(
    merged.conflicts.join(" "),
    /Your edited lifecycle needs correction/,
  );
});
