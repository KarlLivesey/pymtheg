// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { analyseFile } from "../dist/analysis/index.js";
import { createDeclaration } from "../dist/editing/declaration-authoring.js";
import { declarationDraftSchema } from "../dist/editing/declaration-data.js";
import { machineDefinitionSource } from "../dist/editing/machine-authoring.js";
import { lower, initial, step, replay } from "../dist/behaviour/model.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as recoveryStore from "../dist/studio/recovery.js";

const file = "/tmp/pym-machine-create.pym";
const source =
  "// Preserve my design\nflow existing() -> Unit { return unit; }\n";
const model = (text) =>
  analyseFile(file, () => {}, { buffers: { [file]: text } });
const definition = () => ({
  kind: "machine",
  name: "Attempts",
  states: [{ name: "count", type: "Nat", min: "0", max: "3", initial: "0" }],
  events: [
    {
      name: "tryAgain",
      guard: "count < 3",
      updates: [{ state: "count", value: "count + 1" }],
    },
  ],
  invariants: [{ name: "OnlyOnce", expression: "count <= 1" }],
});

test("created event model preserves source and exposes the actual failing second retry", () => {
  const { ir } = model(source);
  const preview = createDeclaration(
    ir,
    file,
    definition(),
    ir.snapshot.sources[0].hash,
  );
  assert.ok(preview.text.startsWith(source));
  const checked = model(preview.text);
  assert.deepEqual(checked.report.diagnostics, []);
  const plan = lower(checked.ir, "Attempts");
  assert.equal(plan.kind, "supported");
  const machine = checked.ir.symbols.get(file + "#Attempts");
  const start = initial(machine),
    first = step(machine, start, "tryAgain"),
    second = step(machine, first, "tryAgain");
  const witness = replay(plan.model, [
    { values: start, event: -2 },
    { values: first, event: 0 },
    { values: second, event: 0 },
  ]);
  assert.equal(witness.valid, true);
  assert.deepEqual(witness.violated, ["OnlyOnce"]);
  assert.ok(
    witness.events.every(
      (e) =>
        e.span.file === file &&
        preview.text.slice(e.span.start, e.span.end).includes("tryAgain"),
    ),
  );
  assert.equal(
    step(machine, step(machine, initial(machine), "tryAgain"), "tryAgain")
      .count,
    2n,
  );
  assert.equal(machine.invariants[0].name, "OnlyOnce");
  assert.match(preview.text, /invariant OnlyOnce = count <= 1/);
  // The parameterised form: a size, one value per copy, and an event and a
  // rule repeated for each copy, written once.
  const pool = machineDefinitionSource({
    kind: "machine",
    name: "Pool",
    sizes: [{ name: "workers", value: "2" }],
    states: [
      {
        name: "busy",
        size: "workers",
        type: "Bool",
        min: "",
        max: "",
        initial: "false",
      },
    ],
    events: [
      {
        name: "start",
        forEach: [{ name: "w", size: "workers" }],
        guard: "!busy[w]",
        updates: [{ state: "busy", index: "w", value: "true" }],
      },
    ],
    invariants: [
      {
        name: "oneAtATime",
        forEach: [
          { name: "a", size: "workers" },
          { name: "b", size: "workers" },
        ],
        expression: "a == b || !(busy[a] && busy[b])",
      },
    ],
  });
  assert.match(pool, /machine Pool\(workers: Nat = 2\)/);
  assert.match(pool, /event start\(w in workers\) when !busy\[w\]/);
  const pooled = model(pool);
  assert.deepEqual(pooled.report.diagnostics, []);
  const pooledPlan = lower(pooled.ir, "Pool");
  assert.equal(pooledPlan.kind, "supported");
  assert.deepEqual(
    pooledPlan.model.events.map((e) => e.source),
    ["start(0)", "start(1)"],
  );
  // Time and liveness: a clock, a timer, a fair event and an eventually rule.
  const lease = machineDefinitionSource({
    kind: "machine",
    name: "Lease",
    states: [
      { name: "held", type: "Bool", min: "", max: "", initial: "false" },
      {
        name: "hold",
        type: "Duration",
        min: "1min",
        max: "5min",
        initial: "2min",
      },
    ],
    timers: [{ name: "age", upto: "5min", initial: "" }],
    clock: { step: "1min", guard: "" },
    events: [
      {
        name: "acquire",
        guard: "!held",
        updates: [
          { state: "held", value: "true" },
          { state: "age", value: "0s" },
        ],
      },
      {
        name: "expire",
        fair: true,
        guard: "held && age >= hold",
        updates: [{ state: "held", value: "false" }],
      },
    ],
    invariants: [],
    eventually: [{ name: "freed", after: "held", expression: "!held" }],
  });
  assert.match(lease, /state hold: Duration in 1min\.\.5min = 2min;/);
  assert.match(lease, /timer age upto 5min;\n {2}clock 1min;/);
  assert.match(lease, /fair event expire when/);
  assert.match(lease, /eventually freed after held = !held;/);
  const leased = model(lease);
  assert.deepEqual(leased.report.diagnostics, []);
  const leasePlan = lower(leased.ir, "Lease");
  assert.equal(leasePlan.kind, "supported");
  assert.ok(leasePlan.model.events.some((e) => e.source === "clock tick"));
  assert.throws(
    () =>
      machineDefinitionSource({
        ...definition(),
        clock: { step: "5 minutes" },
      }),
    /Clock step: enter a duration/,
  );
});

