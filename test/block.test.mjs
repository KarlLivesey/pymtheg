// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { loadProject } from "../dist/language/project.js";
import { typecheck } from "../dist/semantic/core.js";
import { describeBlocks } from "../dist/studio/block-model.js";
import {
  replaceBlockField,
  blockDocumentSchema,
  addCancellation,
  addResourceStep,
  createResourceStep,
} from "../dist/studio/block-document.js";
import { initial, step } from "../dist/behaviour/model.js";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { analyseFile } from "../dist/analysis/index.js";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";

// ---- block-data-events
const file = "/tmp/pym-data-event-blocks.pym";
function checked(text) {
  const ir = typecheck(loadProject(file, { buffers: { [file]: text } }));
  return { ir, doc: blockDocumentSchema.parse(describeBlocks(ir, file)) };
}
test("data-member cards edit one type while preserving comments and exposing affected code", () => {
  const text = `// Keep the original field note\ntype Request = { amount: Nat, label: String };\nflow amount(r: Request) -> Nat { return r.amount; }`;
  const { doc } = checked(text);
  const field = doc.blocks[0].children.find((b) => b.title === "amount")
    .fields[0];
  const next = replaceBlockField(doc, field, "String");
  assert.equal(next.text, text.replace("amount: Nat", "amount: String"));
  assert.ok(
    checked(next.text).ir.diagnostics.some(
      (d) =>
        d.severity === "error" &&
        d.span.start > next.text.indexOf("flow amount"),
    ),
  );
});
test("event cards edit guards and updates using the actual source-step semantics", () => {
  const text = `machine Counter {
  state count: Nat in 0..2 = 0;
  fair event advance when count < 2 { count = count + 1; }
  invariant bounded = count <= 1;
  eventually done after count == 1 = count == 2;
}`;
  const { doc } = checked(text);
  const rule = doc.blocks[0].children.find((b) => b.kind === "eventually");
  assert.deepEqual(
    rule.fields.map((f) => f.label),
    ["Whenever this holds", "Eventually holds"],
  );
  const event = doc.blocks[0].children.find((b) => b.kind === "event");
  const guard = event.fields.find((f) => f.label === "When this can happen");
  const edited = replaceBlockField(doc, guard, "count < 1");
  const { ir, doc: refreshed } = checked(edited.text);
  assert.deepEqual(ir.diagnostics, []);
  const machine = ir.declarations[0];
  const first = step(machine, initial(machine), "advance");
  assert.equal(first.count, 1n);
  assert.throws(() => step(machine, first, "advance"), /Disabled/);
  const update = refreshed.blocks[0].children
    .find((b) => b.kind === "event")
    .fields.find((f) => f.label === "Set count");
  const changed = replaceBlockField(refreshed, update, "count + 2");
  const result = checked(changed.text).ir.declarations[0];
  assert.equal(step(result, initial(result), "advance").count, 2n);
  assert.match(changed.text, /invariant bounded = count <= 1;/);
  assert.match(changed.text, /fair event advance/);
});

// Resource cards, on the shipped files example.
const example = resolve("examples/mvp/files-fixed.pym");
const original = readFileSync(example, "utf8");
const model = (text) =>
  describeBlocks(
    typecheck(loadProject(example, { buffers: { [example]: text } })),
    example,
  );

test("resource cards expose the declared lifecycle and typed destination states", () => {
  const doc = model(original);
  const resource = doc.blocks.find((b) => b.kind === "resource");
  assert.deepEqual(resource.lifecycle, {
    states: ["Open", "Closed"],
    initial: "Open",
    terminal: ["Closed"],
    transitions: [
      { from: "Open", to: "Closed" },
      { from: "Closed", to: "Closed" },
    ],
    stateCount: 2,
    terminalCount: 1,
    transitionCount: 2,
  });
  const flow = doc.blocks.find((b) => b.title === "process");
  const transition = flow.sections[1].blocks[0];
  const destination = transition.fields.find(
    (f) => f.label === "Destination state",
  );
  assert.deepEqual(destination.choices, ["Open", "Closed"]);
  assert.equal(
    doc.text.slice(destination.span.start, destination.span.end),
    "Closed",
  );
});

