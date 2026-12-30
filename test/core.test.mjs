// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyseFile } from "../dist/analysis/index.js";
import { exitStatus } from "../dist/reporting/report.js";
import { json } from "../dist/shared/identity.js";
/**
 * What `pymtheg check FILE --format json` reports and exits with: the CLI's
 * analysis worker runs analyseFile on the file, prints the report with
 * json() and exits with exitStatus(report). Run in this process, without a
 * CLI process per check.
 */
export function check(source) {
  const dir = mkdtempSync(join(tmpdir(), "pym-test-"));
  try {
    const file = join(dir, "main.pym");
    writeFileSync(file, source);
    const { report } = analyseFile(file);
    return { code: exitStatus(report), report: JSON.parse(json(report)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const codes = (r) => r.report.diagnostics.map((d) => d.code);
test("actual syntax and UTF-16 token spans", () => {
  const r = check("// 🌍\nrule ok(x: Int) -> Bool = x ≥ 0;");
  assert.equal(r.code, 1);
  const d = r.report.diagnostics.find((d) => d.code === "P001");
  assert.equal(d.span.start, "// 🌍\nrule ok(x: Int) -> Bool = x ".length);
  assert.equal(d.span.end, d.span.start + 1);
});
test("signature fields and effect targets with declaration locations", () => {
  const r = check(
    "type A = { active: Bool }; rule bad(a: A) -> Bool = a.missing; op read(n: Int) -> Unit effects(remote.A); flow f() -> Unit effects(remote.B) { call read(true, 2); }",
  );
  assert.ok(codes(r).includes("T005"));
  assert.ok(codes(r).includes("T004"));
  assert.ok(codes(r).includes("T002"));
  assert.ok(codes(r).includes("E002"));
  assert.ok(r.report.diagnostics.find((d) => d.code === "T004").related.length);
});
test("holes isolated through resolved dependencies", () => {
  const r = check(
    'flow payment() -> Unit { unknown "reconcile"; } flow pure() -> Unit { return unit; } flow consumer() -> Unit { call payment(); }',
  );
  assert.equal(r.code, 2);
  const byName = (name) =>
    r.report.results.find((x) => x.propertyId.includes("#" + name + "/"));
  assert.equal(byName("pure").outcome, "established");
  assert.equal(byName("payment").completion, "incomplete");
  assert.equal(byName("consumer").completion, "incomplete");
});
test("outcome addition breaks consumer and valid propagation remains valid", () => {
  const src =
    "type Error = Declined | OutcomeUnknown; op pay() -> Result<Int, Error>; flow f() -> Result<Int, Error> { call pay() as r; propagate r; }";
  assert.equal(check(src).code, 0);
  const bad = src.replace(
    "propagate r;",
    "match r { Ok(v) => { return Ok(v); } Declined => { return Declined; } }",
  );
  assert.ok(codes(check(bad)).includes("C002"));
  assert.ok(
    codes(check(src.replace("propagate r;", "return Bogus;"))).includes("N002"),
  );
  // A fan-out keeps no value per element.
  assert.ok(
    codes(
      check(
        src.replace(
          "call pay() as r;",
          "parallel for i in 2 { call pay() as r; }",
        ),
      ),
    ).includes("C012"),
  );
  // A channel is used only inside the branch blocks of a parallel block,
  // which change no outer local; its capacity is a positive number.
  const channel = (body, capacity = 2) =>
    codes(
      check(
        `op work(n: Nat) -> Unit; flow f() -> Unit { let q: Channel<Nat> = channel(${capacity}); let mut seen = 0; ${body} return unit; }`,
      ),
    );
  const pipeline =
    "parallel { branch { send q(1); close q; } branch { for n in q { call work(n); } } }";
  assert.ok(!channel(pipeline).includes("C015"));
  assert.ok(
    !channel(
      "parallel { branch { send q(1); close q; } branch { recv q as x; select { recv q as y => { } } } }",
    ).includes("C015"),
  );
  for (const misuse of [
    channel("send q(1);"),
    channel("recv q as x;"),
    channel("select { send q(1) => { } }"),
    channel("parallel { branch { seen = 1; } }"),
    channel(pipeline, 0),
  ])
    assert.ok(misuse.includes("C015"), JSON.stringify(misuse));
});
test("pure rule cannot hide an operation call", () =>
  assert.ok(
    codes(
      check("op io() -> Bool effects(remote.X); rule hidden() -> Bool = io();"),
    ).includes("E001"),
  ));
test("parser recovery cannot establish costs/types", () => {
  const r = check(
    "flow broken() -> Unit { let x = ; } flow healthy() -> Unit { return unit; }",
  );
  assert.equal(r.code, 1);
  assert.ok(r.report.results.every((x) => x.outcome !== "established"));
});
const work = "op tick() -> Unit cost calls exact 1; ";
const cost = (r, name, metric = "calls") =>
  r.report.results.find((x) =>
    x.propertyId.includes("#" + name + "/cost/" + metric),
  ).witnessOrDerivation;
test("cost composition derives 3N, hoisted 1+2N, budget is not work", () => {
  const r = check(
    work +
      "flow q(N: Nat) -> Unit bound N <= 200 budget calls <= 600 { for i in N { call tick(); call tick(); call tick(); } } flow better(N: Nat) -> Unit bound N <= 200 { call tick(); for i in N { call tick(); call tick(); } } flow drained() -> Unit { let q: Channel<Nat> = channel(2); parallel { branch { send q(1); send q(2); } } parallel { branch { send q(3); close q; } branch { for n in q { call tick(); } } } return unit; }",
  );
  assert.equal(r.code, 0);
  assert.equal(cost(r, "q").expression, "3 * N");
  assert.equal(cost(r, "q").maximum, "600");
  assert.equal(cost(r, "better").expression, "1 + 2 * N");
  assert.equal(cost(r, "better").maximum, "401");
  // A receiving loop may drain what an earlier block left buffered.
  assert.equal(cost(r, "drained").maximum, "3");
});
test("cost zero, exclusive branch, early return, bounded retry and nested scan", () => {
  const r = check(
    work +
      'type Err = Retry; flow zero() -> Unit { for i in 0 { unknown "unreachable"; } } flow branch(b: Bool) -> Unit { if b { call tick(); } else { call tick(); call tick(); } } flow early() -> Unit { for i in 100 { call tick(); return unit; } call tick(); } flow retrying() -> Unit { retry 3 on Retry { call tick(); } } flow scan(N: Nat) -> Unit bound N <= 20 { for i in N { for j in N { call tick(); } } } op failing() -> Result<Unit, Err> cost calls exact 1;',
  );
  assert.equal(cost(r, "zero").maximum, "0");
  assert.equal(cost(r, "branch").maximum, "2");
  assert.equal(cost(r, "early").maximum, "1");
  assert.equal(cost(r, "retrying").maximum, "3");
  assert.equal(cost(r, "scan").maximum, "400");
  assert.equal(cost(r, "scan").expression, "N * N");
});
test("let mut locals accumulate, and a loop's additions bound a size after it", () => {
  const r = check(
    work +
      "flow sum(xs: List<Nat>) -> Nat bound xs <= 3 { let mut total = 0; for x in xs { total = total + x; } return total; } flow grow(xs: List<Nat>) -> Unit bound xs <= 3 { let mut n = 0; for x in xs { n = n + 1; } for i in n { call tick(); } }",
  );
  assert.deepEqual(
    r.report.diagnostics.filter((d) => d.severity === "error"),
    [],
  );
  // A counter the loop only adds onto: 0 plus 1 per run.
  assert.equal(cost(r, "grow").maximum, "3");
  // An addition that reads a local the loop changes is not fixed per run.
  const moving = check(
    work +
      "flow main(N: Nat) -> Unit bound N <= 3 { let mut step = 1; let mut count = 0; for i in N { step = step + 1; count = count + step; } for j in count { call tick(); } }",
  );
  assert.equal(cost(moving, "main").classification, "unknown");
  const loops = check(
    work +
      "op more() -> Bool cost calls exact 1; flow open() -> Unit { let mut go = true; while go { call more() as m; go = m; } } flow capped() -> Unit { let mut go = true; while go bound 4 { call more() as m; go = m; } } flow each(m: Map<String, Nat>) -> Unit bound m <= 4 { for i in m.size { call tick(); } } flow every(s: Set<Nat>) -> Unit bound s <= 3 { for i in s.size { call tick(); } }",
  );
  assert.equal(cost(loops, "open").classification, "unknown");
  assert.equal(cost(loops, "capped").maximum, "4");
  // A Map's size is bounded like a list's count.
  assert.equal(cost(loops, "each").maximum, "4");
  assert.equal(cost(loops, "every").maximum, "3");
  // A list a loop only joins onto keeps a size too: at most one element per
  // run here. One the loop replaces does not.
  const lists = check(
    work +
      "flow collect(xs: List<Nat>) -> Unit bound xs <= 3 { let mut out: List<Nat> = []; for x in xs { if x > 1 { out = out + [x]; } } for o in out { call tick(); } } flow reset(xs: List<Nat>) -> Unit bound xs <= 3 { let mut out: List<Nat> = []; for x in xs { out = [x]; } for o in out { call tick(); } }",
  );
  assert.deepEqual(
    lists.report.diagnostics.filter((d) => d.severity === "error"),
    [],
  );
  assert.equal(cost(lists, "collect").maximum, "3");
  assert.equal(cost(lists, "reset").classification, "unknown");
  assert.ok(
    codes(
      check("rule r(a: List<Nat>, b: List<String>) -> List<Nat> = a + b;"),
    ).includes("T002"),
  );
  assert.ok(
    codes(check("flow f() -> Nat { let n = 0; n = 1; return n; }")).includes(
      "N001",
    ),
  );
});
test("unknown costs and recursive costs never become zero", () => {
  const r = check(
    work +
      "op mystery() -> Unit; flow f() -> Unit { call mystery(); } flow recurse() -> Unit { call recurse(); }",
  );
  assert.equal(cost(r, "f").classification, "unknown");
  assert.equal(cost(r, "recurse").classification, "unknown");
  assert.equal(r.code, 2);
});
test("cost units and summaries reject negative/double-counting inputs", () => {
  assert.ok(
    codes(check("op bad() -> Unit cost calls exact -1;")).includes("T002"),
  );
  assert.ok(
    codes(
      check(work + "flow f() -> Unit cost calls exact 10 { call tick(); }"),
    ).includes("K001"),
  );
  assert.ok(
    codes(
      check(work + "flow f() -> Unit budget bytes <= 10 { call tick(); }"),
    ).includes("K004"),
  );
});
test("integer bounds are never rounded through Number", () => {
  const r = check(
    work +
      "flow f(N: Nat) -> Unit bound N <= 9007199254740993 { for i in N { call tick(); call tick(); call tick(); } }",
  );
  assert.equal(cost(r, "f").maximum, "27021597764222979");
});
test("alpha copies detected while different resolved rules and shared references stay distinct", () => {
  const r = check(
    "rule a(x: Int) -> Bool = x > 0; rule b(y: Int) -> Bool = y > 0; rule different(x: Int) -> Bool = x > 1; rule c(x: Int) -> Bool = a(x); rule d(x: Int) -> Bool = different(x); flow f() -> Unit { let a = a(1); let b = a(2); }",
  );
  const dup = r.report.diagnostics.filter((d) => d.code === "D001");
  assert.equal(dup.length, 1);
  assert.match(dup[0].message, /a, b/);
});
const resource =
  "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; Closed -> Closed; } ";
test("file success/error exits and cleanup correction", () => {
  const src =
    resource +
    "type Parse = Good | Bad; flow process(take f: File, p: Parse) -> Unit effects(state.File) { match p { Good => { transition f -> Closed; return unit; } Bad => { return unit; } } } on cancel { transition f -> Closed; }";
  const bad = check(src);
  assert.ok(codes(bad).includes("O004"));
  const fixed = check(
    src.replace(
      "Bad => { return unit;",
      "Bad => { transition f -> Closed; return unit;",
    ),
  );
  assert.equal(fixed.code, 0);
  assert.equal(
    fixed.report.results.find((r) => r.analysisKind === "ownership-lifecycle")
      .outcome,
    "established",
  );
  // `creates result` implies its resource's state effect; callers still declare it.
  const created = check(
    resource +
      "type E = Failed; op open() -> Result<File, E> creates result; flow use() -> Unit { call open() as r; match r { Ok(f) => { transition f -> Closed; } Failed => { } } }",
  );
  assert.deepEqual(
    created.report.diagnostics
      .filter((d) => d.code === "E002")
      .map((d) => d.path),
    [["use", "open"]],
  );
});
test("transfer is not cleanup; failing callee and use after move", () => {
  const src =
    resource +
    "type E = Failed; op receiver(take f: File) -> Result<Unit, E> effects(state.File) settles f on (Ok); flow sender(take f: File) -> Result<Unit, E> effects(state.File) { call receiver(take f) as r; propagate r; } on cancel { transition f -> Closed; }";
  const r = check(src);
  assert.equal(r.code, 2);
  assert.ok(codes(r).includes("O006"));
  assert.match(
    r.report.results
      .find((x) => x.propertyId.includes("#sender/ownership"))
      .outstandingObligations.join(),
    /transferred/,
  );
  const fixed = check(src.replace("on (Ok)", "on (Ok, Failed, Cancelled)"));
  assert.equal(fixed.code, 0);
  assert.ok(
    codes(
      check(
        src.replace("propagate r;", "transition f -> Closed; propagate r;"),
      ),
    ).includes("O003"),
  );
});
test("borrows cannot mutate, transfer or escape; own per iteration settles", () => {
  assert.ok(
    codes(
      check(
        resource +
          "flow bad(borrow f: File) -> Unit effects(state.File) { transition f -> Closed; }",
      ),
    ).includes("O005"),
  );
  const r = check(
    resource +
      "flow good() -> Unit effects(state.File) { for i in 3 { own f: File; transition f -> Closed; } } on cancel { transition f -> Closed; }",
  );
  assert.equal(r.code, 0);
  // borrow mut lends data mutation, never the lifecycle or a read borrow.
  const seek =
    resource + "op seek(borrow mut f: File) -> Unit effects(state.File); ";
  assert.equal(
    check(
      seek +
        "flow ok(take f: File) -> Unit effects(state.File) { call seek(borrow mut f); transition f -> Closed; } on cancel { transition f -> Closed; }",
    ).code,
    0,
  );
  assert.equal(
    check(
      seek +
        "op peek(borrow f: File) -> Unit; flow ok(take f: File) -> Unit effects(state.File) { parallel { call peek(borrow f); call peek(borrow f); } transition f -> Closed; } on cancel { transition f -> Closed; }",
    ).code,
    0,
  );
  for (const bad of [
    "flow bad(borrow f: File) -> Unit effects(state.File) { call seek(borrow mut f); }",
    "op touch(borrow f: File) -> Unit effects(state.File); flow bad(take f: File) -> Unit effects(state.File) { call touch(borrow f); transition f -> Closed; } on cancel { transition f -> Closed; }",
    // Parallel branches may share only read borrows.
    "flow bad(take f: File) -> Unit effects(state.File) { parallel { call seek(borrow mut f); call seek(borrow mut f); } transition f -> Closed; } on cancel { transition f -> Closed; }",
    "flow bad(take f: File) -> Unit effects(state.File) { parallel for i in 2 { call seek(borrow mut f); } transition f -> Closed; } on cancel { transition f -> Closed; }",
  ])
    assert.ok(codes(check(seek + bad)).includes("O005"), bad);
  // Outer resources in loops: settled on every exit is established; a
  // transfer repeated by a later iteration is a counterexample.
  const loop = (body) =>
    check(
      seek +
        "type E = Failed; op step(borrow mut f: File) -> Result<Unit, E> effects(state.File); op close(take f: File) -> Unit effects(state.File) settles f on (Unit, Cancelled); " +
        `flow f(take f: File, n: Nat) -> Unit effects(state.File) bound n <= 4 { ${body} } on cancel { transition f -> Closed; }`,
    );
  assert.equal(
    loop(
      "for i in n { call step(borrow mut f) as r; match r { Ok(u) => { } Failed => { transition f -> Closed; return unit; } } } transition f -> Closed; return unit;",
    ).code,
    0,
  );
  assert.ok(
    codes(loop("for i in 2 { call close(take f); } return unit;")).includes(
      "O003",
    ),
  );
  // A literal count of one runs the body exactly once.
  assert.equal(loop("for i in 1 { call close(take f); } return unit;").code, 0);
});
test("cancellation cleanup checked at intermediate resource states", () => {
  const r = check(
    resource +
      'flow f(take file: File) -> Unit effects(state.File) { transition file -> Closed; } on cancel { unknown "cleanup"; }',
  );
  assert.ok(codes(r).includes("O004"));
  assert.notEqual(r.code, 0);
});
test("early-return loop with only an upper cardinality bound can execute zero times", () => {
  const r = check(
    work +
      "flow f(N: Nat) -> Unit bound N <= 200 { for i in N { call tick(); return unit; } call tick(); call tick(); call tick(); }",
  );
  assert.equal(cost(r, "f").maximum, "3");
});
test("a bounded zero variable loop erases unknown work", () => {
  const r = check(
    work +
      "op unknownWork() -> Unit; flow f(N: Nat) -> Unit bound N <= 0 { for i in N { call unknownWork(); } }",
  );
  assert.equal(cost(r, "f").maximum, "0");
});
test("pure recursion explicitly rejected and literal false precondition is vacuous", () => {
  assert.ok(
    codes(check("rule cycle(x: Int) -> Int = cycle(x);")).includes("T007"),
  );
  const r = check("flow impossible() -> Unit requires false { return unit; }");
  assert.ok(codes(r).includes("V001"));
  assert.equal(r.code, 1);
  assert.equal(
    check(
      "flow unproved(x: Int) -> Unit requires x > 0 || x < -10 { return unit; }",
    ).code,
    2,
  );
});
test("conjunctive integer/Bool feasibility exposes contradiction and witnesses", () => {
  const bad = check(
    "flow f(x: Int) -> Unit requires x > 3 requires x <= 3 { return unit; } " +
      "flow negative(xs: Set<Nat>) -> Unit requires xs.size < 0 { } " +
      "flow finite(xs: Map<Bool, Nat>) -> Unit requires xs.size > 2 { } " +
      "type Batch = { items: List<Nat> }; flow tooMany(b: Batch) -> Unit bound b.items <= 2 requires b.items.count > 2 { }",
  );
  assert.equal(codes(bad).filter((code) => code === "V001").length, 3);
  assert.equal(
    bad.report.results.find((r) => r.propertyId.endsWith("#finite/feasibility"))
      .outcome,
    "inconclusive",
  );
  const good = check(
    "flow f(x: Int, b: Bool) -> Unit requires x > 3 requires b { return unit; }",
  );
  assert.equal(good.code, 0);
  assert.equal(
    good.report.results.find((r) => r.analysisKind === "feasibility")
      .witnessOrDerivation.entryWitness.x,
    "4",
  );
  // Fields of a record parameter are constrained the same way.
  assert.equal(
    check(
      "type C = { n: Nat, on: Bool }; flow g(c: C) -> Unit requires c.n > 3 requires c.on { return unit; }",
    ).code,
    0,
  );
  // A parameter compared with a field: feasible, a caller's rule
  // establishes the callee's, and a contradiction is a counterexample.
  const related = check(
    "type C = { max: Nat }; op cut(n: Nat, c: C) -> Nat requires n <= c.max bound result <= 5; flow f(n: Nat, c: C) -> Nat requires n <= c.max { call cut(n, c) as r; return r; }",
  );
  assert.deepEqual(
    [related.code, related.report.diagnostics.map((d) => d.code)],
    [0, []],
  );
  assert.equal(
    check(
      "type C = { max: Nat }; flow g(n: Nat, c: C) -> Nat requires n <= c.max requires c.max < n { return n; }",
    ).code,
    1,
  );
});
test("repeated work remains a candidate until a stability contract exists", () => {
  const src =
    "op read() -> Unit effects(remote.Store) cost calls exact 1 STABILITY; flow f(N: Nat) -> Unit effects(remote.Store) bound N <= 20 { for i in N { call read(); } }";
  for (const [stable, expected] of [
    ["", false],
    ["stable", true],
  ]) {
    const r = check(src.replace("STABILITY", stable));
    const candidate = r.report.results.find(
      (r) => r.analysisKind === "repeated-work",
    );
    assert.equal(
      candidate.witnessOrDerivation.safeToInvestigateHoist,
      expected,
    );
  }
});
test("empty collection has zero cost and foreach element retains declared type", () => {
  const r = check(
    work +
      'flow empty() -> Unit { for x in [] { unknown "never"; } } flow elements(xs: List<Int>) -> Unit bound xs <= 5 { for x in xs { let ok = isPositive(x); } } rule isPositive(x: Int) -> Bool = x > 0;',
  );
  assert.equal(cost(r, "empty").maximum, "0");
  assert.ok(!codes(r).includes("T002"));
});
test("short-circuit pure calls and retry return preserve work boundaries", () => {
  const r = check(
    "rule expensive() -> Bool overhead calls exact 2 = true; rule never() -> Bool = false && expensive(); rule maybe(b: Bool) -> Bool = b && expensive(); type E = Again; op retryable() -> Result<Unit, E> cost calls exact 1; flow stop() -> Unit { retry 3 on Again { let x = expensive(); return unit; } let x = expensive(); }",
  );
  assert.equal(cost(r, "never").maximum, "0");
  assert.equal(cost(r, "maybe").maximum, "2");
  assert.equal(cost(r, "stop").maximum, "2");
});
test("incompatible result propagation and invalid lifecycle transitions have real failures", () => {
  assert.ok(
    codes(
      check(
        "type E = Failed; op f() -> Result<Int, E>; flow g() -> Result<Unit, E> { call f() as r; propagate r; }",
      ),
    ).includes("T002"),
  );
  assert.ok(
    codes(
      check(
        resource +
          "flow f(take file: File) -> Unit effects(state.File) { transition file -> Closed; transition file -> Open; } on cancel { transition file -> Closed; }",
      ),
    ).includes("R002"),
  );
  const r = check(
    "type E = Failed; op f() -> Result<Unit, E>; flow g() -> Unit { call f() as r; match r { Wrong => { return unit; } } }",
  );
  assert.ok(r.report.diagnostics.find((d) => d.code === "T006").related.length);
});
test("a last wildcard arm handles every outcome no other arm names", () => {
  const src = (arms) =>
    `type E = A | B(Nat) | C; flow f(e: E) -> Nat { match e { ${arms} } }`;
  assert.deepEqual(
    codes(check(src("A => { return 1; } _ => { return 2; }"))),
    [],
  );
  assert.ok(
    codes(check(src("_ => { return 2; } A => { return 1; }"))).includes("C002"),
  );
  const discard = check(
    resource +
      "type E = A; op open() -> Result<File, E> effects(state.File) creates result; flow f() -> Unit effects(state.File) { call open() as r; match r { A => { return unit; } _ => { return unit; } } }",
  );
  assert.ok(codes(discard).includes("T006"));
});
test("if and match expressions choose a value and stay exhaustive", () => {
  const src =
    "type E = Missing | Locked | Broken(Nat); rule code(e: E, quiet: Bool) -> Nat ensures result <= 12 = match e { Missing => 10, Locked => if quiet { 0 } else { 11 }, _ => 12 };";
  const ok = check(src);
  assert.deepEqual(codes(ok), []);
  assert.equal(ok.code, 0);
  assert.ok(codes(check(src.replace(", _ => 12", ""))).includes("C002"));
  assert.ok(
    codes(
      check('rule r(b: Bool) -> Nat = if b { 1 } else { "two" };'),
    ).includes("T002"),
  );
});
test("? and propagate pass an error on into a wider error union", () => {
  const head =
    resource +
    "type Small = A | B(Nat); type Wide = A | B(Nat) | C; op get() -> Result<Nat, Small>; op open() -> Result<File, Wide> effects(state.File) creates result; ";
  const ok = check(
    head +
      "flow f() -> Result<Nat, Wide> { call get() as r; let v = r?; return Ok(v + 1); } flow g() -> Result<Unit, Wide> effects(state.File) { call open() as o; let file = o?; call get() as r; match r { Ok(n) => { transition file -> Closed; return Ok(unit); } _ => { transition file -> Closed; propagate r; } } } on cancel { transition file -> Closed; }",
  );
  assert.deepEqual(codes(ok), []);
  assert.ok(
    codes(
      check(
        head +
          "flow f() -> Result<Nat, Small> { call open() as o; let x = o?; return Ok(1); }",
      ),
    ).includes("T002"),
  );
  assert.ok(
    codes(
      check(
        head +
          "flow g() -> Result<Unit, Wide> effects(state.File) { call open() as o; let file = o?; call get() as r; let n = r?; transition file -> Closed; return Ok(unit); } on cancel { transition file -> Closed; }",
      ),
    ).includes("O004"),
  );
});
test("Result errors are closed unions and cannot override the success tag", () => {
  assert.ok(codes(check("op bad() -> Result<Int, Int>;")).includes("T001"));
  assert.ok(
    codes(check("type E = Ok | Failed; op bad() -> Result<Int, E>;")).includes(
      "T001",
    ),
  );
});
test("type aliases, generic types, tuples and string operations", () => {
  for (const [source, code, found] of [
    [
      'rule short(s: String) -> Bool = s.length <= 160; rule greet(n: String) -> String = "hi " + n; rule before(a: String, b: String) -> Bool = a < b;',
      0,
      [],
    ],
    ["rule mixed(s: String, n: Nat) -> Nat = s + n;", 1, ["T002", "T002"]],
    // Generic flows and rules: each call infers its type arguments; inside,
    // a type parameter's values have no arithmetic or order.
    [
      "flow keep<T>(x: T) -> T { return x; } rule same<T>(a: T, b: T) -> Bool = a == b; flow use(n: Nat) -> Bool { call keep(n) as k; return same(k, n); }",
      0,
      [],
    ],
    [
      "flow keep<T>(x: T) -> T { return x; } flow wrong(n: Nat) -> String { call keep(n) as k; return k; }",
      1,
      ["T002"],
    ],
    ["rule less<T>(a: T, b: T) -> Bool = a < b;", 1, ["T002", "T002"]],
    // Prefix, suffix and substring tests, and a code-point slice.
    [
      'type Path = String; rule under(p: Path, d: String) -> Bool = p.startsWith(d + "/") && !p.endsWith("~") && p.contains(d); rule rest(id: String, n: Nat) -> String requires n <= id.length = id.slice(n, id.length);',
      0,
      [],
    ],
    [
      "rule bad(s: String) -> Bool = s.startsWith(1) || s.trim();",
      1,
      ["T002", "T003"],
    ],
    // A method called on a call's result, and a field read from one.
    [
      'type P = { a: Nat }; rule mk(n: Nat) -> P = P { a: n }; rule head(id: String) -> Bool requires id.length >= 2 = id.slice(0, 2).contains("/") && id.slice(0, 2).length == 2 && mk(1).a == 1; rule kept(m: Map<String, Nat>, s: Set<Nat>, k: String) -> Bool = m.insert(k, 1).get(k) == Some(1) && m.remove(k).size <= m.size && s.insert(1).has(1);',
      0,
      [],
    ],
    // Rules that differ only in what a method is called on are not copies.
    [
      'rule h1(id: String) -> Bool requires id.length >= 2 = id.slice(0, 1).contains("/"); rule h2(id: String) -> Bool requires id.length >= 2 = id.slice(1, 2).contains("/"); rule k1(a: Set<Nat>, b: Set<Nat>) -> Bool = a.has(1); rule k2(a: Set<Nat>, b: Set<Nat>) -> Bool = b.has(1);',
      0,
      [],
    ],
    [
      "rule worse(s: String) -> Bool requires s.length >= 1 = s.slice(0, 1).trim();",
      1,
      ["T003"],
    ],
    // Option is built in; a file's own Option takes its place.
    [
      "flow first(o: Option<Nat>) -> Nat { match o { Some(n) => { return n; } None => { return 0; } } }",
      0,
      [],
    ],
    [
      "type Option<T> = Just(T) | Nothing; flow first(o: Option<Nat>) -> Nat { match o { Just(n) => { return n; } Nothing => { return 0; } } }",
      0,
      [],
    ],
    ["type Id = String; flow f(s: String) -> Id { return s; }", 0, []],
    [
      "type Bytes = List<Nat>; rule n(b: Bytes) -> Nat = b.count; flow f(b: List<Nat>) -> Nat { return n(b); }",
      0,
      [],
    ],
    [
      "type Loop = List<Loop>; flow f(x: Loop) -> Unit { return unit; }",
      1,
      ["T001"],
    ],
    ["type Choice = String | Int;", 1, ["P002"]],
    ["type Key = { id: Nat }; type K = Key;", 0, ["T001"]],
    [
      "type Page<T> = { items: List<T>, next: Nat }; type Maybe<T> = Some(T) | Nothing; flow f(p: Page<Nat>) -> Maybe<Nat> { for n in p.items { return Some(n); } return Nothing; } flow g(n: Nat) -> Nat { let p = Page { items: [n], next: 0 }; return p.next; }",
      0,
      [],
    ],
    [
      "type Page<T> = { items: List<T> }; flow f(p: Page<String>) -> List<Nat> { return p.items; }",
      1,
      ["T002"],
    ],
    [
      "type Page<T> = { items: List<T> }; flow f(p: Page) -> Unit { return unit; }",
      1,
      ["T001"],
    ],
    [
      "type Page<T> = { items: List<T> }; flow f() -> Unit { let p = Page { items: [] }; return unit; }",
      1,
      ["T001"],
    ],
    ["type Pair = (Nat, String);", 1, ["P002"]],
    // Deep type nesting is a located parse error, not a crashed worker.
    [`type Deep = ${"List<".repeat(2000)}Nat${">".repeat(2000)};`, 1, ["P002"]],
    [
      "type Maybe<T> = Some(T) | Nothing; op first<T>(xs: List<T>) -> Maybe<T>; flow f(ns: List<Nat>) -> Nat { call first(ns) as m; match m { Some(n) => { return n; } Nothing => { return 0; } } }",
      0,
      [],
    ],
    [
      "type Maybe<T> = Some(T) | Nothing; op first<T>(xs: List<T>) -> Maybe<T>; flow f(ns: List<Nat>) -> Bool { call first(ns) as m; match m { Some(n) => { return n; } Nothing => { return false; } } }",
      1,
      ["T002"],
    ],
    [
      "op make<T>() -> T; flow f() -> Unit { call make() as x; return unit; }",
      1,
      ["T001"],
    ],
    // List membership, and all/any over a list's elements.
    [
      "type Sink = { port: Nat }; rule known(p: Nat, ps: List<Nat>) -> Bool = p in ps; rule distinct(sinks: List<Sink>) -> Bool = all(a in sinks, !any(b in sinks, a != b && a.port == b.port));",
      0,
      [],
    ],
    ["rule bad(p: Nat, ps: List<String>) -> Bool = p in ps;", 1, ["T002"]],
    // A record update copies the fields it does not set, generic or not.
    [
      "type T = { a: Nat, b: Nat }; type Page<X> = { items: List<X>, next: Nat }; flow bump(t: T) -> T { return T { a: 1, ..t }; } flow turn(p: Page<String>) -> Page<String> { return Page { next: 1, ..p }; }",
      0,
      [],
    ],
    [
      "type T = { a: Nat, b: Nat }; type U = { a: Nat, b: Nat }; flow f(u: U) -> T { return T { a: 1, ..u }; }",
      1,
      ["T002"],
    ],
    [
      "type Phase = Idle | Held; type Slot = { phase: Phase, open: Bool }; machine M { state s: Slot = Slot { phase: Idle, open: true }; event go when s.phase == Idle { s = Slot { phase: Held, ..s }; } }",
      1,
      ["T005", "B001"],
    ],
    // Built-in Map: lookup gives the built-in Option, updates give new maps.
    [
      "flow f(m: Map<String, Nat>, k: String) -> Nat { match m.get(k) { Some(n) => { return n; } None => { let more = m.insert(k, 1); let less = more.remove(k); return less.size; } } }",
      0,
      [],
    ],
    [
      "type Key = { id: Nat }; flow f(m: Map<Key, Nat>) -> Unit { return unit; }",
      1,
      ["T001"],
    ],
    ["flow f() -> Unit { let m = Map(); return unit; }", 1, ["T001"]],
    [
      "flow f(m: Map<String, Nat>) -> Unit { let ks = m.keys(); return unit; }",
      1,
      ["T003"],
    ],
    // Type parameters inside a Map are inferred and substituted.
    [
      "op first<T>(m: Map<String, T>) -> T; op singleton<T>(value: T) -> Map<String, T>; flow f(m: Map<String, Nat>) -> Map<String, Nat> { call first(m) as n; call singleton(n) as one; return one; }",
      0,
      [],
    ],
    // Built-in Set: membership is a Bool, updates give new sets.
    [
      "flow f(s: Set<String>, k: String) -> Bool { let empty: Set<String> = Set(); let more = s.insert(k); return more.has(k) && more.remove(k).size <= more.size && empty.size == 0; }",
      0,
      [],
    ],
    ["flow f(s: Set<List<Nat>>) -> Unit { return unit; }", 1, ["T001"]],
    // A ranged Int or Nat alias: arithmetic keeps its range with the same
    // range or a literal, widens freely, and refuses other mixes.
    [
      "type U8 = Nat in 0..255; type U32 = Nat in 0..4294967295; type I8 = Int in -128..127; flow f(a: U32, b: U32, x: I8, n: U8) -> U32 { let y: I8 = x; let m: U32 = n; return a / 4 + b / 4 + m; } flow w(a: U32) -> Nat { return a; } flow u(a: U8) -> U32 { return a; } flow z() -> I8 { return -1; }",
      0,
      [],
    ],
    // A branch value joins to the widest range when every branch fits it;
    // container elements and Int ranges follow the same rule.
    [
      "type U8 = Nat in 0..255; type U32 = Nat in 0..4294967295; type Low = Int in 1..5; type Box = { items: List<U8> }; flow good(c: Bool, x: U8) -> U8 { return if c { x } else { 0 }; } flow wide(c: Bool, x: U8, y: U32) -> U32 { return if c { x } else { y }; } flow fine(xs: List<U8>) -> Box { return Box { items: xs }; } flow low(l: Low) -> U8 { return l; }",
      0,
      [],
    ],
    [
      "type U8 = Nat in 0..255; type U32 = Nat in 0..4294967295; type Box = { items: List<U8> }; flow bad(c: Bool, n: Nat, x: U8) -> U8 { return if c { n } else { x }; } flow narrowIf(c: Bool, x: U8, y: U32) -> U8 { return if c { x } else { y }; } flow lists(xs: List<Nat>) -> List<U8> { return xs; } flow boxed(xs: List<Nat>) -> Box { return Box { items: xs }; }",
      1,
      ["T002", "T002", "T002", "T002"],
    ],
    // Narrowing is explicit: a typed let, or a literal the range holds.
    [
      "type U32 = Nat in 0..4294967295; flow f(n: Nat) -> U32 { return n; } flow g() -> U32 { return 5000000000; }",
      1,
      ["T002", "T002"],
    ],
    [
      "type U32 = Nat in 0..4294967295; type S = String in 0..3; flow f(a: U32, n: Nat) -> U32 { return a + n; }",
      1,
      ["T001", "T002"],
    ],
  ]) {
    const r = check(source);
    assert.equal(r.code, code, source);
    assert.deepEqual(codes(r), found, source);
  }
  // A value is within its type, whichever way it comes there: what two give is
  // of a type that holds both, and what is asked is what somebody has written.
  // By design: refused, broken, not settled, or established where all it needs
  // is shown. A run with 9 would break `small` wherever that is not refused.
  const types = `type Small = Nat in 3..7; type Big = Nat in 5..9; type Low = Nat in 1..4; type High = Nat in 5..8; type All = Nat in 1..8; type Whole = Int in 1..8; type Box<T> = { n: T }; type Pair<A, B> = { n: A, m: B }; type E = Bad; type Wide = No(Nat); type Narrow = No(Small); type Of = A | B;
op atMost(a: Nat, b: Nat) -> Unit requires a <= b; op next<T>(x: T) -> T; op both<T>(x: T, y: T) -> T;
flow small(n: Small) -> Unit { call atMost(n, 7); } flow box(b: Box<Small>) -> Unit { return unit; } flow list(xs: List<Small>) -> Unit { return unit; } flow boxes(xs: List<Box<Small>>) -> Unit { return unit; } flow any(xs: List<Nat>) -> Unit { return unit; }
`;
  // Two of a type with a wide and a narrow part, each way round.
  const eitherWay = (name, says, a, b, body) =>
    [
      ["a", "b"],
      ["b", "a"],
    ].map(([one, other], i) => [
      `${name}, ${i ? "the other way round" : "one way"}`,
      says,
      `flow main(a: ${a}, b: ${b}, c: Bool, o: Of) -> Unit { ${body.replaceAll("ONE", one).replaceAll("OTHER", other)} }`,
    ]);
  const held = [
    // A T of the caller is a type like any other.
    [
      "a T given back as what it need not be",
      "refused",
      "flow wrap<U>(u: U) -> Small { call next(u) as n; return n; }",
    ],
    [
      "another of its T",
      "refused",
      "flow wrap<U>(x: U, b: Big) -> U { call both(x, b) as n; return n; }",
    ],
    [
      "a wide part beside a T",
      "refused",
      "flow take<T>(p: Pair<T, Small>) -> Unit { call small(p.m); } flow wrap<U>(p: Pair<U, Nat>) -> Unit { call take(p); }",
    ],
    [
      "a record of a T and a wide part",
      "refused",
      "flow take<T>(p: Pair<T, Small>) -> Unit { call small(p.m); } flow wrap<U>(u: U, n: Nat) -> Unit { call take(Pair { n: u, m: n }); }",
    ],
    [
      "a T in a flow that calls itself with another",
      "refused",
      "flow again<T>(x: T, y: T, n: Nat, c: Bool) -> T { if c { call again(x, n, n, false) as z; return z; } return y; }",
    ],
    // What was not asked in its turn, as its T was not known, is asked later.
    [
      "another record before the one that says what T is",
      "refused",
      "type Other = { n: Nat }; flow read<T>(b: Box<T>, rest: T) -> T { return b.n; } flow main(x: Other, y: Small) -> Small { call read(x, y) as n; return n; }",
    ],
    [
      "a number before the one that says what T is",
      "refused",
      "flow first<T>(xs: List<T>, rest: T) -> T { return xs[0]; } flow main(x: Nat, y: Small) -> Small { call first(x, y) as n; return n; }",
    ],
    [
      "a field before the one that says what T is",
      "refused",
      "type Other = { n: Nat }; type Two<T> = { b: Box<T>, rest: T }; flow main(x: Other, y: Small) -> Small { let two = Two { b: x, rest: y }; return two.b.n; }",
    ],
    [
      "a wide part before the one that says what T is",
      "refused",
      "flow read<T>(p: Pair<Small, T>, rest: T) -> Small { return p.n; } flow main(x: Pair<Nat, Small>, y: Small) -> Small { call read(x, y) as n; return n; }",
    ],
    [
      "one that fits, before the one that says what T is",
      "established",
      "flow read<T>(b: Box<T>, rest: T) -> T { return b.n; } flow main(x: Box<Small>, y: Small) -> Small { call read(x, y) as n; return n; }",
    ],
    // A list of nothing is one of anything, before and after what says of what.
    [
      "a list of nothing before the one that says what T is",
      "established",
      "flow append<T>(xs: List<T>, v: T) -> List<T> { return xs + [v]; } type Two<T> = { xs: List<List<T>>, v: T }; flow main(y: Small, c: Bool, ys: List<Small>) -> List<Small> { call append([], y) as xs; call append(if c { [] } else { [] }, y) as zs; call both([], ys) as us; call both(ys, []) as vs; let two = Two { xs: [[]], v: y }; let all = [] + xs + zs + us + vs + two.xs[0]; return all; }",
    ],
    [
      "a list of nothing, then one of anything",
      "refused",
      "flow main(ys: List<Nat>) -> List<Small> { call both([], ys) as xs; return xs; }",
    ],
    [
      "a list of nothing given something later",
      "refused",
      "flow main() -> List<Small> { let mut xs = []; xs = [9]; return xs; }",
    ],
    [
      "an error that carries what has to be made an interface",
      "refused",
      "interface Store { op load() -> Nat; } type Disk = { id: Nat }; impl Store for Disk { op load() -> Nat; } type X = No(Disk); type Y = No(Store) | Lost; flow main(r: Result<Nat, X>) -> Result<Nat, Y> { propagate r; }",
    ],
    // That only an error is left ends where the name is given another value.
    ...[
      ["in one branch", "if c { r = Ok(9); } propagate r;"],
      ["in a branch of a branch", "if c { if d { r = Ok(9); } } propagate r;"],
      ["in a loop", "for i in 2 { r = Ok(9); } propagate r;"],
      [
        "in the round before",
        "for i in 2 { if c { propagate r; } r = Ok(9); } return Ok(3);",
      ],
      [
        "in an arm",
        "match o { Some(v) => { r = Ok(v); } None => { } } propagate r;",
      ],
    ].map(([name, body]) => [
      `an error no more, ${name}`,
      "refused",
      `flow main(r0: Result<Nat, E>, o: Option<Nat>, c: Bool, d: Bool) -> Result<Small, E> { let mut r = r0; match r { Ok(n) => { return Ok(3); } Bad => { ${body} } } }`,
    ]),
    [
      "an error still",
      "established",
      "flow main(r0: Result<Nat, E>, c: Bool, d: Bool) -> Result<Small, E> { let mut r = r0; let mut other = 0; match r { Ok(n) => { return Ok(3); } Bad => { if c { other = 1; if d { propagate r; } } for i in 2 { other = other + 1; if d { propagate r; } } propagate r; } } }",
    ],
    ...[
      ["as it was", "propagate r;"],
      ["after another value", "r = rest; propagate r;"],
      ["as an error it carries", "propagate other;"],
    ].map(([name, body]) => [
      `an Int in the range of a Nat, ${name}`,
      "established",
      `type Signed = Int in 3..7; type Asked = No(Signed); type Told = No(All) | Bad; flow main(r0: Result<Signed, E>, rest: Result<Signed, E>, other: Result<Signed, Asked>) -> Result<All, Told> { let mut r = r0; match r { Ok(n) => { return Ok(n); } Bad => { ${body} } } }`,
    ]),
    [
      "a T handed on",
      "established",
      "flow wrap<U>(x: U, xs: List<U>, b: Small) -> Box<U> { call next(x) as y; call both(x, y) as z; call next([z] + xs) as zs; call next(b) as c; call small(c); let p = Pair { n: z, m: c }; call next(p) as q; call small(q.m); return Box { n: q.n }; }",
    ],
    [
      "a T in a flow that calls itself",
      "established",
      "flow again<T>(x: T, xs: List<T>, c: Bool) -> T { if c { call again(x, xs + [x], false) as z; return z; } return x; }",
    ],
    [
      "two joined, beside a T",
      "refused",
      "flow wrap<U>(x: U, a: Small, b: High, c: Bool) -> U { call both(x, if c { a } else { b }) as n; return n; }",
    ],
    // What an if, a match or a list gives of a wide and a narrow one.
    ...eitherWay(
      "a field of an if",
      "refused",
      "Box<Nat>",
      "Box<Small>",
      "let x = if c { ONE } else { OTHER }; call small(x.n);",
    ),
    ...eitherWay(
      "an if handed over",
      "refused",
      "Box<Nat>",
      "Box<Small>",
      "call box(if c { ONE } else { OTHER });",
    ),
    ...eitherWay(
      "an if of lists",
      "refused",
      "List<Nat>",
      "List<Small>",
      "call list(if c { ONE } else { OTHER });",
    ),
    ...eitherWay(
      "a match",
      "refused",
      "Box<Nat>",
      "Box<Small>",
      "let x = match o { A => ONE, B => OTHER }; call small(x.n);",
    ),
    ...eitherWay(
      "an if of options",
      "refused",
      "Option<Nat>",
      "Option<Small>",
      "let x = if c { ONE } else { OTHER }; match x { Some(v) => { call small(v); } None => { } }",
    ),
    ...eitherWay(
      "an if of results",
      "refused",
      "Result<Nat, E>",
      "Result<Small, E>",
      "let x = if c { ONE } else { OTHER }; match x { Ok(v) => { call small(v); } Bad => { } }",
    ),
    ...eitherWay(
      "an if of maps",
      "refused",
      "Map<Nat, Nat>",
      "Map<Nat, Small>",
      "let x = if c { ONE } else { OTHER }; match x.get(1) { Some(v) => { call small(v); } None => { } }",
    ),
    ...eitherWay(
      "ranges side by side",
      "refused",
      "Box<Big>",
      "Box<Small>",
      "let x = if c { ONE } else { OTHER }; call small(x.n);",
    ),
    ...eitherWay(
      "too low",
      "refused",
      "Box<Low>",
      "Box<Small>",
      "call box(if c { ONE } else { OTHER });",
    ),
    ...eitherWay(
      "each of a list",
      "refused",
      "Box<Nat>",
      "Box<Small>",
      "let xs = [ONE, OTHER]; for x in xs { call small(x.n); }",
    ),
    ...eitherWay(
      "a list handed over",
      "refused",
      "Box<Nat>",
      "Box<Small>",
      "call boxes([ONE, OTHER]);",
    ),
    ...eitherWay(
      "a number",
      "refused",
      "Nat",
      "Small",
      "call small(if c { ONE } else { OTHER });",
    ),
    ...eitherWay(
      "two lists put together",
      "refused",
      "List<Nat>",
      "List<Small>",
      "let xs = ONE + OTHER; call list(xs);",
    ),
    ...eitherWay(
      "two of one T",
      "refused",
      "Box<Nat>",
      "Box<Small>",
      "call both(ONE, OTHER) as x; call small(x.n);",
    ),
    ...eitherWay(
      "two numbers of one T",
      "refused",
      "Nat",
      "Small",
      "call both(ONE, OTHER) as x; call small(x);",
    ),
    // What is written with a type, or handed over as it is.
    [
      "a wide argument",
      "refused",
      "flow main(a: Box<Nat>) -> Unit { call box(a); }",
    ],
    [
      "a wide list as an argument",
      "refused",
      "flow main(a: List<Nat>) -> Unit { call list(a); }",
    ],
    [
      "a wide one assigned",
      "refused",
      "flow main(a: Box<Nat>, b: Box<Small>, c: Bool) -> Unit { let mut x = b; if c { x = a; } call small(x.n); }",
    ],
    [
      "a wide one given back",
      "refused",
      "flow main(a: Box<Nat>) -> Box<Small> { return a; }",
    ],
    [
      "a record with ..",
      "refused",
      "flow main(b: Box<Small>, a: Nat) -> Unit { let x = Box { n: a, ..b }; call small(x.n); }",
    ],
    [
      "a channel",
      "refused",
      "flow main(a: Nat) -> Unit { let ch: Channel<Small> = channel(1); parallel { branch { send ch(a); close ch; } branch { for v in ch { call small(v); } } } }",
    ],
    [
      "a channel that another flow fills",
      "refused",
      "flow put(ch: Channel<Nat>, a: Nat) -> Unit { send ch(a); } flow main(a: Nat) -> Unit { let ch: Channel<Small> = channel(1); parallel { branch { call put(ch, a); close ch; } branch { for v in ch { call small(v); } } } }",
    ],
    [
      "an implementation that takes less",
      "refused",
      "interface Store { op load(n: Nat) -> Unit; } type Disk = { id: Nat }; impl Store for Disk { op load(x: Small) -> Unit; } flow main(s: Store) -> Unit { call s.load(9); }",
    ],
    [
      "an implementation that gives more",
      "refused",
      "interface Store { op load() -> Small; } type Disk = { id: Nat }; impl Store for Disk { op load() -> Nat; } flow main(s: Store) -> Unit { call s.load() as n; call small(n); }",
    ],
    [
      "an implementation that takes more and gives less",
      "established",
      "interface Store { op load(n: Small) -> Nat; } type Disk = { id: Nat }; impl Store for Disk { op load(x: Nat) -> Small; }",
    ],
    [
      "a wide error, by ?",
      "refused",
      "flow main(r: Result<Nat, Wide>) -> Result<Nat, Narrow> { let n = r?; return Ok(n); }",
    ],
    [
      "a wide error, passed on",
      "refused",
      "flow main(r: Result<Nat, Wide>) -> Result<Nat, Narrow> { propagate r; }",
    ],
    [
      "a narrow error, passed on",
      "established",
      "flow main(r: Result<Nat, Narrow>) -> Result<Nat, Wide> { propagate r; }",
    ],
    // What both hold is known, from the lowest to the highest, part by part.
    ...eitherWay(
      "lists within what holds both",
      "established",
      "List<Low>",
      "List<High>",
      "let xs: List<All> = if c { ONE } else { OTHER }; let ys: List<All> = ONE + OTHER;",
    ),
    ...eitherWay(
      "a part that is the same in both",
      "established",
      "Pair<Small, Low>",
      "Pair<Small, High>",
      "let x = if c { ONE } else { OTHER }; call small(x.n);",
    ),
    ...["if c { a } else { b }", "if c { b } else { a }"].map((x, i) => [
      `an Int and a Nat of one range, ${i}`,
      "established",
      `flow main(a: Whole, b: All, c: Bool) -> All { return ${x}; }`,
    ]),
    ...["if c { a } else { b }", "if c { b } else { a }"].map((x, i) => [
      `numbers within what holds both, ${i}`,
      "established",
      `flow main(a: Low, b: High, c: Bool) -> All { return ${x}; }`,
    ]),
    // A number that is written is the range from itself to itself.
    [
      "a literal inside, put before",
      "established",
      "flow main(xs: List<Small>) -> Unit { call list([4] + xs); }",
    ],
    [
      "a literal outside, put before",
      "refused",
      "flow main(xs: List<Small>) -> Unit { call list([0] + xs); }",
    ],
    [
      "a literal outside, put before for any",
      "established",
      "flow main(xs: List<Small>) -> Unit { call any([0] + xs); let ys = [0] + xs; call any(ys); }",
    ],
    [
      "a literal inside, two lists deep",
      "established",
      "flow main(bs: List<List<Small>>) -> List<List<Small>> { return [[3]] + bs; }",
    ],
    [
      "a literal outside, two lists deep",
      "refused",
      "flow main(bs: List<List<Small>>) -> List<List<Small>> { return [[9]] + bs; }",
    ],
    [
      "literals inside, by an if",
      "established",
      "flow main(b: Small, c: Bool) -> Unit { call small(if c { b } else { 3 }); call small(if c { 7 } else { 3 }); }",
    ],
    [
      "a literal outside, by an if",
      "refused",
      "flow main(b: Small, c: Bool) -> Unit { call small(if c { b } else { 9 }); }",
    ],
    [
      "a record of a literal, put before",
      "refused",
      "flow main(bs: List<Box<Small>>) -> Unit { call boxes([Box { n: 3 }] + bs); }",
    ],
    // Nobody has asked that anything stays in what two gave: once it has a
    // name, is a T or is reckoned with, it is a plain number.
    ...eitherWay(
      "a T, named before",
      "not settled",
      "Low",
      "High",
      "let x = if c { ONE } else { OTHER }; call next(x) as y; call atMost(y, 8);",
    ),
    ...eitherWay(
      "a T, handed over at once",
      "not settled",
      "Low",
      "High",
      "call next(if c { ONE } else { OTHER }) as y; call atMost(y, 8);",
    ),
    ...eitherWay(
      "a T, in a record",
      "not settled",
      "Box<Low>",
      "Box<High>",
      "call next(if c { ONE } else { OTHER }) as y; call atMost(y.n, 8);",
    ),
    ...eitherWay(
      "one more",
      "established",
      "Low",
      "High",
      "let mut x = if c { ONE } else { OTHER }; x = x + 1; x = 9; let y = (if c { ONE } else { OTHER }) + 1; let z = x << 1;",
    ),
    ...eitherWay(
      "one more than it may be",
      "broken",
      "Low",
      "High",
      "let x = (if c { ONE } else { OTHER }) + 1; call atMost(x, 8);",
    ),
    ...eitherWay(
      "asked whether it is there",
      "established",
      "List<Low>",
      "List<High>",
      "let is = 9 in (if c { ONE } else { OTHER }); let same = (if c { ONE } else { OTHER }) == [9];",
    ),
    ...eitherWay(
      "a record with .. of an if",
      "refused",
      "Box<Low>",
      "Box<High>",
      "let x: Box<All> = Box { n: 9, ..if c { ONE } else { OTHER } };",
    ),
    ...eitherWay(
      "named, then within what holds both",
      "refused",
      "Box<Low>",
      "Box<High>",
      "let x = if c { ONE } else { OTHER }; let y: Box<All> = x;",
    ),
  ];
  // Each is said once, and a T that stays unknown alone.
  const once = (args) =>
    check(
      `${types}type Other = { n: Nat }; flow read<T>(b: Box<T>, c: Box<T>) -> Unit { return unit; } flow main(x: Other, y: Box<Small>) -> Unit { call read(${args}); }`,
    ).report.diagnostics.map(({ code }) => code);
  assert.deepEqual(
    [once("x, y"), once("y, x"), once("x, x")],
    [["T002"], ["T002"], ["T001"]],
  );
  // What is said to do about it is what helps.
  for (const change of ["if c { r = Bad; }", "r = Bad;"])
    assert.match(
      check(
        `${types}flow main(r0: Result<Nat, E>, c: Bool) -> Result<Small, E> { let mut r = r0; match r { Ok(n) => { return Ok(3); } Bad => { ${change} propagate r; } } }`,
      )
        .report.diagnostics.map(({ code, message }) => `${code} ${message}`)
        .join(),
      /^T002 Expected Small, got Nat\. .*if that value is always an error, return it where it is made$/,
    );
  const advice = (body) =>
    check(
      `${types}flow main(a: Box<Low>, b: Box<High>, w: Box<Nat>, c: Bool) -> Unit { ${body} }`,
    ).report.diagnostics.map(({ message }) => message.split("; ")[1]);
  assert.deepEqual(
    [
      advice("let x = if c { a } else { b }; let y: Box<All> = x;"),
      advice("let x: Box<All> = if c { a } else { b }; let y: Box<All> = x;"),
      advice("let x = if c { a } else { w }; let y: Box<All> = x;"),
      advice("let mut x = if c { a } else { b }; x = w; let y: Box<All> = x;"),
    ],
    [
      ["give x its type where it gets its name: let x: Box<All> = ...;"],
      [],
      ["convert what it holds with a typed let and build it anew"],
      ["convert what it holds with a typed let and build it anew"],
    ],
  );
  const says = (source) => {
    const { diagnostics, results } = check(types + source).report,
      errors = diagnostics.filter(({ code }) => /^[TNPOE]/.test(code)),
      outcomes = results
        .filter(({ analysisKind }) => analysisKind === "call-contract")
        .map(({ outcome }) => outcome);
    if (errors.length)
      return errors.every(({ code }) => /^T00[129]$/.test(code))
        ? "refused"
        : errors.map(({ code, message }) => `${code} ${message}`).join();
    if (outcomes.includes("counterexample")) return "broken";
    return outcomes.every((one) => one === "established")
      ? "established"
      : "not settled";
  };
  assert.deepEqual(
    held.flatMap(([name, wanted, source]) => {
      const said = says(source);
      return said === wanted ? [] : [`${name}: ${said}, not ${wanted}`];
    }),
    [],
  );
  // What it is of is said where a list that changes begins, not at the first
  // value it gets; in what is looked through, the item may say it.
  assert.deepEqual(
    [
      "for x in xs { out = out + [x]; } for x in xs { out = [x]; }",
      "out = [s]; return [];",
      "if xs.count > 0 { out = [1]; } else { out = [-1]; }",
      "for x in out { return []; }",
    ].map((steps) =>
      check(
        `type Small = Nat in 0..9; flow over(xs: List<Nat>, s: Small) -> List<Nat> { let mut out=[]; ${steps} return out; } rule any(xs: List<Nat>) -> Bool = xs in [[], []];`.replace(
          "return []; return out;",
          "return [];",
        ),
      ).report.diagnostics.map(
        ({ code, message }) => `${code} ${message.split("list of").at(-1)}`,
      ),
    ),
    [
      ["T001 : let mut out: List<…> = [];"],
      ["T001 : let mut out: List<…> = [];"],
      ["T001 : let mut out: List<…> = [];"],
      [],
    ],
  );
});
test("nested resource containers cannot silently lose ownership obligations", () => {
  assert.ok(
    codes(
      check(
        resource +
          "type Box = { file: File }; flow bad(box: Box) -> Unit { return unit; }",
      ),
    ).includes("O007"),
  );
  // An owned List<File> is settled element by element in a for loop over it;
  // copying it, returning before the loop or skipping an element is not.
  const r = check(
    resource +
      "flow copied(files: List<File>) -> Unit { return unit; } " +
      "flow closeAll(take files: List<File>) -> Unit effects(state.File) bound files <= 3 { for f in files { transition f -> Closed; } return unit; } on cancel { for f in files { transition f -> Closed; } } " +
      "flow leak(take files: List<File>) -> Unit effects(state.File) bound files <= 3 { return unit; } on cancel { for f in files { transition f -> Closed; } }",
  );
  const ownership = (name) =>
    r.report.results.find(
      (x) =>
        x.analysisKind === "ownership-lifecycle" &&
        x.propertyId.includes("#" + name + "/"),
    );
  assert.ok(codes(r).includes("O001"));
  assert.equal(ownership("closeAll").outcome, "established");
  assert.equal(ownership("leak").outcome, "counterexample");
  // A List<File> an operation creates is owned the same way, element by
  // element, also inside a Result.
  const created = check(
    resource +
      "type E = Failed; op openAll(n: Nat) -> Result<List<File>, E> effects(state.File) creates result bound result <= 3; " +
      "flow closeEach(n: Nat) -> Unit effects(state.File) { call openAll(n) as r; match r { Ok(files) => { for f in files { transition f -> Closed; } } Failed => { } } return unit; } on cancel { for f in files { transition f -> Closed; } } " +
      "flow dropEach(n: Nat) -> Unit effects(state.File) { call openAll(n) as r; match r { Ok(files) => { } Failed => { } } return unit; } on cancel { for f in files { transition f -> Closed; } }",
  );
  const owned = (name) =>
    created.report.results.find(
      (x) =>
        x.analysisKind === "ownership-lifecycle" &&
        x.propertyId.includes("#" + name + "/"),
    ).outcome;
  assert.deepEqual(
    [owned("closeEach"), owned("dropEach"), codes(created).includes("O007")],
    ["established", "counterexample", false],
  );
});
test("identifier spelling cannot access object prototypes in symbolic bounds", () => {
  const r = check(
    work +
      "flow f(constructor: Nat, __proto__: Nat) -> Unit bound constructor <= 3 bound __proto__ <= 2 { for i in constructor { for j in __proto__ { call tick(); } } }",
  );
  assert.equal(r.code, 0);
  assert.equal(cost(r, "f").maximum, "6");
});
test("interface calls use the interface contract for every implementation", () => {
  const r = check(
    "type E = Failed; interface Sink { op build(n: Nat) -> Result<Nat, E> effects(io.A, io.B) cost calls upper 2; } " +
      "type Http = { url: String }; impl Sink for Http { op build(n: Nat) -> Result<Nat, E> effects(io.A) cost calls exact 1; } " +
      "type Bad = { x: Nat }; impl Sink for Bad { op build(n: Int) -> Result<Nat, E> effects(io.C) cost calls exact 3; } " +
      "type Partial = { y: Nat }; impl Sink for Partial { } " +
      // Generic members conform with their own type parameter names.
      "interface Id { op apply<T>(v: T) -> T; } impl Id for Http { op apply<U>(v: U) -> U; } " +
      // Interface values have no shared equality.
      "rule same(a: Sink, b: Sink) -> Bool = a == b; " +
      "flow run(sink: Sink) -> Result<Nat, E> effects(io.A, io.B) budget calls <= 2 { call sink.build(1) as r; propagate r; } " +
      'flow concrete() -> Result<Nat, E> effects(io.A, io.B) { call run(Http { url: "u" }) as r; propagate r; } ' +
      // A shared default calls through self; with no stated cost a call costs
      // the costliest implementation, and unknown when one states none.
      "interface Src { op read() -> Nat; flow twice() -> Nat { call self.read() as a; call self.read() as b; return b; } } " +
      "impl Src for Http { op read() -> Nat cost calls exact 1; } impl Src for Bad { op read() -> Nat cost calls exact 2; } " +
      "flow pull(s: Src) -> Nat budget calls <= 4 { call s.twice() as n; return n; } " +
      "interface Vague { op fetch() -> Nat; } impl Vague for Http { op fetch() -> Nat cost calls exact 1; } impl Vague for Partial { op fetch() -> Nat; } " +
      "flow vague(v: Vague) -> Nat budget calls <= 9 { call v.fetch() as n; return n; }",
  );
  assert.deepEqual(
    codes(r)
      .filter((c) => c === "T008" || c === "T009")
      .sort(),
    ["T008", "T009"],
  );
  const result = (name, kind) =>
    r.report.results.find(
      (x) => x.analysisKind === kind && x.propertyId.includes("#" + name + "/"),
    );
  assert.equal(result("run", "types-effects-outcomes").outcome, "established");
  assert.ok(
    r.report.diagnostics.some(
      (d) =>
        d.code === "T002" && /interface cannot be compared/.test(d.message),
    ),
  );
  assert.equal(
    result("concrete", "types-effects-outcomes").outcome,
    "established",
  );
  assert.equal(result("pull", "cost").outcome, "established");
  assert.equal(result("vague", "cost").outcome, "inconclusive");
});
test("call contracts distinguish literal violation, discharge, and pending proof", () => {
  const src =
    "op positive(x: Int) -> Unit requires x > 0 ensures true; flow f() -> Unit { call positive(ARG); }";
  assert.ok(codes(check(src.replace("ARG", "0"))).includes("C004"));
  assert.equal(check(src.replace("ARG", "1")).code, 0);
  const r = check(
    "op positive(x: Int) -> Unit requires x > 0; flow f(x: Int) -> Unit { call positive(x); }",
  );
  assert.equal(r.code, 1);
  const replay = r.report.results.find(
    (x) => x.analysisKind === "call-contract",
  );
  assert.equal(replay.completion, "complete");
  assert.equal(replay.witnessValidation, "source_replayed");
  assert.deepEqual(replay.witnessOrDerivation.examples[0].inputs, { x: "0" });
});
test("an inferred local collection cannot hide an owned resource alias", () => {
  assert.ok(
    codes(
      check(
        resource +
          "flow f(take file: File) -> Unit effects(state.File) { let aliases = [file]; transition file -> Closed; } on cancel { transition file -> Closed; }",
      ),
    ).includes("O007"),
  );
});