test("blank machine expressions stay explicit unknowns and cannot lower as complete", () => {
  for (const field of ["initial", "guard", "value", "expression"]) {
    const value = definition();
    if (field === "initial") value.states[0].initial = "";
    if (field === "guard") value.events[0].guard = "";
    if (field === "value") value.events[0].updates[0].value = "";
    if (field === "expression") value.invariants[0].expression = "";
    const checked = model(machineDefinitionSource(value));
    assert.ok(
      checked.report.diagnostics.some((d) => d.code === "U001"),
      field,
    );
    assert.notEqual(lower(checked.ir, "Attempts").kind, "supported", field);
  }
});

test("finite event authoring rejects invalid ranges, references, duplicates and expression injection", () => {
  const cases = [
    [
      (v) => {
        v.states[0].min = "4";
      },
      /minimum/,
    ],
    [
      (v) => {
        v.states[0].min = "";
      },
      /whole-number/,
    ],
    [
      (v) => {
        v.states[0].min = "-1";
      },
      /cannot be negative/,
    ],
    [
      (v) => {
        v.events[0].updates[0].state = "missing";
      },
      /declared state/,
    ],
    [
      (v) => {
        v.states.push({ ...v.states[0] });
      },
      /distinct/,
    ],
    [
      (v) => {
        v.events.push({ ...v.events[0] });
      },
      /distinct/,
    ],
    [
      (v) => {
        v.events[0].updates.push({ ...v.events[0].updates[0] });
      },
      /only once/,
    ],
    [
      (v) => {
        v.invariants[0].expression =
          "true; flow injected() -> Unit {} rule more() -> Bool = true";
      },
      /Extra declarations/,
    ],
    [
      (v) => {
        v.events[0].guard = "true;";
      },
      /one expression/,
    ],
    [
      (v) => {
        v.states[0].size = "workers";
      },
      /declared size/,
    ],
    [
      (v) => {
        v.events[0].updates[0].index = "0";
      },
      /holds one value/,
    ],
    [
      // a[bc] and ab[c] are different elements; only the repeat is refused.
      (v) => {
        v.sizes = [{ name: "n", value: "2" }];
        for (const name of ["a", "ab"])
          v.states.push({
            name,
            size: "n",
            type: "Bool",
            min: "",
            max: "",
            initial: "false",
          });
        v.events[0].updates = [
          { state: "a", index: "bc", value: "true" },
          { state: "ab", index: "c", value: "true" },
          { state: "a", index: "bc", value: "false" },
        ];
      },
      /assign a only once/,
    ],
  ];
  for (const [mutate, message] of cases) {
    const value = definition();
    mutate(value);
    assert.throws(() => machineDefinitionSource(value), message);
  }
});

test("unfinished event forms retain numeric text without making it valid source", () => {
  const value = definition();
  value.states[0].min = "-";
  assert.equal(
    declarationDraftSchema.parse({ file, declaration: value }).declaration
      .states[0].min,
    "-",
  );
  assert.throws(() => machineDefinitionSource(value), /whole-number/);
  value.states[0].type = "Int";
  value.states[0].min = "-3";
  assert.match(machineDefinitionSource(value), /Int in -3\.\.3/);
});

test("an unfinished event-model draft survives closing and reopening its recovery store", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-machine-recovery-"));
  let store;
  try {
    const declaration = definition();
    declaration.states[0].min = "-";
    declaration.events[0].guard = "count <";
    const draft = { file: "main.pym", declaration };
    const state = {
      drafts: [],
      context: {
        file: "main.pym",
        entry: "Attempts",
        tab: "findings",
        settings: {
          seed: "42",
          maxSteps: 6,
          maxSamples: 20,
          timeoutMs: 1000,
          scope: "{}",
        },
        declarationDraft: draft,
      },
    };
    store = await recoveryStore.openRecoveryStore(root);
    recoveryStore.save(store, 0, state);
    recoveryStore.close(store);
    store = await recoveryStore.openRecoveryStore(root);
    assert.deepEqual(recoveryStore.read(store).context.declarationDraft, draft);
    assert.throws(
      () =>
        machineDefinitionSource(
          recoveryStore.read(store).context.declarationDraft.declaration,
        ),
      /whole-number/,
    );
  } finally {
    store && recoveryStore.close(store);
    await rm(root, { recursive: true, force: true });
  }
});
