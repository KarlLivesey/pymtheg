// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { analyseFile } from "../dist/analysis/index.js";
import { compileFlow, flowGraph } from "../dist/behaviour/flow.js";
function model(source, scope = {}, byteBudget) {
  const dir = mkdtempSync(join(tmpdir(), "pym-flow-"));
  try {
    const file = join(dir, "m.pym");
    writeFileSync(file, source);
    const { ir } = analyseFile(file);
    assert.deepEqual(
      ir.diagnostics.filter((d) => d.severity === "error"),
      [],
    );
    return flowGraph(compileFlow(ir, "main", scope), byteBudget);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
test("source assertions expose real branch outcomes", () => {
  // A ranged input's default domain is within its range.
  const source =
    "type Nonzero = Nat in 1..2; flow main(a: Nonzero) -> Nonzero bound a <= 2 { return a + 0; }";
  const ranged = model(source);
  const signed = model(
    "type Step = Int in -2..1; flow main(x: Step) -> Unit { assert x > -2; }",
  );
  assert.equal(signed.initial.length, 4);
  assert.ok(signed.states.some((s) => s.error?.code === "assertion"));
  assert.throws(
    () => model(source, { inputs: { a: [0] } }),
    /outside Nonzero's range 1\.\.2/,
  );
  assert.deepEqual(
    [
      ranged.states.some((s) => s.error?.code === "range"),
      ranged.states.some((s) => s.status === "returned"),
    ],
    [false, true],
  );
  const graph = model(
    "flow main(flag: Bool) -> Unit { if flag { assert true; } else { assert false; } }",
  );
  assert.ok(graph.states.some((s) => s.error?.code === "assertion"));
  assert.ok(graph.states.some((s) => s.status === "returned"));
  // Records are equal field by field, whatever order a literal writes them in.
  const reordered = model(
    "type Pair = { a: Nat, b: Nat }; flow main() -> Unit { let x = Pair { a: 1, b: 2 }; let y = Pair { b: 2, a: 1 }; assert x != y; }",
  );
  assert.ok(reordered.states.some((s) => s.error?.code === "assertion"));
});
test("tagged outcomes and nested calls share source semantics", () => {
  const graph = model(
    "type E = Failed; op choose() -> Result<Unit, E>; flow inner() -> Result<Unit, E> { call choose() as r; propagate r; } flow main() -> Unit { call inner() as r; match r { Ok(v) => { assert true; } Failed => { assert false; } } }",
  );
  assert.ok(graph.states.some((s) => s.status === "violated"));
  assert.ok(graph.edges.some((e) => e.operation === "choose"));
  const other = model(
    "type E = Failed | Lost; op choose() -> Result<Unit, E>; flow main() -> Unit { call choose() as r; match r { Ok(v) => { assert true; } _ => { assert false; } } }",
  );
  assert.ok(other.states.some((s) => s.status === "violated"));
  const exit = model(
    "type E = Failed | Lost; op choose() -> Result<Unit, E>; flow main() -> Unit { call choose() as r; let code = match r { Ok(v) => 0, Failed => 1, _ => if true { 3 } else { 4 } }; assert code < 3; }",
  );
  assert.ok(exit.states.some((s) => s.status === "violated"));
  assert.ok(exit.states.some((s) => s.status === "returned"));
  // Parallel calls run in every order, and their results join afterwards.
  const together = model(
    "type E = Failed; op a() -> Result<Unit, E>; op b() -> Result<Unit, E>; flow main() -> Unit { parallel { call a() as x; call b() as y; } match x { Ok(v) => { } Failed => { assert false; } } match y { Ok(v) => { } Failed => { } } }",
  );
  const choices = together.edges.filter(
    (e) => e.operation === "parallel branch",
  );
  assert.ok(
    new Set(choices.map((e) => e.from)).size < choices.length,
    "a state offers both branches",
  );
  assert.ok(together.edges.some((e) => e.operation === "parallel join"));
  // A fan-out: after a failure, the other calls are skipped or stopped.
  const fanned = model(
    "type E = Failed; op g(n: Nat) -> Result<Unit, E>; flow h(n: Nat) -> Result<Unit, E> { call g(n) as x; propagate x; } flow main() -> Unit { parallel for i in 2 { call h(i) as r; } match r { Ok(v) => { } Failed => { assert false; } } }",
  );
  for (const operation of ["parallel skip", "parallel stop", "parallel join"])
    assert.ok(
      fanned.edges.some((e) => e.operation === operation),
      operation,
    );
  assert.ok(fanned.states.some((s) => s.status === "violated"));
  assert.ok(fanned.states.some((s) => s.status === "returned"));
  // A Unit call's binding joins to unit, as it is typed.
  const units = model(
    "op work(n: Nat) -> Unit; flow main() -> Unit { parallel for i in 1 { call work(i) as combined; } assert combined == unit; return unit; }",
  );
  assert.equal(
    units.states.some((s) => s.status === "violated"),
    false,
  );
  // A huge count stays a range: too many orders is reported, not allocated.
  assert.throws(
    () =>
      model(
        "op work(n: Nat) -> Unit; flow main() -> Unit { parallel for i in 4294967296 { call work(i); } }",
      ),
    /exploring every order needs more than maxStates=5000/,
  );
  assert.ok(together.states.some((s) => s.status === "violated"));
  // Protocol calls in parallel branches interleave on the shared machine:
  // both submits may come before either answer.
  const racing = (guard, block) =>
    model(
      `machine C { state inflight: Nat in 0..2 = 0; event send when ${guard} { inflight = inflight + 1; } event ack when inflight > 0 { inflight = inflight - 1; } invariant one = inflight <= 1; } op save() -> Unit protocol C { submit send; outcome unit when inflight == 0; }; flow inner() -> Unit { call save(); return unit; } flow main() -> Unit { ${block} return unit; }`,
    );
  // The same for a parallel block and a fan-out, one pending call each,
  // also from inside a flow a branch calls (the branch waits, parked).
  for (const block of [
    "parallel { call save(); call save(); }",
    "parallel for i in 2 { call save(); }",
    "parallel { call inner(); call inner(); }",
    "parallel for i in 2 { call inner(); }",
  ]) {
    assert.ok(
      racing("true", block).states.some((s) => s.error?.code === "environment"),
      block,
    );
    const serial = racing("inflight == 0", block);
    assert.equal(
      serial.states.some((s) => s.status === "violated"),
      false,
      block,
    );
    assert.ok(
      serial.states.some((s) => s.status === "returned"),
      block,
    );
  }
  // A helper's own parallel block waiting for answers parks its branch as
  // well: the outer block's other branch still runs, and here its submit is
  // what lets the inner calls be answered, so every order returns.
  const nested = (helper) =>
    model(
      `machine D { state asked: Nat in 0..2 = 0; state poked: Bool = false; event go when asked < 2 { asked = asked + 1; } event poke when !poked { poked = true; } invariant ok = asked <= 2; } op ask(id: Nat) -> Unit protocol D { submit go; outcome unit when poked; }; op ping() -> Unit protocol D { submit poke; outcome unit when true; }; flow helper() -> Unit { ${helper} return unit; } flow main() -> Unit { parallel { call helper(); call ping(); } return unit; }`,
    );
  for (const helper of [
    "parallel { call ask(1); call ask(2); }",
    "parallel for i in 2 { call ask(i); }",
  ]) {
    const graph = nested(helper);
    assert.ok(
      graph.states.some((s) => s.status === "returned"),
      helper,
    );
    assert.deepEqual(graph.blocked ?? [], [], helper);
  }
  // Branch blocks run as threads sharing a channel: a pipeline returns with
  // its producer waiting on the full channel; a receiver on a channel no
  // branch closes waits for ever; a second close is a violation.
  const pipeline = (producer) =>
    model(
      `op work(n: Nat) -> Unit; flow main() -> Unit { let q: Channel<Nat> = channel(1); parallel { branch { ${producer} } branch { for n in q { call work(n); } } } return unit; }`,
    );
  const piped = pipeline("for i in 3 { send q(i); } close q;");
  assert.ok(piped.states.some((s) => s.status === "returned"));
  assert.equal(
    piped.states.some((s) => s.status === "violated"),
    false,
  );
  assert.deepEqual(piped.blocked ?? [], []);
  assert.ok(
    pipeline("for i in 2 { send q(i); }").blocked?.some((b) =>
      /q, which is empty and never closed/.test(b.message),
    ),
  );
  assert.ok(
    pipeline("send q(1); close q; close q;").states.some(
      (s) => s.error?.code === "channel",
    ),
  );
  // A branch's call to a flow is one step, to where its run ends: no state
  // inside the call is held, and the pipeline still returns.
  const called = model(
    "flow count(n: Nat) -> Unit { for i in 3 { let m = i + n; } return unit; } flow main() -> Unit { let q: Channel<Nat> = channel(1); parallel { branch { for i in 2 { send q(i); } close q; } branch { for n in q { call count(n); } } } return unit; }",
  ).states;
  assert.deepEqual(
    [
      called.some((s) => s.frames.length > 1 && s.frames[0].threads),
      called.some((s) => s.status === "returned"),
    ],
    [false, true],
  );
  // A call that parks at a protocol call in an outer call-only parallel
  // block is stepped, not summarised: its block's other branch still finds
  // its assertion.
  assert.ok(
    model(
      "machine Desk { state n: Nat in 0..2 = 0; event go when n < 2 { n = n + 1; } invariant ok = n <= 2; } op ask() -> Unit effects(remote.S) protocol Desk { submit go; outcome unit when true; }; flow helper() -> Unit effects(remote.S) { call ask(); return unit; } flow worker() -> Unit effects(remote.S) { let q: Channel<Nat> = channel(1); parallel { branch { call helper(); send q(1); } branch { recv q as got; assert got == Some(2); } } return unit; } flow noop() -> Unit { return unit; } flow main() -> Unit effects(remote.S) { parallel { call worker(); call noop(); } return unit; }",
    ).states.some((s) => s.error?.code === "assertion"),
  );
  // A send on a closed, full channel is a violation, not a wait; an
  // evaluation error in one branch fails only that branch's step, so the
  // other branch's assertion is still found.
  const codes = (source, scope) =>
    new Set(model(source, scope).states.map((s) => s.error?.code));
  assert.deepEqual(
    [
      codes(
        "flow main() -> Unit { let q: Channel<Nat> = channel(1); parallel { branch { send q(1); close q; } branch { send q(2); } } return unit; }",
      ).has("channel"),
      codes(
        "flow main(xs: List<Nat>) -> Unit bound xs <= 1 { parallel { branch { let first = xs[0]; } branch { assert false; } } return unit; }",
        { inputs: { xs: [[]] } },
      ).has("assertion"),
    ],
    [true, true],
  );
  // A failing local step ends only its branch: the others keep taking
  // their local steps alone, and both violations are found well within
  // the default state limit.
  const four = model(
    "flow main(xs: List<Nat>) -> Unit bound xs <= 1 { parallel { branch { let first = xs[0]; } branch { for i in 5 { let n = i; } } branch { for i in 5 { let n = i; } } branch { for i in 5 { let n = i; } assert false; } } return unit; }",
    { inputs: { xs: [[]] } },
  ).states;
  assert.deepEqual(
    [
      ["index", "assertion"].every((code) =>
        four.some((s) => s.error?.code === code),
      ),
      four.length < 200,
    ],
    [true, true],
    String(four.length),
  );
  // recv gives Some(value), then None once the channel is closed and
  // drained; select runs one arm that can go on, every choice explored.
  const chosen = model(
    "op work(n: Nat) -> Unit; flow main() -> Unit { let a: Channel<Nat> = channel(1); let b: Channel<Nat> = channel(1); parallel { branch { send a(1); close a; } branch { send b(2); close b; } branch { recv a as first; match first { Some(n) => { call work(n); } None => { } } let mut ended = 0; while ended < 2 bound 4 { select { recv a as x => { match x { Some(v) => { } None => { ended = ended + 1; } } } recv b as y => { match y { Some(v) => { } None => { ended = ended + 1; } } } } } } } return unit; }",
  );
  assert.ok(chosen.states.some((s) => s.status === "returned"));
  assert.deepEqual(
    [chosen.states.some((s) => s.status === "violated"), chosen.blocked ?? []],
    [false, []],
  );
  assert.ok(
    pipeline(
      "send q(1); close q; for n in 1 { select { send q(n) => { } } }",
    ).states.some((s) => s.error?.code === "channel"),
  );
  // Steps that touch only a branch's own locals are taken one branch at a
  // time; the shared ones still interleave fully. A violation that needs the
  // second branch's send to come first, between local steps, is found.
  const ordered = (second) =>
    model(
      `flow main() -> Unit { let q: Channel<Nat> = channel(2); parallel { branch { let a = 1; let b = a + 1; send q(a); let c = b + 1; } branch { let d = 2; send q(${second}); let e = d + 1; } branch { recv q as first; assert first == Some(1); } } return unit; }`,
    ).states;
  assert.ok(ordered("d").some((s) => s.status === "violated"));
  assert.ok(ordered("d").some((s) => s.status === "returned"));
  assert.equal(
    ordered("1").some((s) => s.status === "violated"),
    false,
  );
  // Shared frame state keeps the interleaving. A call between a retry's
  // attempt and its test changes the outcome the test reads; a branch owning
  // a resource may be cancelled while another branch's helper runs. Two
  // branches' channels of one name are each their own.
  const retried = model(
    "type E = Busy; flow acquire() -> Result<Unit, E> { return Busy; } op heartbeat() -> Unit; flow main() -> Unit { parallel { branch { let mut attempts = 0; retry 2 on Busy { attempts = attempts + 1; call acquire() as r; match r { Ok(v) => { } Busy => { } } } assert attempts == 2; } branch { call heartbeat(); } } return unit; }",
  ).states;
  assert.ok(retried.some((s) => s.error?.code === "assertion"));
  const owning = model(
    "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; Closed -> Closed; } flow helper() -> Unit { assert true; return unit; } flow main() -> Unit effects(state.File) { parallel { branch { own f: File; transition f -> Closed; } branch { call helper(); } } return unit; }",
  ).states;
  assert.ok(owning.some((s) => s.error?.code === "resource"));
  const reopened = model(
    "flow main() -> Unit { parallel { branch { let q: Channel<Nat> = channel(1); send q(1); recv q as x; assert x == Some(1); } branch { let q: Channel<Nat> = channel(1); send q(2); recv q as y; assert y == Some(2); } } return unit; }",
  );
  assert.deepEqual(
    [
      reopened.blocked ?? [],
      reopened.states.filter((s) => s.error).map((s) => s.error.code),
      reopened.states.some((s) => s.status === "returned"),
    ],
    [[], [], true],
  );
  // A branch's string local naming an enclosing channel removes nothing.
  const labelled = model(
    'flow main() -> Unit { let q: Channel<Nat> = channel(1); parallel { branch { send q(1); } branch { let label = "q"; assert label == "q"; } } parallel { branch { recv q as got; assert got == Some(1); } branch { assert true; } } return unit; }',
  );
  assert.deepEqual(
    [
      labelled.states.filter((s) => s.error).map((s) => s.error.code),
      labelled.states.some((s) => s.status === "returned"),
    ],
    [[], true],
  );
  // A protocol machine's enum and record state are read as written: the
  // only answer after the submit is the one its finish event enables.
  const desk = (check) =>
    model(
      `type Phase = Idle | Busy | Done; type Seen = { busy: Bool }; machine Desk { state phase: Phase = Idle; state seen: Seen = Seen { busy: false }; event take when phase == Idle { phase = Busy; seen = Seen { busy: true }; } event finish when phase == Busy { phase = Done; } invariant ok = true; } op ask() -> Bool protocol Desk { submit take; outcome true when phase == Done && seen.busy; outcome false when phase == Idle; }; flow main() -> Unit { call ask() as r; assert ${check}; return unit; }`,
    ).states;
  assert.ok(desk("r").some((s) => s.status === "returned"));
  assert.equal(
    desk("r").some((s) => s.status === "violated"),
    false,
  );
  assert.ok(desk("!r").some((s) => s.error?.code === "assertion"));
  const early = model(
    "type E = Failed; op choose() -> Result<Unit, E>; flow main() -> Result<Unit, E> { call choose() as r; let v = r?; assert false; return Ok(unit); }",
  );
  assert.ok(early.states.some((s) => s.status === "violated"));
  assert.ok(early.states.some((s) => s.status === "returned"));
});
test("a mutable accumulator carries its value across iterations", () => {
  const graph = model(
    "flow main(N: Nat) -> Unit bound N <= 3 { let mut total = 0; for i in N { total = total + 1; } assert total < 3; }",
  );
  assert.ok(graph.states.some((s) => s.status === "violated"));
  assert.ok(graph.states.some((s) => s.status === "returned"));
  // The states a graph holds are budgeted by their size: past it, the
  // result is a reported budget, never a truncated check.
  assert.throws(
    () =>
      model(
        "flow main(N: Nat) -> Unit bound N <= 3 { let mut total = 0; for i in N { total = total + 1; } assert total < 3; }",
        {},
        4000,
      ),
    /Flow graph exceeds its memory budget: \d+ states hold about .*; no truncated check was performed/,
  );
  const capped = model(
    "flow main(N: Nat) -> Unit bound N <= 3 { let mut n = 0; while n < N bound 2 { n = n + 1; } }",
  );
  assert.ok(capped.states.some((s) => s.error?.code === "assertion"));
  assert.ok(capped.states.some((s) => s.status === "returned"));
  // A list joined in a loop holds every element added.
  const joined = model(
    "flow main(N: Nat) -> Unit bound N <= 3 { let mut out: List<Nat> = []; for i in N { out = out + [i]; } assert out.count < 3; }",
  );
  assert.ok(joined.states.some((s) => s.status === "violated"));
  assert.ok(joined.states.some((s) => s.status === "returned"));
  // Map and Set accumulators: lookups, updates and sizes see the actual entries.
  const ports = (check) =>
    model(
      `type Port = { name: String, port: Nat }; flow main(sinks: List<Port>) -> Unit bound sinks <= 2 { let mut seen: Map<Nat, String> = Map(); let mut ports: Set<Nat> = Set(); let mut clashes = 0; for s in sinks { ports = ports.insert(s.port); match seen.get(s.port) { Some(o) => { clashes = clashes + 1; } None => { seen = seen.insert(s.port, s.name); } } } assert ${check}; }`,
      {
        inputs: {
          sinks: [
            [
              { name: "a", port: "1" },
              { name: "b", port: "2" },
            ],
            [
              { name: "a", port: "1" },
              { name: "b", port: "1" },
            ],
          ],
        },
      },
    ).states.some((s) => s.status === "violated");
  assert.equal(
    ports(
      'seen.size + clashes == sinks.count && seen.remove(1).size < seen.size && ports.size == seen.size && ports.has(1) && ports.remove(1).size < ports.size && ports.insert(7).has(7) && seen.insert(9, "z").get(9) == Some("z") && seen.get(1) == Some("a") && None != seen.get(1) && seen.get(3) == None',
    ),
    false,
  );
  assert.equal(ports("clashes == 0"), true);
  // A lookup compared with a variant sees the actual entry.
  assert.equal(ports('seen.get(2) == Some("b")'), true);
  // Membership and quantifiers evaluate over the actual list.
  const violated = (check) =>
    model(
      `flow main(xs: List<Nat>) -> Unit bound xs <= 2 { assert ${check}; }`,
      { inputs: { xs: [[], ["1"], ["1", "2"]] } },
    ).states.some((s) => s.status === "violated");
  assert.equal(violated("all(x in xs, x > 0) && !(0 in xs)"), false);
  assert.equal(violated("any(x in xs, x == 2)"), true);
  // A record update keeps the fields it does not set.
  const src = (check) =>
    `type T = { a: Nat, b: Nat }; flow main(n: Nat) -> Unit bound n <= 2 { let t = T { a: n, b: 5 }; let u = T { a: 1, ..t }; assert ${check}; }`;
  const updated = (check) =>
    model(src(check)).states.some((s) => s.status === "violated");
  assert.equal(updated("u.a == 1 && u.b == 5"), false);
  assert.equal(updated("u.b == 4"), true);
  // A method called through a record field sees that field's collection.
  const fieldCalls = (e) =>
    model(
      `type E = { base: Map<String, Nat>, ids: Set<Nat> }; rule known(e: E, k: String) -> Bool = match e.base.get(k) { Some(n) => n > 0, None => false }; flow main(e: E) -> Unit { let more = e.base.insert("b", 2); assert more.size == e.base.size + 1 && known(e, "a") == e.ids.has(1); }`,
      { inputs: { e } },
    ).states.some((s) => s.status === "violated");
  assert.equal(
    fieldCalls([
      { base: { a: "1" }, ids: ["1"] },
      { base: {}, ids: [] },
    ]),
    false,
  );
  assert.equal(fieldCalls([{ base: { a: "1" }, ids: [] }]), true);
});
test("bounded loops include zero iterations and short circuiting", () => {
  const graph = model(
    "flow main(N: Nat) -> Unit bound N <= 2 { for i in N { assert i < 2; } assert true || false; }",
  );
  assert.equal(
    graph.states.some((s) => s.status === "violated"),
    false,
  );
  assert.equal(graph.initial.length, 3);
});
const resourceSource =
  "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; Closed -> Closed; } type E = Failed; op open() -> Result<File,E> effects(state.File) creates result; ";
test("resource creation, failure, and cancellation are preserved in execution", () => {
  const graph = model(
    resourceSource +
      "flow main() -> Unit effects(state.File) { call open() as r; match r { Ok(f) => { transition f -> Closed; return unit; } Failed => { return unit; } } } on cancel { transition f -> Closed; }",
  );
  assert.ok(graph.states.some((s) => s.status === "cancelled"));
  assert.ok(graph.states.some((s) => s.status === "returned"));
  assert.equal(
    graph.states.some((s) => s.error?.code === "resource"),
    false,
  );
  // A created List<File>: each element is settled in a loop, also when
  // cancellation comes before the list exists or part way through it.
  const many =
    "op openAll(n: Nat) -> List<File> effects(state.File) creates result bound result <= 2; flow main(n: Nat) -> Unit effects(state.File) bound n <= 1 { call openAll(n) as files; ";
  const cleanup = " on cancel { for f in files { transition f -> Closed; } }";
  const closed = model(
    resourceSource +
      many +
      "for f in files { transition f -> Closed; } return unit; }" +
      cleanup,
  );
  assert.ok(closed.states.some((s) => s.status === "cancelled"));
  assert.equal(
    closed.states.some((s) => s.error?.code === "resource"),
    false,
  );
  const leaked = model(resourceSource + many + "return unit; }" + cleanup);
  assert.ok(leaked.states.some((s) => s.error?.code === "resource"));
});
test("returning without cleanup creates a resource counterexample", () => {
  const graph = model(
    resourceSource +
      "flow main() -> Unit effects(state.File) { call open() as r; match r { Ok(f) => { return unit; } Failed => { return unit; } } } on cancel { transition f -> Closed; }",
  );
  assert.ok(graph.states.some((s) => s.error?.code === "resource"));
  // A protocol operation's created handle (`_`) is the caller's to settle;
  // one it takes is settled by its contract.
  const lent = (handled) =>
    model(
      resourceSource +
        `machine Disk { state calls: Nat in 0..2 = 0; event go when calls < 2 { calls = calls + 1; } invariant ok = calls <= 2; } op lend() -> Result<File,E> effects(state.File) creates result protocol Disk { submit go; outcome Ok(_) when calls > 0; outcome Failed when calls == 0; }; op store(take f: File) -> Result<Unit,E> effects(state.File) settles f on (Ok, Failed, Cancelled) protocol Disk { submit go; outcome Ok(unit) when true; outcome Failed when false; }; flow main() -> Unit effects(state.File) { call lend() as r; match r { Ok(f) => { ${handled} return unit; } Failed => { return unit; } } } on cancel { transition f -> Closed; }`,
    ).states;
  const stored = lent(
    "call store(take f) as s; match s { Ok(v) => { } Failed => { } }",
  );
  assert.ok(stored.some((s) => s.status === "returned"));
  assert.equal(
    stored.some((s) => s.status === "violated"),
    false,
  );
  assert.ok(lent("").some((s) => s.error?.code === "resource"));
  // A claim handed to a protocol-linked operation: cancelled before the
  // call, only the flow's own `on cancel` settles it; cancelled while the
  // answer is pending (a lost acknowledgement), the claim stays Held and the
  // operation's Cancelled contract settles it; a contract without Cancelled
  // is refused, never assumed.
  const retiring = (onCancel, settles = "Ok, Interrupted, Cancelled") =>
    model(
      `resource Claim { states Held, Released; initial Held; terminal Released; Held -> Released; } machine Target { state stage: Nat in 0..2 = 0; event submit when stage == 0 { stage = 1; } event interrupt when stage == 1 { stage = 2; } invariant legalStage = stage <= 2; } type Failure = Interrupted; op retire(take claim: Claim) -> Result<Unit, Failure> effects(remote.Target, state.Claim) settles claim on (${settles}) protocol Target { submit submit; outcome Ok(unit) when stage == 1; outcome Interrupted when stage == 2; }; flow main(take claim: Claim) -> Result<Unit, Failure> effects(remote.Target, state.Claim) { call retire(take claim) as outcome; propagate outcome; }${onCancel}`,
    ).states;
  assert.ok(retiring("").some((s) => s.error?.code === "resource"));
  const released = retiring(" on cancel { transition claim -> Released; }");
  assert.equal(
    released.some((s) => s.status === "violated"),
    false,
  );
  assert.ok(
    released.some(
      (s) =>
        s.status === "cancelled" &&
        Object.values(s.resources).some((r) => r.state === "Held" && r.settled),
    ),
  );
  assert.throws(
    () =>
      retiring(
        " on cancel { transition claim -> Released; }",
        "Ok, Interrupted",
      ),
    /No settlement contract for retire\.claim on Cancelled/,
  );
});
test("abstract postconditions restrict outcomes, while rule contracts are actually checked", () => {
  const g = model(
    "op pick() -> Bool ensures result; flow main() -> Unit { call pick() as answer; assert answer; }",
  );
  assert.equal(
    g.states.some((s) => s.status === "violated"),
    false,
  );
  assert.ok(
    g.assumptions.some((assumption) =>
      /Postconditions.*assumed/.test(assumption),
    ),
    "Restricting abstract outcomes must retain the assumed guarantee as evidence",
  );
  const invalid = model(
    "rule requirePositive(n: Nat) -> Bool requires n > 0 = true; flow main(n: Nat) -> Unit bound n <= 1 { assert requirePositive(n); }",
  );
  assert.ok(invalid.states.some((s) => s.error?.code === "precondition"));
});
test("finite inputs cannot silently exceed declared cardinality or invent fields", () => {
  const named = model(
    "op fetch(result: Nat) -> Nat bound result <= 2; flow main(n: Nat) -> Unit bound n <= 3 { call fetch(n) as value; assert value <= 2; }",
    { results: { fetch: [3] } },
  );
  assert.ok(named.states.some((s) => s.error?.code === "precondition"));
  assert.ok(named.states.some((s) => s.error?.code === "assertion"));
  assert.throws(
    () =>
      model("flow main(n: Nat) -> Unit bound n <= 2 { assert n < 3; }", {
        inputs: { n: [3] },
      }),
    /exceeds its declared bound/,
  );
  assert.throws(
    () =>
      model("type R = { ok: Bool }; flow main(r: R) -> Unit { assert r.ok; }", {
        inputs: { r: [{ ok: true, extra: false }] },
      }),
    /Unknown field/,
  );
  // A field may be bounded like a parameter: its values are enumerated, and
  // a supplied record may not exceed it.
  const related =
    "type C = { max: Nat }; flow main(n: Nat, c: C) -> Unit requires n <= c.max bound n <= 2 bound c.max <= 3 { assert n <= c.max; }";
  assert.ok(model(related));
  assert.throws(
    () => model(related, { inputs: { c: [{ max: 4 }] } }),
    /c\.max exceeds its declared bound 3/,
  );
  const collection =
    "type Cart = { ids: Set<Nat> }; flow accept(cart: Cart) -> Unit bound cart.ids <= 1 { }";
  const carts = { inputs: { cart: [{ ids: [1] }, { ids: [1, 2] }] } };
  assert.throws(
    () =>
      model(
        collection + " flow main(cart: Cart) -> Unit bound cart.ids <= 1 { }",
        carts,
      ),
    /cart\.ids exceeds its declared bound 1 .*inputs\.cart example 2/,
  );
  const calls = model(
    collection + " flow main(cart: Cart) -> Unit { call accept(cart); }",
    carts,
  );
  assert.ok(calls.states.some((s) => s.status === "returned"));
  assert.ok(
    calls.states.some(
      (s) => s.error?.message === "Call exceeds cart.ids bound 1",
    ),
  );
  const outcomes = model(
    "type E = Failed(Nat); flow accept(x: Result<Nat, E>) -> Unit bound x <= 2 { } flow main(x: Result<Nat, E>) -> Unit { call accept(x); }",
    {
      inputs: {
        x: [
          { tag: "Ok", value: 3 },
          { tag: "Failed", value: 3 },
        ],
      },
    },
  );
  assert.ok(outcomes.states.some((s) => s.status === "returned"));
  assert.ok(
    outcomes.states.some((s) => s.error?.message === "Call exceeds x bound 2"),
  );
});
test("a flow without business properties cannot masquerade as five safety passes", async () => {
  const { lower } = await import("../dist/behaviour/model.js");
  const dir = mkdtempSync(join(tmpdir(), "pym-vacuity-"));
  try {
    const file = join(dir, "plain.pym");
    writeFileSync(file, "flow main() -> Unit { return unit; }");
    const { ir } = analyseFile(file);
    const plan = lower(ir, "main");
    assert.equal(plan.kind, "supported");
    assert.deepEqual(
      plan.model.properties.map((p) => p.source),
      ["executionSafe"],
    );
    assert.ok(
      plan.model.assumptions.some((a) =>
        a.includes("no business-safety claim"),
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("external effect atomicity must be a visible source decision", () => {
  assert.throws(
    () =>
      model(
        "op remote() -> Unit effects(network.Service); flow main() -> Unit effects(network.Service) { call remote(); assert true; }",
      ),
    /explicit atomic assumption or link a protocol/,
  );
  const graph = model(
    "op remote() -> Unit effects(network.Service) atomic; flow main() -> Unit effects(network.Service) { call remote(); assert true; }",
  );
  assert.ok(
    graph.assumptions.some((a) =>
      a.includes("atomic boundary explicitly assumed"),
    ),
  );
});

// A flow that calls an operation verifies through the CLI with its baseline verdict.
const root = resolve(import.meta.dirname, "..");
const fixture = join(root, "test/fixtures/flow-lowering-pure/calls-op.pym");
const discovery = join(root, "examples/self/discovery.pym");
for (const [file, entry] of [
  [fixture, "stampOnce"],
  [discovery, "selectSourceTree"],
]) {
  test(`${file.split("/").at(-1)}#${entry}: verify reports no B106 and the baseline verdict`, () => {
    const p = spawnSync(
      process.execPath,
      [
        join(root, "dist/cli/main.js"),
        "verify",
        file,
        "--entry",
        entry,
        "--format",
        "json",
        "--timeout",
        "120s",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    const report = JSON.parse(p.stdout);
    const codes = JSON.stringify(report).match(/"B106"/g) ?? [];
    assert.deepEqual(codes, [], p.stdout.slice(0, 2000));
    const result = report.results.find((r) => r.analysisKind === "behaviour");
    assert.ok(result, p.stdout.slice(0, 2000));
    assert.equal(result.propertyId, `${file}#${entry}/invariant/executionSafe`);
    assert.equal(result.outcome, "no_counterexample");
    assert.equal(result.completion, "complete");
    assert.equal(p.status, 0, p.stdout.slice(0, 2000));
  });
}
