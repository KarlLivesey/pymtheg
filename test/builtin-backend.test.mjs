// SPDX-License-Identifier: MIT
import { sentenceText } from "../dist/reporting/sentence.js";
import { traceSteps } from "../dist/reporting/trace.js";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyseFile } from "../dist/analysis/index.js";
import { lower, replay } from "../dist/behaviour/model.js";
import { runBackend } from "../dist/backends/adapter.js";
import {
  statementLine,
  stepsShown,
  wayOf,
} from "../dist/reporting/trace-way.js";
const file = "test/fixtures/builtin-backend/branching.pym";
const options = {
  entry: "M",
  seed: "42",
  maxSteps: 6,
  maxSamples: 40,
  scopeFile: null,
};
const run = (
  ir,
  extra = {},
  signal = new AbortController().signal,
  hooks = {},
) => runBackend(ir, { ...options, ...extra }, signal, hooks);
const property = (records, name) =>
  records.find((r) => r.propertyId.endsWith("/" + name));
test("default adapter uses worker BFS, preserves shortest replay and independent holding property", async () => {
  const { ir } = analyseFile(file);
  const records = await run(ir, { deadlockFree: true });
  const deadlock = property(records, "deadlock-free");
  assert.equal(deadlock.outcome, "counterexample");
  assert.equal(deadlock.witnessValidation, "source_replayed");
  assert.deepEqual(
    deadlock.witnessOrDerivation.events.map((e) => e.operation),
    ["shortcut", "advance"],
  );
  const failed = property(records, "safe");
  assert.equal(failed.outcome, "counterexample");
  assert.equal(failed.witnessValidation, "source_replayed");
  assert.deepEqual(
    failed.witnessOrDerivation.states.map((s) => s.values.n),
    [0n, 3n, 4n],
  );
  assert.equal(
    replay(lower(ir, "M").model, failed.witnessOrDerivation.states, ir).valid,
    true,
  );
  // As a person reads it: the steps, and what of the design they change.
  const way = wayOf(failed.witnessOrDerivation);
  assert.deepEqual(
    way.steps.map(({ event, changed }) => [event, ...changed]),
    [[undefined], ["shortcut", "n"], ["advance", "n"]],
  );
  assert.deepEqual([way.names, [...way.speaksOf]], [["n"], ["n"]]);
  // Of a long one the start and the last ten, the others when asked for.
  const long = wayOf({
    states: Array.from({ length: 59 }, (_, n) => ({ event: 0, values: { n } })),
    events: Array.from({ length: 58 }, () => ({ operation: "up" })),
  });
  const seen = (...asked) => {
    const { steps, left, before } = stepsShown(long, ...asked);
    return [steps.length, left, before];
  };
  assert.deepEqual(seen(0), [11, 48, 49]);
  assert.deepEqual(seen(200), [59, 0, 49]);
  assert.deepEqual(
    seen(0, ({ values }) => values.n === 7),
    [3, 0, 58],
  );
  // A list and a time stand there as the design writes them.
  const lease = analyseFile("/tmp/lease.pym", () => {}, {
    buffers: {
      "/tmp/lease.pym":
        "machine Lease { state w: List<Nat> in 0..7 max 4 = []; timer age upto 5min; clock 1min; event put when w.count < 2 { w = w + [3]; } invariant young = age <= 1min; invariant single = w.count < 2; }",
    },
  });
  // A flow begins with its head, and a step says which way it goes.
  const asks = analyseFile("/tmp/asks.pym", () => {}, {
    buffers: {
      "/tmp/asks.pym":
        "type E = Failed; type Pair = { a: Nat, b: Bool }; op load() -> Result<Unit, E>; flow main() -> Unit { for i in 2 { let mut failures = 0; let p = Pair { a: 1, b: true }; let some = [2, 3]; retry 2 on Failed { call load() as r; match r { Ok(v) => { } Failed => { failures = failures + 1; if failures > 1 { assert false; } } } } } }",
    },
  });
  const [wrong] = (await run(asks.ir, { entry: "main" })).filter(
    (r) => r.outcome === "counterexample",
  );
  const { steps } = wayOf(wrong.witnessOrDerivation);
  // Numbered as the trace is, which begins before the flow does.
  assert.deepEqual([steps[0].index, steps[0].event], [1, "start [0]"]);
  // Both calls give something back, the second the same again.
  assert.deepEqual(
    steps.flatMap(({ gives, values, changed }) =>
      gives ? [[gives, values[gives], changed.has(gives)]] : [],
    ),
    [
      ["r", "Failed", true],
      ["r", "Failed", false],
    ],
  );
  // What it has there as the design writes it, and a statement by its head.
  const { r, p, some } = steps.at(-1).values;
  assert.deepEqual(
    [r, p, some, statementLine("retry 2 on Failed {\n  call load();\n}")],
    ["Failed", "Pair { a: 1, b: true }", "[2, 3]", "retry 2 on Failed"],
  );
  assert.deepEqual(
    steps.flatMap(({ went }) => went ?? []),
    [
      ...["begins", "round 1", "attempt 1", "Failed", "no"],
      ...["attempt 2", "Failed", "yes"],
    ],
  );
  // It says so in the sentence that Steps has for it, to an agent as well.
  const said = steps.flatMap(({ went, says }) =>
    went ? [sentenceText(says)] : [],
  );
  assert.deepEqual(said, [
    "2 times, counted as i: begins",
    "2 times, counted as i: round 1",
    "Try up to 2 times, again after Failed: attempt 1",
    "Depending on r: Failed",
    "If failures is more than 1: no",
    "Try up to 2 times, again after Failed: attempt 2",
    "Depending on r: Failed",
    "If failures is more than 1: yes",
  ]);
  assert.deepEqual(
    traceSteps(wrong).flatMap(({ says }) => (said.includes(says) ? says : [])),
    said,
  );
  // What is told of a step is what happened: a cancelled call gave nothing
  // back, a branch has what it was given at once, and two texts differ.
  const told = async (source) => {
    const { ir } = analyseFile("/tmp/told.pym", () => {}, {
      buffers: { "/tmp/told.pym": source },
    });
    const [broken] = (await run(ir, { entry: "main" })).filter(
      (r) => r.outcome === "counterexample",
    );
    return wayOf(broken.witnessOrDerivation).steps;
  };
  const cancelled = await told(
    "op submit() -> Unit; flow main() -> Unit { call submit(); return unit; } on cancel { assert false; }",
  );
  assert.deepEqual(
    cancelled.map((step) => [step.index, step.kind, step.gives]),
    [
      [1, undefined, undefined],
      [2, "cancelled", undefined],
      [3, undefined, undefined],
    ],
  );
  assert.equal(sentenceText(cancelled[1].says), "Cancelled at: Call submit");
  // One that is called so is a call like any other, to the engine too.
  const called = await told(
    "op cancel() -> Unit; flow main() -> Unit { call cancel(); assert false; }",
  );
  assert.deepEqual(
    called.map(({ kind }) => kind),
    [undefined, undefined, undefined],
  );
  const named = analyseFile("/tmp/named.pym", () => {}, {
    buffers: {
      "/tmp/named.pym":
        "op cancel() -> Unit; flow main() -> Unit { call cancel(); }",
    },
  });
  assert.deepEqual(
    (await run(named.ir, { entry: "main" })).map(({ outcome }) => outcome),
    (
      await run(
        analyseFile("/tmp/named.pym", () => {}, {
          buffers: {
            "/tmp/named.pym":
              "op stop() -> Unit; flow main() -> Unit { call stop(); }",
          },
        }).ir,
        { entry: "main" },
      )
    ).map(({ outcome }) => outcome),
  );
  const ops = "type E = Busy; op load() -> Result<Unit, E>; ";
  const branches = await told(
    ops +
      "flow main() -> Unit { parallel { branch { call load() as r; match r { Ok(v) => { } Busy => { assert false; } } } branch { assert true; } } }",
  );
  const given = branches.find(({ gives }) => gives);
  assert.deepEqual(
    [given.gives, given.values.r, given.changed.has("r")],
    ["r", "Busy", true],
  );
  // Where two are called the same it is said whose it is.
  const both = await told(
    ops +
      "flow inner() -> Unit { call load() as r; match r { Ok(v) => { } Busy => { assert false; } } } flow main() -> Unit { call load() as r; match r { Ok(v) => { } Busy => { } } call inner(); }",
  );
  assert.deepEqual(
    both.flatMap(({ gives }) => gives ?? []),
    ["main, r", "inner, r"],
  );
  const texts = await told(
    'flow main() -> Unit { let mut s = [""]; s = []; s = ["a, b"]; s = ["a", "b"]; assert false; }',
  );
  assert.deepEqual(
    texts.flatMap(({ values, changed }) => (changed.has("s") ? values.s : [])),
    ['[""]', "[]", '["a, b"]', '["a", "b"]'],
  );
  const found = await run(lease.ir, { entry: "Lease" });
  const twice = wayOf(property(found, "single").witnessOrDerivation).steps;
  assert.deepEqual(
    twice.map(({ event, values }) => [event, values.w]),
    [
      [undefined, "[]"],
      ["put", "[3]"],
      ["put", "[3, 3]"],
    ],
  );
  // Names and texts that look like the engine's own are the design's.
  const alike = await told(
    'op load() -> Unit; flow main() -> Unit { let status = 3; let label = "jobs"; let jobs: Channel<Nat> = channel(1); parallel { branch { send jobs(1); close jobs; } branch { for x in jobs { call load(); } } } assert false; }',
  );
  assert.deepEqual(
    [alike.at(-1).values.status, alike.at(-1).values.label],
    ["3", '"jobs"'],
  );
  assert.ok(alike.some(({ changed }) => changed.has("status")));
  assert.ok(alike.every(({ values }) => !Object.hasOwn(values, "jobs")));
  // A report of 0.9.35 leaves a branch's names out at its steps: of what is
  // not there nothing is said.
  const values = [
    { status: "initializing" },
    { status: "running", "main.r": "1" },
    { status: "violated", violation: "Source assertion failed" },
  ];
  const old = wayOf({
    states: values.map((one, i) => ({ event: i - 2, values: one })),
    events: ["start [0]", "assert [1]"].map((operation) => ({ operation })),
  });
  assert.deepEqual(
    [old.names, old.violation],
    [["main.r"], "Source assertion failed"],
  );
  assert.deepEqual([...old.steps[2].changed], []);
  // Of one of many, all of them are meant.
  const pool = analyseFile("/tmp/pool.pym", () => {}, {
    buffers: {
      "/tmp/pool.pym":
        "machine Pool(workers: Nat = 2) { state busy[workers]: Bool = false; event take(i in workers) when !busy[i] { busy[i] = true; } invariant free = all (i in workers, !busy[i]); invariant first = !busy[0]; }",
    },
  });
  const pooled = await run(pool.ir, { entry: "Pool" }),
    taken = property(pooled, "free");
  assert.deepEqual(
    [...wayOf(taken.witnessOrDerivation).speaksOf],
    ["busy[0]", "busy[1]"],
  );
  assert.deepEqual(
    [...wayOf(property(pooled, "first").witnessOrDerivation).speaksOf],
    ["busy[0]"],
  );
  const aged = property(found, "young");
  assert.deepEqual(wayOf(aged.witnessOrDerivation).steps.at(-1).values, {
    w: "[]",
    age: "2min",
  });
  const holding = property(records, "bounded");
  assert.equal(holding.outcome, "no_counterexample");
  assert.equal(holding.completion, "complete");
  assert.equal(holding.witnessOrDerivation.verdict, "passed");
  assert.equal(holding.measurements.distinctStates, 5);
  const settles = property(records, "settles");
  assert.equal(settles.propertyId.endsWith("/eventually/settles"), true);
  assert.equal(settles.outcome, "no_counterexample");
  assert.equal(settles.completion, "complete");
  assert.match(settles.assumptions[1], /assume progress/);
  assert.deepEqual(settles.witnessOrDerivation.fairEvents, []);
  // A state is kept within the range of its type as well as its own: each
  // design leaves the first, 1..8, and not the second, 0..10.
  for (const [name, state, change, where] of [
    ["a number", "n: All in 0..10 = 7", "when n == 7 { n = n + 2; }", "n"],
    [
      "a number, by an if",
      "n: All in 0..10 = 7",
      "when n == 7 { n = (if n > 9 { n } else { n + 1 }) + 1; }",
      "n",
    ],
    [
      "one of several",
      "n[2]: All in 0..10 = 7",
      "when n[0] == 7 { n[0] = n[0] + 2; }",
      "n[0]",
    ],
    [
      "a field",
      "s: Two in 0..10 = Two { n: 7, m: 9 }",
      "when s.n == 7 { s.n = s.n + 2; }",
      "s.n",
    ],
    [
      "one in a list",
      "xs: List<All> in 0..10 max 2 = []; state n: All in 0..10 = 7",
      "when xs.count == 0 { xs = xs + [n + 2]; }",
      "xs[0]",
    ],
  ]) {
    const { ir, report } = analyseFile("/tmp/kept.pym", () => {}, {
      buffers: {
        "/tmp/kept.pym": `type All = Nat in 1..8; type Two = { n: All, m: Nat }; machine M { state ${state}; event e ${change} invariant fine = true; }`,
      },
    });
    assert.deepEqual(report.diagnostics, [], name);
    const domains = property(await run(ir), "state-domains");
    assert.equal(domains.outcome, "counterexample", name);
    assert.match(
      domains.diagnostics[0].message,
      RegExp(
        `assigns 9 to ${RegExp.escape(where)}, outside its declared range 1..8`,
      ),
      name,
    );
  }
  // Another file may have a resource of the same name, in which it may end as
  // it begins: the one of its own file is left open all the same.
  const lifecycle = (terminal) =>
    `resource File { states Draft, Done; initial Draft; terminal ${terminal}; Draft -> Done; } `;
  const byFile = {
    "one.pym": lifecycle("Draft, Done"),
    "two.pym":
      lifecycle("Done") +
      "flow second() -> Unit effects(state.File) { own f: File; }",
    "main.pym":
      'import "one.pym"; import "two.pym"; flow main() -> Unit effects(state.File) { call second(); }',
  };
  const sameName = analyseFile("/tmp/own/main.pym", () => {}, {
    buffers: Object.fromEntries(
      Object.entries(byFile).map(([name, text]) => [`/tmp/own/${name}`, text]),
    ),
  });
  assert.equal(
    property(await run(sameName.ir, { entry: "main" }), "resourcesSettled")
      .outcome,
    "counterexample",
  );
  // Nor can a value have the name of an outcome that may be meant beside it:
  // whatever binds the name, it is an error there and nothing is said to hold.
  const covering = (text) =>
    analyseFile("/tmp/named/main.pym", () => {}, {
      buffers: {
        "/tmp/named/types.pym":
          "type Decision = approved | declined | later(Nat); type Reply = Yes(Decision) | No;",
        "/tmp/named/rules.pym":
          'import "types.pym"; rule accepted(d: Decision) -> Bool = d == approved;',
        "/tmp/named/main.pym": `import "rules.pym"; op ask() -> Reply; op need(d: Decision) -> Unit requires accepted(d);
resource Door { states Open, Shut; initial Open; terminal Shut; Open -> Shut; } ${text}`,
      },
    });
  for (const text of [
    "op take(approved: Nat) -> Unit;",
    "rule of(approved: Nat) -> Nat = approved;",
    "rule some(xs: List<Nat>) -> Bool = any(approved in xs, approved > 0);",
    "rule which(r: Reply) -> Bool = match r { Yes(approved) => true, No => false };",
    "flow f(d: Decision) -> Decision ensures result == approved { let approved = d; return approved; }",
    "flow f() -> Unit { let approved: Decision = declined; call need(approved); }",
    "flow f() -> Unit { call ask() as approved; match approved { Yes(d) => { } No => { } } }",
    "flow f() -> Unit { call ask() as r; match r { Yes(approved) => { } No => { } } }",
    "flow f(n: Nat) -> Unit { for approved in n { let twice = 2; } }",
    "flow f() -> Unit effects(state.Door) { own approved: Door; transition approved -> Shut; } on cancel { transition approved -> Shut; }",
    "machine M { state approved: Bool = true; event e when approved { approved = false; } invariant i = true; }",
    "machine M(approved: Nat = 2) { state n: Nat in 0..2 = 0; event e when n < approved { n = n + 1; } invariant i = n <= 2; }",
  ]) {
    const { report } = covering(text);
    const covers = report.diagnostics.filter(({ code }) => code === "N001");
    assert.deepEqual(
      covers.map(({ message }) => message),
      ["approved is an outcome of Decision. Give this value another name."],
      text,
    );
    // At the word itself, not at the step that it stands in.
    const [{ span }] = covers;
    assert.equal(
      covering(text)
        .ir.snapshot.sources.find(({ file }) => file === span.file)
        .text.slice(span.start, span.end),
      "approved",
      text,
    );
  }
  // One that holds a value is written with it, and is no name by itself.
  for (const text of [
    "rule of(later: Nat) -> Nat = later;",
    "flow f(d: Decision) -> Unit { let mine = d; }",
    // What the language binds by itself is not asked.
    "type Audience = self | team; interface Stor { op put(n: Nat) -> Unit; flow twice(n: Nat) -> Unit { call self.put(n); } }",
  ])
    assert.deepEqual(
      covering(text).report.diagnostics.map(({ code }) => code),
      [],
      text,
    );
});
test("state budget is named and unresolved, not a safety pass", async () => {
  const { ir } = analyseFile(file);
  const records = await run(ir, { stateBudget: 2, deadlockFree: true });
  assert.equal(property(records, "deadlock-free").completion, "incomplete");
  assert.ok(
    records.every(
      (r) => r.outcome === "inconclusive" && r.completion === "incomplete",
    ),
  );
  assert.ok(
    records.every((r) =>
      r.outstandingObligations.some((s) => s.includes("stateBudget=2")),
    ),
  );
  // A List state's bound obligation that its event's guard settles at every
  // length is established before the search, whatever it reaches; an
  // unguarded removal is still a counterexample, and the rest stay open.
  const dir = mkdtempSync(join(tmpdir(), "pym-backend-"));
  try {
    const queue = join(dir, "queue.pym");
    writeFileSync(
      queue,
      `machine M {
  state waiting: List<Nat> in 0..1 max 4 = [];
  event arrive(n in 2) when waiting.count < 4 { waiting = waiting + [n]; }
  event serve when true { waiting = waiting[1..]; }
  invariant small = waiting.count <= 4;
}`,
    );
    const listed = await run(analyseFile(queue).ir, { stateBudget: 2 });
    assert.deepEqual(
      [
        "waiting within max 4 (arrive)",
        "waiting not empty (serve)",
        "small",
      ].map((name) => {
        const r = property(listed, name);
        return [name, r.outcome, r.method];
      }),
      [
        [
          "waiting within max 4 (arrive)",
          "established",
          "abstract_interpretation",
        ],
        ["waiting not empty (serve)", "counterexample", "finite_model_check"],
        ["small", "inconclusive", "finite_model_check"],
      ],
    );
    // Judged on the obligation the search checks: a guard that divides is
    // protected (its divisor must be nonzero), which the list's length alone
    // does not settle, so the search judges it (a counterexample after zero).
    writeFileSync(
      queue,
      `machine M {
  state w: List<Nat> in 0..1 max 1 = [];
  state d: Nat in 0..1 = 1;
  event zero when d > 0 { d = 0; }
  event idle(i in 2) when d == 1 { d = 1; }
  event serve when 1 / d == 1 && w.count > 0 { w = w[1..]; }
  invariant valid = true;
}`,
    );
    const divided = analyseFile(queue).ir;
    const stopped = await run(divided, { stateBudget: 1, cover: "idle" });
    const complete = await run(divided, { stateBudget: 10, cover: "idle" });
    assert.deepEqual(
      [stopped, complete].map(
        (rows) => property(rows, "w not empty (serve)").outcome,
      ),
      ["inconclusive", "counterexample"],
    );
    const domain = (rows) => property(rows, "state-domains");
    assert.equal(domain(stopped).witnessOrDerivation.eventCoverage, undefined);
    assert.deepEqual(
      domain(complete).witnessOrDerivation.eventCoverage.map(
        ({ name, enabledStates, transitionsTaken }) => [
          name,
          enabledStates,
          transitionsTaken,
        ],
      ),
      [
        ["zero", 1, 1],
        ["idle", 1, 2],
        ["serve", 0, 0],
      ],
    );
    assert.deepEqual(
      domain(complete).witnessOrDerivation.eventCoverage[1].shortestPath,
      ["idle(0)"],
    );
    const [notice] = domain(complete).diagnostics;
    assert.equal(notice.code, "B019");
    assert.equal(notice.severity, "info");
    assert.match(notice.message, /serve was never enabled/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("sample results preserve deterministic seed, counts and fingerprints and never claim exhaustive pass", async () => {
  const { ir } = analyseFile(file);
  const first = await run(ir, { method: "sample" });
  const second = await run(ir, { method: "sample" });
  assert.deepEqual(
    first.map((r) => r.witnessOrDerivation),
    second.map((r) => r.witnessOrDerivation),
  );
  assert.ok(
    first.every(
      (r) =>
        r.method === "simulation" && r.witnessOrDerivation.verdict !== "passed",
    ),
  );
  assert.equal(
    property(first, "bounded").witnessOrDerivation.sampling.maxSamples,
    40,
  );
  assert.equal(property(first, "bounded").measurements.samples, 40);
  assert.equal(property(first, "bounded").scope.seed, "42");
});
test("production coordinator cancellation, controlled timeout and worker errors map every property to unresolved; worker errors are failures", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pym-builtin-cancel-"));
  try {
    const huge = join(dir, "huge.pym");
    // 2^53 reachable states: this worker cannot naturally finish before cancellation.
    writeFileSync(
      huge,
      `machine M { state n: Nat in 0..9007199254740991 = 0; event next when n < 9007199254740991 { n = n + 1; } invariant hold = true; eventually top = n == 9007199254740991; }`,
    );
    const { ir } = analyseFile(huge);
    for (const kind of ["cancelled", "timed_out", "engine_error"]) {
      const controller = new AbortController();
      let fire,
        ready = false,
        cleared = false;
      const clock = {
        now: () => 100,
        setTimeout: (fn) => {
          fire = fn;
          return 1;
        },
        clearTimeout: () => {
          cleared = true;
        },
      };
      const records = await run(
        ir,
        // The time budget under test, on the controlled clock below.
        { stateBudget: Number.MAX_SAFE_INTEGER, timeoutMs: 1000 },
        controller.signal,
        {
          clock,
          onReady: () => {
            ready = true;
            if (kind === "cancelled") queueMicrotask(() => controller.abort());
            else if (kind === "timed_out") fire();
            else throw Error("controlled worker hook failure");
          },
        },
      );
      assert.equal(ready, true);
      assert.equal(cleared, true);
      assert.ok(records.every((r) => r.outcome === "inconclusive"));
      assert.ok(
        records.every(
          (r) => r.completion === (kind === "engine_error" ? "failed" : kind),
        ),
      );
      assert.ok(
        records.every((r) =>
          r.diagnostics.some(
            (d) =>
              d.code ===
              { cancelled: "B130", timed_out: "B124", engine_error: "B104" }[
                kind
              ],
          ),
        ),
      );
      assert.ok(
        records.every(
          (r) =>
            r.measurements.distinctStates === undefined &&
            !r.witnessOrDerivation.states,
        ),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("default CLI verify and simulate need no external program on PATH", () => {
  const env = { ...process.env, PATH: "" };
  for (const command of ["verify", "simulate"]) {
    const output = spawnSync(
      process.execPath,
      [
        "dist/cli/main.js",
        command,
        "test/fixtures/explore/counter.pym",
        "--entry",
        "Counter",
        "--format",
        "json",
      ],
      { env, encoding: "utf8" },
    );
    assert.equal(output.status, 0, output.stderr + output.stdout);
    const records = JSON.parse(output.stdout).results.filter(
      (r) => r.analysisKind === "behaviour",
    );
    assert.ok(records.length > 0);
    assert.ok(
      records.every(
        (r) =>
          r.toolVersions.engine === "builtin" &&
          r.completion === "complete" &&
          r.outcome === "no_counterexample",
      ),
    );
    assert.ok(
      records.every(
        (r) =>
          r.method ===
          (command === "verify" ? "finite_model_check" : "simulation"),
      ),
    );
  }
});

test("sampler preflight remains a simulation result", async () => {
  const { ir } = analyseFile(file);
  const records = await run(ir, { entry: "Missing", method: "sample" });
  assert.equal(records[0].method, "simulation");
  assert.equal(records[0].completion, "unsupported");
  assert.equal(records[0].outcome, "inconclusive");
  const [invalid] = await run(ir, { method: "sample", scope: null });
  assert.equal(invalid.outcome, "inconclusive");
  assert.match(invalid.outstandingObligations[0], /Scope requires/);
});
