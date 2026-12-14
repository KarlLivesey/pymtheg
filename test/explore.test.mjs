// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { analyseFile } from "../dist/analysis/index.js";
import { lower, replay } from "../dist/behaviour/model.js";
import { explore, sample, stateKeyer } from "../dist/behaviour/explore.js";
import { runExplore } from "../dist/behaviour/explore-runner.js";
import { replayLiveness } from "../dist/behaviour/explore-liveness.js";
function fixture(source) {
  const dir = mkdtempSync(join(tmpdir(), "pym-explore-"));
  try {
    const file = join(dir, "main.pym");
    writeFileSync(file, source);
    const { ir } = analyseFile(file);
    assert.deepEqual(ir.diagnostics, []);
    const plan = lower(ir, "M");
    assert.equal(plan.kind, "supported");
    return { model: plan.model, ir };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const branching = `machine M {
  state n: Nat in 0..4 = 0;
  event advance when n < 4 { n = n + 1; }
  event shortcut when n == 0 { n = 3; }
  invariant safe = n < 4;
  invariant bounded = n <= 4;
}`;

test("exhaustive exact counts, deadlock stutter, and all properties pass", () => {
  const { ir } = analyseFile("test/fixtures/explore/counter.pym");
  const { model } = lower(ir, "Counter");
  const result = explore(model);
  assert.equal(result.completion, "complete");
  assert.deepEqual(result.properties, [
    { property: "bounded", verdict: "passed" },
  ]);
  assert.equal(result.domain.verdict, "passed");
  assert.deepEqual(result.measurements, {
    statesVisited: 5,
    transitionsTaken: 5,
    depthReached: 4,
    samples: 0,
  });
  assert.equal(
    explore(model, { stateBudget: 5 }).completion,
    "complete",
    "exact capacity can still finish",
  );
});
test("per-property verdicts, deterministic shortest witness, source replay", () => {
  const { model } = fixture(branching);
  const result = explore(model);
  assert.deepEqual(explore(model), result);
  const failed = result.properties.find((p) => p.property === "safe");
  assert.equal(failed.verdict, "violated");
  assert.equal(failed.trace.length - 1, 2);
  assert.equal(replay(model, failed.trace).valid, true);
  assert.deepEqual(
    failed.trace.map((t) => t.values.n),
    [0n, 3n, 4n],
  );
  assert.equal(
    result.properties.find((p) => p.property === "bounded").verdict,
    "passed",
  );
  // A K-client lock written once: parameters, indexed state, event and
  // invariant binders. Breaking a lock another client holds is the hazard.
  const lock = (extra, fair = "") =>
    fixture(`machine M(clients: Nat = 3) {
  state holder: Nat in 0..3 = 0;
  state working[clients]: Bool = false;
  event acquire(c in clients) when holder == 0 { holder = c + 1; working[c] = true; }
  ${fair}event release(c in clients) when holder == c + 1 { holder = 0; working[c] = false; }
  ${extra}
  invariant oneWorker(a in clients, b in clients) = a == b || !(working[a] && working[b]);
}`).model;
  assert.equal(
    explore(lock("")).properties[0].verdict,
    "passed",
    "one holder at a time",
  );
  const broken = lock(
    "event breakLock(c in clients) when holder != 0 && holder != c + 1 { holder = c + 1; working[c] = true; }",
  );
  const witness = explore(broken).properties[0];
  assert.equal(witness.verdict, "violated");
  const replayed = replay(broken, witness.trace);
  assert.equal(replayed.valid, true);
  assert.deepEqual(
    replayed.events.map((e) => e.operation),
    ["acquire(0)", "breakLock(1)"],
  );
  assert.deepEqual(broken.assumptions.slice(1, 2), [
    "Machine parameters fixed at clients = 3",
  ]);
  // Eventually rules, one per client: waiting clients can poll for ever
  // while the holder keeps the lock, unless release is fair.
  const poll = `event poll(c in clients) when holder != 0 && holder != c + 1 {}
  eventually released(c in clients) after working[c] = !working[c];`;
  const starving = lock(poll),
    starved = explore(starving).liveness;
  assert.deepEqual(
    starved.map((l) => [l.property, l.verdict]),
    ["released(0)", "released(1)", "released(2)"].map((n) => [n, "violated"]),
  );
  const loop = starved[0];
  assert.equal(
    replayLiveness(starving, loop.property, loop.trace, loop.loopsTo).valid,
    true,
  );
  assert.equal(
    replayLiveness(starving, loop.property, loop.trace).valid,
    false,
    "a loop is not a stop",
  );
  assert.match(starving.assumptions[1], /No event of M is fair/);
  const fairLock = lock(poll, "fair ");
  assert.ok(explore(fairLock).liveness.every((l) => l.verdict === "passed"));
  assert.match(fairLock.assumptions[1], /Weak fairness for release:/);
  // A run that stops short of the goal, a trigger never reached, sampling.
  const stuck = fixture(`machine M {
  state held: Bool = false;
  state seen: Bool = false;
  event acquire when !held { held = true; }
  eventually released after held = !held;
  eventually noticed after seen = !seen;
}`).model;
  const [stops, never] = explore(stuck).liveness;
  assert.equal(stops.verdict, "violated");
  assert.equal(stops.loopsTo, undefined);
  assert.deepEqual(
    stops.trace.map((t) => t.values.held),
    [false, true],
  );
  assert.equal(never.verdict, "vacuous");
  // Time: a clock, a capped backoff delay and two timers, counted in steps,
  // beside enum state.
  // The retry ends only if giving up is fair once the time is spent.
  const retry = (fair) =>
    fixture(`type Phase = Waiting | Done;
machine M {
  clock 1s;
  state delay: Duration in 1s..4s = 1s;
  state phase: Phase = Waiting;
  timer waited upto 4s;
  timer elapsed upto 10s;
  event attempt when phase == Waiting && waited >= delay { delay = min(delay * 2, 4s); waited = 0s; }
  ${fair}event giveUp when phase == Waiting && elapsed >= 10s { phase = Done; }
  invariant capped = delay <= 4s;
  eventually ends = phase == Done;
}`).model;
  const endless = retry("");
  assert.deepEqual(
    endless.machine.states.map((x) => [x.name, x.max]),
    [
      ["delay", 4n],
      ["phase", null],
      ["waited", 5n],
      ["elapsed", 11n],
    ],
  );
  assert.match(endless.assumptions[1], /one clock step of 1s/);
  const timed = explore(endless);
  assert.equal(timed.properties[0].verdict, "passed");
  assert.equal(timed.liveness[0].verdict, "violated");
  assert.notEqual(timed.liveness[0].loopsTo, undefined);
  assert.equal(explore(retry("fair ")).liveness[0].verdict, "passed");
  // One timer per client: a lease another client may break once stale.
  const leases = fixture(`machine M(clients: Nat = 2) {
  clock 1min;
  state holder: Nat in 0..2 = 0;
  timer age[clients] upto 2min;
  event take(c in clients) when holder == 0 { holder = c + 1; age[c] = 0s; }
  event takeStale(c in clients, o in clients) when holder == o + 1 && age[o] >= 2min { holder = c + 1; age[c] = 0s; }
  event renew(c in clients) when holder == c + 1 { age[c] = 0s; }
  invariant fresh(c in clients) = holder != c + 1 || age[c] <= 2min;
}`).model;
  assert.deepEqual(
    leases.machine.states.map((x) => [x.name, x.max]),
    [
      ["holder", 2n],
      ["age[0]", 3n],
      ["age[1]", 3n],
    ],
  );
  assert.equal(explore(leases).properties[0].verdict, "violated");
  // A source event named tick stays its own event beside the clock's.
  const ticking =
    fixture(`machine Clocked { clock 1s; timer elapsed upto 1s; invariant timerOk = elapsed >= 0s; }
machine M {
  state bad: Bool = false;
  event tick when !bad { bad = true; }
  invariant safe = !bad && Clocked.elapsed >= 0s;
}`).model;
  const unsafe = explore(ticking).properties.find((p) => p.property === "safe");
  assert.equal(unsafe.verdict, "violated");
  assert.deepEqual(
    replay(ticking, unsafe.trace).events.map((e) => e.operation),
    ["tick"],
  );
  // Distinct composed machines that share a name keep separate states.
  const sameName = mkdtempSync(join(tmpdir(), "pym-explore-"));
  try {
    for (const [file, text] of [
      ["ls.pym", "machine Shared { state x: Bool = false; }"],
      ["rs.pym", "machine Shared { state x: Bool = true; }"],
      [
        "l.pym",
        'import "ls.pym"; machine L { state y: Nat in 0..1 = 0; invariant l = Shared.x == false && max(y, 0) == 0; }',
      ],
      [
        "r.pym",
        'import "rs.pym"; machine R { state y: Bool = false; invariant r = Shared.x == true; }',
      ],
      [
        "main.pym",
        'import "l.pym"; import "r.pym"; machine M { state y: Nat in 0..1 = 1; invariant m = L.y == 0 && !R.y; }',
      ],
    ])
      writeFileSync(join(sameName, file), text);
    const { ir } = analyseFile(join(sameName, "main.pym"));
    const plan = lower(ir, "M");
    assert.deepEqual(plan.model.machine.states.map((x) => x.name).sort(), [
      "L.y",
      "R.y",
      "Shared#1.x",
      "Shared#2.x",
      "y",
    ]);
    assert.ok(
      explore(plan.model).properties.every((p) => p.verdict === "passed"),
    );
  } finally {
    rmSync(sameName, { recursive: true, force: true });
  }
  // Time that is not exact is refused, never rounded or guessed.
  const timeDir = mkdtempSync(join(tmpdir(), "pym-explore-"));
  try {
    for (const [body, reason, other] of [
      [
        "clock 1min; timer t upto 30s;",
        /30s is not a whole number of clock steps/,
      ],
      [
        "clock 1s; timer t upto 5s; state b: Bool = false; event e when t < 9s { b = true; }",
        /exact only up to its bound 5s/,
      ],
      [
        "clock 1s; timer t upto 5s; state d: Duration in 0s..9s = 0s; event e when true { d = t; }",
        /exact only up to/,
      ],
      ["timer t upto 5s;", /add a clock to M/],
      [
        "clock 1s; timer t upto 2s; invariant o = Other.t <= 2min;",
        /M composes machines with different clock steps \(1s, 1min\)/,
        "machine Other { clock 1min; timer t upto 2min; }",
      ],
      [
        "state b: Nat in 0..9007199254740992 = 0;",
        /Behavioural domain b exceeds the supported exact range/,
      ],
    ]) {
      const file = join(timeDir, "main.pym");
      writeFileSync(
        file,
        `${other ?? ""}machine M { ${body} invariant i = true; }`,
      );
      const { ir, report } = analyseFile(file);
      const plan = lower(ir, "M");
      // Refused by lowering, and reported by check as a located error.
      assert.ok(plan.kind !== "supported", body);
      assert.ok(
        report.diagnostics.some(
          (d) => d.severity === "error" && reason.test(d.message),
        ),
        body,
      );
    }
  } finally {
    rmSync(timeDir, { recursive: true, force: true });
  }
  assert.ok(
    sample(stuck, { seed: "1", maxSteps: 3, maxSamples: 2 }).liveness.every(
      (l) => l.verdict === "incomplete",
    ),
  );
  // Composition: the pool takes jobs from another machine's state, and the
  // queue's own rule is checked with the pool's events interleaved.
  const pool = (guard) =>
    fixture(`machine Queue { state jobs: Int in -1..2 = 2; event refill when jobs == 0 { jobs = 2; } invariant nonNegative = jobs >= 0; }
machine M(workers: Nat = 2) {
  state busy[workers]: Bool = false;
  event take(w in workers) when !busy[w]${guard} { busy[w] = true; Queue.jobs = Queue.jobs - 1; }
  event finish(w in workers) when busy[w] { busy[w] = false; }
  invariant idle = true;
}`).model;
  const guarded = pool(" && Queue.jobs > 0");
  assert.ok(guarded.events.some((e) => e.source === "Queue.refill"));
  assert.ok(explore(guarded).properties.every((p) => p.verdict === "passed"));
  const unguarded = pool(""),
    drained = explore(unguarded).properties.find(
      (p) => p.property === "Queue.nonNegative",
    );
  assert.equal(drained.verdict, "violated");
  assert.equal(replay(unguarded, drained.trace).valid, true);
  // Enum and record state: one record per client with an enum phase.
  const slots = (guard) =>
    fixture(`type Phase = Idle | Held;
type Slot = { phase: Phase, uses: Nat };
machine M(clients: Nat = 2) {
  state slot[clients]: Slot in 0..1 = Slot { phase: Idle, uses: 0 };
  state last: Phase = Idle;
  event acquire(c in clients) when slot[c].phase == Idle${guard} { slot[c] = Slot { phase: Held, uses: 1 }; last = Held; }
  fair event release(c in clients) when slot[c].phase == Held { slot[c] = Slot { phase: Idle, uses: min(slot[c].uses, 1) }; last = Idle; }
  invariant mutex(a in clients, b in clients) = a == b || slot[a].phase != Held || slot[b].phase != Held;
  eventually freed(c in clients) after slot[c].phase == Held = slot[c].phase == Idle;
}`).model;
  const exclusive = slots(" && all(o in clients, slot[o].phase == Idle)");
  assert.equal(exclusive.bounds["slot[1].phase"], "Idle|Held");
  const exclusiveRun = explore(exclusive);
  assert.ok(exclusiveRun.properties.every((p) => p.verdict === "passed"));
  assert.deepEqual(
    exclusiveRun.liveness.map((l) => [l.property, l.verdict]),
    [
      ["freed(0)", "passed"],
      ["freed(1)", "passed"],
    ],
  );
  const shared = slots(""),
    overlap = explore(shared).properties.find((p) => p.property === "mutex");
  assert.equal(overlap.verdict, "violated");
  assert.equal(replay(shared, overlap.trace).valid, true);
  assert.equal(overlap.trace.at(-1).values["slot[1].phase"], "Held");
  // An index chosen by state is one event instance per element, and is
  // checked in range wherever it is read: a stale cursor is a
  // counterexample whose last state holds the index; a read the guard
  // protects is not.
  const cursor = (guard, top) =>
    explore(
      fixture(`machine M {
  state ready[3]: Bool = false;
  state selected: Nat in 0..${top} = 0;
  event advance when selected < ${top} { selected = selected + 1; }
  event complete when ${guard}!ready[selected] { ready[selected] = true; }
  invariant valid = selected <= 3;
}`).model,
    ).properties;
  assert.ok(
    cursor("", 2).every((p) => p.verdict === "passed"),
    "in range",
  );
  const stale = cursor("", 3).find(
    (p) => p.property === "ready[selected] in range (complete)",
  );
  assert.equal(stale.verdict, "violated");
  assert.equal(stale.trace.at(-1).values.selected, 3n);
  assert.ok(
    cursor("selected < 3 && ", 3).every((p) => p.verdict === "passed"),
    "guarded",
  );
  // A guard need not read its index: past the range, `cursor >= 3 ||`
  // still enables the event.
  const past = explore(
    fixture(`machine M {
  state ready[3]: Bool = false;
  state cursor: Nat in 0..3 = 3;
  state fired: Bool = false;
  event fire when cursor >= 3 || ready[cursor] { fired = true; }
  invariant never_fired = !fired;
}`).model,
  ).properties.find((p) => p.property === "never_fired");
  assert.equal(past.verdict, "violated");
  // Past a shorter array's range, a longer one's element is still read.
  const longer = explore(
    fixture(`machine M {
  state ready[1]: Bool = false;
  state enabled[2]: Bool = false;
  state cursor: Nat in 0..1 = 1;
  state fired: Bool = false;
  event prepare when true { enabled[1] = true; }
  event fire when (cursor >= 1 || ready[cursor]) && enabled[cursor] { fired = true; }
  invariant safe = !fired;
}`).model,
  ).properties.find((p) => p.property === "safe");
  assert.equal(longer.verdict, "violated");
  // Integer / and %: a divisor the state may make zero must not be zero
  // where it is reached; a guard that excludes zero is that proof.
  const stripe = (guard, update = "lane = pos % width;") =>
    explore(
      fixture(`machine M {
  state width: Nat in 0..4 = 2;
  state pos: Nat in 0..7 = 5;
  state lane: Nat in 0..3 = 0;
  state slot[4]: Nat in 0..1 = 0;
  event narrow when width > 0 { width = width - 1; }
  event place when ${guard} { ${update} }
  event halve when pos / 2 > 0 { pos = pos / 2; }
  invariant lane_in_width = lane <= 3;
}`).model,
    ).properties.map((p) => [p.property, p.verdict]);
  assert.deepEqual(stripe("width > 0"), [
    ["lane_in_width", "passed"],
    ["width != 0 (place)", "passed"],
  ]);
  assert.deepEqual(stripe("true"), [
    ["lane_in_width", "passed"],
    ["width != 0 (place)", "violated"],
  ]);
  // A division in an if test or an index is a choice: decided only where
  // its divisor is nonzero.
  assert.deepEqual(
    stripe("width > 0", "lane = if pos % width == 0 { 1 } else { 2 };"),
    [
      ["lane_in_width", "passed"],
      ["width != 0 (place)", "passed"],
    ],
  );
  assert.deepEqual(stripe("true", "slot[pos % width] = 1;"), [
    ["lane_in_width", "passed"],
    ["slot[pos % width] in range (place, write)", "passed"],
    ["width != 0 (place)", "violated"],
  ]);
  // A check inside a quantifier keeps its binder: one index read and one
  // divisor per binding.
  assert.deepEqual(
    explore(
      fixture(`machine M {
  state ready[1]: Bool = true;
  state cursor: Nat in 0..1 = 0;
  state widths[2]: Nat in 0..3 = 2;
  state pos: Nat in 0..7 = 5;
  state lane: Nat in 0..3 = 0;
  event narrow(i in 2) when widths[i] > 0 { widths[i] = widths[i] - 1; }
  event place when all(i in 2, pos / widths[i] > 0) { lane = 1; }
  invariant valid = all(j in 1, ready[cursor + j]);
}`).model,
    ).properties.map((p) => [p.property, p.verdict]),
    [
      ["ready[cursor + j] in range (valid)", "passed"],
      ["valid", "passed"],
      ["widths[i] != 0 (place)", "violated"],
    ],
  );
  // A List state of at most N elements: append, remove-first and
  // membership, each change checked against the bound where it is reached.
  const queue = (guards) =>
    explore(
      fixture(`machine M {
  state waiting: List<Nat> in 0..1 max 2 = [];
  event arrive(n in 2) when ${guards[0]} { waiting = waiting + [n]; }
  event serve when ${guards[1]} { waiting = waiting[1..]; }
  invariant full = waiting.count < 2 || (0 in waiting && 1 in waiting);
}`).model,
    ).properties.map((p) => [p.property, p.verdict]);
  assert.deepEqual(
    [
      queue(["waiting.count < 2 && !(n in waiting)", "waiting.count > 0"]),
      queue(["true", "true"]),
    ],
    [
      [
        ["full", "passed"],
        ["waiting not empty (serve)", "passed"],
        ["waiting within max 2 (arrive)", "passed"],
      ],
      [
        ["full", "violated"],
        ["waiting not empty (serve)", "violated"],
        ["waiting within max 2 (arrive)", "violated"],
      ],
    ],
  );
  // A queue whose append copies a 133-term x in w guard into each of its
  // 8 x 133 instances: its model's whole text can be longer than a string
  // holds, so its identity is hashed part by part.
  const longDir = mkdtempSync(join(tmpdir(), "pym-explore-"));
  try {
    const file = join(longDir, "main.pym");
    writeFileSync(
      file,
      `machine M {
  state waiting: List<Nat> in 0..7 max 133 = [];
  event arrive(n in 8) when waiting.count < 133 && !(n in waiting) { waiting = waiting + [n]; }
  event serve when waiting.count > 0 { waiting = waiting[1..]; }
  invariant small = waiting.count <= 133;
}`,
    );
    const long = lower(analyseFile(file).ir, "M");
    assert.equal(long.kind, "supported", long.reasons?.join("; "));
    assert.match(long.model.hash, /^[0-9a-f]{64}$/);
  } finally {
    rmSync(longDir, { recursive: true, force: true });
  }
  // Composed, another machine's list operations keep their receivers.
  assert.deepEqual(
    explore(
      fixture(`machine Queue {
  state waiting: List<Nat> in 0..3 max 2 = [0, 1];
  event arrive(n in 3) when true { waiting = waiting + [n]; }
  event serve when waiting.count > 0 && 0 in waiting { waiting = waiting[1..]; }
}
machine M {
  state seen: Bool = false;
  event look when Queue.waiting.count > 0 { seen = true; }
  invariant small = Queue.waiting.count <= 2;
}`).model,
    ).properties.map((p) => [p.property, p.verdict]),
    [
      ["Queue.waiting not empty (Queue.serve)", "passed"],
      ["Queue.waiting within max 2 (Queue.arrive)", "violated"],
      ["small", "passed"],
    ],
  );
  // An enum-valued if in an update is one atomic update per branch.
  const release = (extra) =>
    explore(
      fixture(`type Release = Live | Held | Detached;
machine M {
  state outcome: Release = Live;
  state kept: Bool = true;
  ${extra}
  event select when outcome == Live { outcome = if kept { Held } else { Detached }; }
  invariant kept_never_detaches = !kept || outcome != Detached;
  invariant never_detached = outcome != Detached;
}`).model,
    ).properties.map((p) => [p.property, p.verdict]);
  assert.deepEqual(release(""), [
    ["kept_never_detaches", "passed"],
    ["never_detached", "passed"],
  ]);
  assert.deepEqual(release("event drop when kept { kept = false; }"), [
    ["kept_never_detaches", "passed"],
    ["never_detached", "violated"],
  ]);
});
test("budget never passes unviolated properties and retains validated violations", () => {
  const { model } = fixture(branching);
  const result = explore(model, { stateBudget: 2 });
  assert.equal(result.completion, "state_budget");
  assert.equal(result.measurements.statesVisited, 2);
  assert.ok(
    [...result.properties, result.domain].every(
      (p) => p.verdict === "incomplete",
    ),
  );
  const initialFailure = fixture(
    `machine M { state n: Nat in 0..4 = 0; event next when n < 4 { n = n + 1; } invariant fail = false; invariant hold = true; }`,
  ).model;
  const limited = explore(initialFailure, { stateBudget: 1 });
  assert.equal(
    limited.properties.find((p) => p.property === "fail").verdict,
    "violated",
  );
  assert.equal(
    limited.properties.find((p) => p.property === "hold").verdict,
    "incomplete",
  );
  assert.equal(limited.properties[0].trace.length, 1);
});
test("domain violation is separate, replayed, and leaves other claims unresolved", () => {
  const { model } = fixture(
    `machine M { state n: Nat in 0..1 = 0; event next when n <= 1 { n = n + 1; } invariant hold = true; invariant fail = n <= 1; }`,
  );
  const result = explore(model);
  assert.equal(result.completion, "domain_boundary");
  assert.equal(result.domain.verdict, "violated");
  assert.equal(
    result.properties.find((p) => p.property === "hold").verdict,
    "incomplete",
  );
  assert.equal(
    result.properties.find((p) => p.property === "fail").verdict,
    "violated",
  );
  assert.equal(replay(model, result.domain.trace).domainViolations.length, 1);
  assert.equal(result.measurements.statesVisited, 3);
});
test("sampler fixed seed fixes walks; samples never claim exhaustive pass", () => {
  const { model } = fixture(branching);
  const options = { seed: "42", maxSteps: 8, maxSamples: 40 };
  const result = sample(model, options);
  assert.deepEqual(sample(model, options), result);
  assert.notEqual(
    sample(model, { ...options, seed: "43" }).sampling.fingerprint,
    result.sampling.fingerprint,
  );
  // Walks that reach the deadlock early still count every stuttering step.
  assert.deepEqual(result.measurements, {
    samples: 40,
    statesVisited: 5,
    transitionsTaken: 320,
    depthReached: 8,
  });
  assert.equal(
    result.properties.find((p) => p.property === "safe").verdict,
    "violated",
  );
  assert.equal(
    result.properties.find((p) => p.property === "bounded").verdict,
    "no_violation_found",
  );
  assert.equal(result.domain.verdict, "no_violation_found");
  for (const p of result.properties.filter((p) => p.trace))
    assert.equal(replay(model, p.trace).valid, true);
  assert.ok(
    !JSON.stringify(result, (_, v) =>
      typeof v === "bigint" ? String(v) : v,
    ).includes('"passed"'),
  );
});
test("indexed equality guards preserve event order, reversed guards and simultaneous updates", () => {
  const { model } = fixture(`machine M {
    state x: Nat in 0..1 = 0; state y: Nat in 0..1 = 1;
    event a when 0 == x { x = y; y = x; }
    event b when x == 0 { x = 1; }
    event c when x == 1 && y == 0 { y = 1; }
    invariant fail = x == 0;
  }`);
  const result = explore(model);
  assert.equal(result.measurements.statesVisited, 3);
  assert.deepEqual(result.properties[0].trace.at(-1).values, { x: 1n, y: 0n });
  assert.equal(replay(model, result.properties[0].trace).valid, true);
  const key = stateKeyer(model);
  assert.equal(key({ y: 0n, x: 1n }), key({ x: 1n, y: 0n }));
  assert.notEqual(key({ x: 1n, y: 0n }), key({ x: "1", y: 0n }));
});
test("failed replay is an engine error, never a counterexample", () => {
  const { model } = fixture(branching);
  const broken = {
    ...model,
    events: model.events.map((e) => ({ ...e, index: 99 })),
  };
  const result = explore(broken);
  assert.equal(result.completion, "engine_error");
  assert.match(result.error, /replay/);
  assert.ok(
    result.properties.every((p) => p.verdict === "incomplete" && !p.trace),
  );
});
test("flow violation needs original IR for source replay", () => {
  const dir = mkdtempSync(join(tmpdir(), "pym-explore-flow-"));
  try {
    const file = join(dir, "main.pym");
    writeFileSync(file, "flow f() -> Unit { assert false; return unit; }");
    const { ir } = analyseFile(file);
    const plan = lower(ir, "f");
    assert.equal(plan.kind, "supported");
    assert.equal(explore(plan.model).completion, "engine_error");
    const result = explore(plan.model, {}, ir);
    assert.equal(result.completion, "complete");
    const violation = result.properties.find((p) => p.verdict === "violated");
    assert.equal(replay(plan.model, violation.trace, ir).valid, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("invalid options fail explicitly and pre-aborted runs stay incomplete", async () => {
  const { model } = fixture(branching);
  assert.equal(explore(model, { stateBudget: 0 }).completion, "engine_error");
  assert.equal(
    sample(model, { seed: "a", maxSteps: -1, maxSamples: 1 }).completion,
    "engine_error",
  );
  let ready = false;
  const result = await runExplore(
    { method: "exhaustive", model },
    {
      signal: AbortSignal.abort(),
      onReady: () => {
        ready = true;
      },
    },
  );
  assert.equal(result.result.completion, "cancelled");
  assert.equal(ready, false);
});