test("changing cleanup edits only its token and the real checker catches the leak", () => {
  const text = original.replace(
    "on cancel { transition f -> Closed; }",
    "on cancel { transition // retained } note\n f -> Closed; }",
  );
  const doc = model(text),
    flow = doc.blocks.find((b) => b.title === "process");
  const destination = flow.sections[1].blocks[0].fields.find(
    (f) => f.label === "Destination state",
  );
  const changed = replaceBlockField(doc, destination, "Open");
  assert.equal(changed.text, text.replace("f -> Closed; }", "f -> Open; }"));
  const report = analyseFile(example, () => {}, {
    buffers: { [example]: changed.text },
  }).report;
  assert.ok(
    report.diagnostics.some(
      (d) =>
        d.code === "O004" &&
        /Cancellation may leave f unsettled in Open/.test(d.message),
    ),
  );
  assert.ok(report.diagnostics.some((d) => d.code === "R002"));
  assert.equal(model(changed.text).parsed, true);
});

test("resource actions use canonical scope, preserve exits and leave unresolved cleanup explicit", () => {
  let doc = model(
    original.replace(/ on cancel \{ transition f -> Closed; \}/, ""),
  );
  let flow = doc.blocks.find((b) => b.title === "process");
  assert.equal(flow.canAddCancellation, true);
  doc = model(addCancellation(doc, flow));
  flow = doc.blocks.find((b) => b.title === "process");
  assert.equal(flow.canAddCancellation, false);
  const cancel = flow.sections[1];
  assert.deepEqual(
    cancel.resources.map((r) => r.name),
    ["f"],
  );
  const changed = addResourceStep(doc, cancel, "f", "Closed");
  assert.match(changed, /unknown "How are resources settled if cancelled\?";/);
  assert.match(changed, /transition f -> Closed;/);
  assert.throws(
    () => addResourceStep(doc, cancel, "other", "Closed"),
    /current scope/,
  );
  assert.throws(
    () => addResourceStep(doc, cancel, "f", "Missing"),
    /current scope/,
  );
  assert.throws(() => addCancellation(doc, flow), /already has/);
  const created = createResourceStep(doc, flow.sections[0], "File");
  assert.match(created, /own ownedFile: File;/);
  assert.equal(model(created).parsed, true);
});

test("nested resource names do not leak into sibling block choices", () => {
  const text = `resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; }
flow main(yes: Bool) -> Unit { if yes { own inner: File; } else { return unit; } return unit; }`;
  const doc = model(text),
    flow = doc.blocks.at(-1),
    decision = flow.sections[0].blocks[0];
  assert.deepEqual(
    decision.sections[0].resources.map((r) => r.name),
    ["inner"],
  );
  assert.deepEqual(decision.sections[1].resources, []);
  assert.deepEqual(flow.sections[0].resources, []);
  // One is there from the step after the one that makes it.
  const later = model(
    `${text.split("\n")[0]}\nflow late(take given: File) -> Unit { unknown "What first?"; own f: File; transition f -> Closed; if true { unknown "And here?"; } }`,
  ).blocks.at(-1).sections[0];
  const from = ({ resources }) => resources.map((r) => [r.name, r.from]);
  assert.deepEqual(from(later), [
    ["given", 0],
    ["f", 2],
  ]);
  assert.deepEqual(from(later.blocks[3].sections[0]), [
    ["given", 0],
    ["f", 0],
  ]);
});

// ---- block-studio
test("block API projects the checked unsaved snapshot without source writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-block-api-"));
  let app;
  try {
    const file = join(root, "main.pym"),
      original = "flow main() -> Unit { return unit; }";
    await writeFile(file, original);
    app = await startStudio({ path: root });
    const done = new Promise((resolve) => {
      const off = studio.subscribe(app.service, (e) => {
        if (e.kind === "run" && e.run.status === "completed") {
          off();
          resolve(e.run);
        }
      });
    });
    const text = "flow main() -> Unit { for i in 7 { return unit; } }";
    await studio.start(app.service, {
      clientId: "blocks",
      revision: 1,
      file: "main.pym",
      buffers: { "main.pym": text },
      kind: "check",
      entry: "main",
      seed: "42",
      maxSteps: 5,
      maxSamples: 5,
    });
    const run = await done;
    const response = await fetch(new URL("/api/blocks", app.url), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + app.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ runId: run.id, file: "main.pym" }),
    });
    assert.equal(response.status, 200);
    const model = blockDocumentSchema.parse(await response.json());
    assert.equal(model.text, text);
    const f = model.blocks[0].sections[0].blocks[0].fields[0];
    assert.equal(model.text.slice(f.span.start, f.span.end), "7");
    assert.equal(await readFile(file, "utf8"), original);
    await assert.rejects(
      studio.blockDocument(app.service, run.id, "../outside.pym"),
      /outside project root/,
    );
    await assert.rejects(
      studio.blockDocument(app.service, "expired", "main.pym"),
      /Check the current source/,
    );
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});
