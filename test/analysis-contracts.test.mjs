// SPDX-License-Identifier: MIT
// What `check` reports for call contracts, assumed results, contradictory
// guarantees, ownership and costs on small designs.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { analyseFile } from "../dist/analysis/index.js";
import { tryFlow } from "../dist/behaviour/trial.js";
import { compileFlow, flowGraph } from "../dist/behaviour/flow.js";
import { exitStatus } from "../dist/reporting/report.js";

const file = "/tmp/pym-analysis-contracts.pym";
const check = (source) =>
  analyseFile(file, () => {}, { buffers: { [file]: source } });
const lastCall = (run, flow = "f") =>
  run.report.results
    .filter(
      (r) =>
        r.analysisKind === "call-contract" &&
        r.propertyId.includes(`#${flow}/`),
    )
    .at(-1);
const codes = (run) => run.report.diagnostics.map((d) => d.code);

const req = (cond, type = "Int") =>
  `op r(q: ${type}) -> Unit requires ${cond};`;
const mk =
  "op mk() -> Int ensures result > 5; op need(v: Int) -> Unit requires v > 0;";

// [name, source, outcome of the last call in f, diagnostic code expected]
const callCases = [
  [
    "signed list elements are not nonnegative",
    `${req("q >= 0")} flow f(xs: List<Int>) -> Unit bound xs <= 3 { for x in xs { call r(x); } return unit; }`,
    "counterexample",
    "C004",
  ],
  [
    "unsigned list elements are nonnegative",
    `${req("q >= 0", "Nat")} flow f(xs: List<Nat>) -> Unit bound xs <= 3 { for x in xs { call r(x); } return unit; }`,
    "established",
  ],
  [
    "a list bound limits length, not element values",
    `${req("q <= 3", "Nat")} flow f(xs: List<Nat>) -> Unit bound xs <= 3 { for x in xs { call r(x); } return unit; }`,
    "inconclusive",
  ],
  [
    "an assertion narrows the continuing path",
    `${req("q > 0 requires q <= 50", "Nat")} flow f(n: Nat) -> Unit { assert n > 0 && n <= 50; call r(n); return unit; }`,
    "established",
  ],
  [
    "a guard excludes a scalar value",
    `${req("q != 51", "Nat")} flow f(n: Nat) -> Unit { if n == 51 { return unit; } call r(n); return unit; }`,
    "established",
  ],
  [
    "a signed guard in either orientation",
    `${req("q >= -500")} flow f(d: Int) -> Unit { if -500 > d { return unit; } call r(d); return unit; }`,
    "established",
  ],
  [
    "a Boolean alias refines its binding",
    `${req("q > 0 requires q <= 50", "Nat")} flow f(n: Nat) -> Unit { let ok = n > 0 && n <= 50; if !ok { return unit; } call r(n); return unit; }`,
    "established",
  ],
  [
    "a shadowing loop variable is not refined by an alias",
    `${req("q > 0", "Nat")} flow f(n: Nat, count: Nat) -> Unit bound count <= 2 { let ok = n > 0; for n in count { if ok { call r(n); } } return unit; }`,
    "inconclusive",
    "N001",
  ],
  [
    "a disjunction with a bypass does not establish",
    `${req("q != 0")} flow f(d: Int, bypass: Bool) -> Unit { assert d != 0 || bypass; call r(d); return unit; }`,
    "counterexample",
  ],
  [
    "an assumed return bound discharges a consumer through arithmetic",
    `${mk} flow f() -> Unit { call mk() as c; let k = c - 5; call need(k); }`,
    "established",
  ],
  [
    "subtracting past the assumed bound stays unresolved",
    `${mk} flow f() -> Unit { call mk() as c; let k = c - 10; call need(k); }`,
    "inconclusive",
  ],
  [
    "a pending producer guarantee never justifies a consumer",
    "op mk(n: Int) -> Int requires n > 0 ensures result > 5; op need(v: Int) -> Unit requires v > 0; flow f(n: Int) -> Unit { call mk(n) as c; call need(c); }",
    "inconclusive",
  ],
  [
    "a typed result refined by a guard",
    "op mk() -> Int; op need(v: Int) -> Unit requires v > 0; flow f() -> Unit { call mk() as c; if c > 0 { call need(c); } }",
    "established",
  ],
  [
    "a contradictory producer guarantee",
    "op coin() -> Bool ensures result == true && result == false; op accept(v: Bool) -> Unit requires !v; flow f() -> Unit { call coin() as b; call accept(b); }",
    "inconclusive",
    "V002",
  ],
];

for (const [name, source, outcome, code] of callCases)
  test(`call contract: ${name}`, () => {
    const run = check(source);
    const call = lastCall(run);
    assert.ok(call, source);
    if (outcome === "counterexample")
      assert.notEqual(call.outcome, "established", source);
    else assert.equal(call.outcome, outcome, source);
    if (code) assert.ok(codes(run).includes(code), `${code}: ${source}`);
    if (outcome === "inconclusive" && /mk\(n\)|coin\(\)/.test(source))
      assert.deepEqual(call.assumptions, [], source);
  });

test("an established call contract agrees with trying the flow on boundary inputs", () => {
  const run = check(
    `${req("q >= -500")} flow f(d: Int) -> Unit { if d < -500 { return unit; } call r(d); return unit; }`,
  );
  assert.equal(lastCall(run).outcome, "established");
  for (const d of ["-501", "-500", "0"])
    assert.equal(tryFlow(run.ir, "f", { d }).completion, "complete");
  const unsafe = check(
    `${req("q >= 0")} flow f(xs: List<Int>) -> Unit bound xs <= 3 { for x in xs { call r(x); } return unit; }`,
  );
  assert.equal(tryFlow(unsafe.ir, "f", { xs: ["-5"] }).completion, "violated");
});

test("an assumed result's provenance is listed on the consumer", () => {
  const run = check(
    `${mk} flow f() -> Unit { call mk() as c; let k = c - 5; call need(k); }`,
  );
  assert.deepEqual(run.report.diagnostics, []);
  assert.deepEqual(lastCall(run).assumptions, [
    `Trusted abstract postconditions of ${file}#mk`,
  ]);
});

test("infeasible assertions are reported instead of a successful check", () => {
  for (const body of ["assert false;", "assert d > 5; assert d < 3;"]) {
    const run = check(
      `${req("q > 0")} flow f(d: Int) -> Unit { ${body} call r(d); return unit; }`,
    );
    assert.ok(codes(run).includes("C008"), body);
    assert.equal(lastCall(run), undefined);
  }
});

test("contradictory return guarantees are located design errors; consistent ones are not", () => {
  for (const source of [
    "op mk() -> Int ensures result > 5 && result < 3;",
    "op mk() -> Nat ensures result < 0;",
    "op mk() -> Bool ensures result ensures !result;",
    "op mk(result: Nat, n: Nat) -> Nat bound result <= 2 requires n <= result ensures result > 2 ensures result <= n;",
    // A record field, and a generic record's field read with its arguments.
    "type Out = { n: Int }; op mk() -> Out ensures result.n > 0 ensures result.n < 0;",
    "type Out<T> = { n: T }; op mk() -> Out<Int> ensures result.n > 0 ensures result.n < 0;",
    "type Out<T> = { items: T }; op mk() -> Out<List<Nat>> ensures result.items.count < 0;",
  ]) {
    const { report } = check(source);
    const error = report.diagnostics.find((d) => d.code === "V002");
    assert.ok(error, source);
    assert.equal(exitStatus(report), 1, source);
    assert.ok(error.span.end > error.span.start);
  }
  for (const source of [
    "op mk() -> Int ensures result >= 5 && result <= 5;",
    "op mk() -> Int ensures result > 5 || result < 3;",
    "op mk(result: Nat) -> Nat bound result <= 2 ensures result > 2;",
    "op mk(result: List<Nat>) -> List<Nat> requires result.count <= 2 ensures result.count > 2; flow f(a: List<Nat>) -> Unit requires a.count <= 2 { call mk(a) as out; }",
    "type Out = { n: Int }; op mk() -> Out ensures result.n > 0 ensures result.n < 5;",
  ])
    assert.equal(codes(check(source)).includes("V002"), false, source);
});

test("concrete returns: a met postcondition is established, a broken one is C005", () => {
  const record = check(
    "type R = { n: Nat }; flow f(result: R, b: R) -> R requires result.n > 2 requires b.n <= 2 ensures result.n <= 2 { return b; }",
  );
  assert.equal(
    record.report.results.find((r) => r.analysisKind === "contracts").outcome,
    "established",
  );
  const good = check(
    "flow f(x: Nat) -> Nat ensures result >= x { return x + 1; }",
  );
  assert.equal(
    good.report.results.find((r) => r.analysisKind === "contracts").outcome,
    "established",
  );
  assert.ok(
    codes(check("flow f() -> Int ensures result > 0 { return -1; }")).includes(
      "C005",
    ),
  );
});

const resource =
  "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; Closed -> Closed; } type E = Failed; op open() -> Result<File, E> effects(state.File) creates result; ";
test("a resource from a Result is cleaned on every exit, or the leak is reported", () => {
  const clean = check(
    resource +
      "flow main() -> Result<Unit,E> effects(state.File) { call open() as r; match r { Ok(f) => { transition f -> Closed; return Ok(unit); } Failed => { return Failed; } } } on cancel { transition f -> Closed; }",
  );
  assert.equal(
    clean.report.results.find((x) => x.analysisKind === "ownership-lifecycle")
      .outcome,
    "established",
  );
  const leak = check(
    resource +
      "flow main() -> Unit effects(state.File) { call open() as r; match r { Ok(f) => { return unit; } Failed => { return unit; } } } on cancel { transition f -> Closed; }",
  );
  assert.ok(codes(leak).includes("O004"));
});

const fixture = (name) =>
  fileURLToPath(
    new URL(`fixtures/ownership-agreement/${name}`, import.meta.url),
  );
for (const [path, flow, expected] of [
  [
    fileURLToPath(
      new URL("../examples/workbench/fulfilment.pym", import.meta.url),
    ),
    "prepare",
    "safe",
  ],
  [fixture("repo-lock.pym"), "job", "safe"],
  [fixture("take-then-cancel.pym"), "main", "safe"],
  [fixture("borrow-then-cancel.pym"), "main", "safe"],
  [fixture("mixed-cancel.pym"), "main", "safe"],
  [fixture("list-then-cancel.pym"), "main", "safe"],
  [fixture("list-twice-in-cancel.pym"), "main", "violated"],
  [fixture("owned-cleanup-violation.pym"), "main", "violated"],
])
  test(`ownership check and flow exploration agree: ${flow} in ${path.split("/").at(-1)}`, () => {
    const { ir, report } = analyseFile(path);
    const ownership = report.results.find(
      (r) =>
        r.analysisKind === "ownership-lifecycle" &&
        r.propertyId.endsWith(`#${flow}/ownership`),
    );
    assert.equal(
      ownership.outcome,
      expected === "safe" ? "established" : "counterexample",
    );
    const violated = flowGraph(compileFlow(ir, flow)).states.some(
      (s) => s.status === "violated",
    );
    assert.equal(violated, expected === "violated");
  });

test("costs follow local aliases and caller values", () => {
  const tick = "op tick() -> Unit cost calls exact 1;";
  const batch = "op batch(count: Nat) -> Unit cost calls exact count;";
  for (const [source, maximum] of [
    [
      `${tick} flow main() -> Unit { let items = [1,2,3]; for item in items { call tick(); } }`,
      "3",
    ],
    [
      `${tick} flow main(N: Nat) -> Unit bound N <= 5 { let size = N; for i in size { call tick(); } }`,
      "5",
    ],
    [`${batch} flow main() -> Unit { let size = 3; call batch(size); }`, "3"],
    [
      `${batch} flow main(n: Nat) -> Unit bound n <= 5 { let twice = n * 2; call batch(twice); }`,
      "10",
    ],
  ]) {
    const cost = check(source).report.results.find((r) =>
      r.propertyId.includes("#main/cost/"),
    );
    assert.equal(cost.witnessOrDerivation.maximum, maximum, source);
  }
});

test("a file in a result goes with the result, and whoever gets that answers for it", () => {
  const head =
      "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; } type E = Failed; op open() -> Result<File, E> creates result; ",
    main = "flow main() -> Result<File, E> effects(state.File) ",
    use =
      main +
      "{ call open() as r; return r; } flow use() -> Unit effects(state.File) ",
    close = "transition f -> Closed;",
    twice =
      "if ok { call open() as r; match r { Ok(f) => { } Failed => { } } } call open() as r; return r;",
    left = (flow, name) =>
      `${flow} O004 Return may leave ${name} unsettled in Open`;
  for (const [source, ...found] of [
    [main + "{ call open() as r; return r; }"],
    [main + "{ call open() as r; propagate r; }"],
    [
      main +
        "{ call open() as r; match r { Ok(f) => { return r; } Failed => { return r; } } }",
    ],
    [
      `flow main() -> Result<Unit, E> effects(state.File) { call open() as r; match r { Ok(f) => { ${close} return Ok(unit); } Failed => { propagate r; } } }`,
    ],
    // Given back in one arm, and forgotten in the other.
    [
      "flow main(ok: Bool) -> Result<File, E> effects(state.File) { call open() as r; match r { Ok(f) => { if ok { return r; } return Failed; } Failed => { return r; } } }",
      left("main", "f"),
    ],
    // Two results that both call theirs f: only the one is given back.
    [
      "flow main(ok: Bool) -> Result<File, E> effects(state.File) { call open() as r; call open() as q; match q { Ok(f) => { return r; } Failed => { return r; } } }",
      left("main", "f"),
    ],
    // Nor does a later result of the same name take the first one's with it.
    [
      `flow main(ok: Bool) -> Result<File, E> effects(state.File) { ${twice} }`,
      left("main", "f"),
    ],
    [
      `flow main(ok: Bool) -> Result<File, E> effects(state.File) { for i in 2 { ${twice} } return Failed; }`,
      left("main", "f"),
    ],
    // The first file still answers for itself when the second takes its name.
    [
      main +
        "{ call open() as r; match r { Ok(f) => { } Failed => { } } call open() as q; match q { Ok(f) => { return q; } Failed => { return r; } } }",
      left("main", "f"),
    ],
    [
      main +
        `{ call open() as r; match r { Ok(f) => { } Failed => { } } call open() as q; match q { Ok(f) => { ${close} } Failed => { } } return r; }`,
    ],
    // Settled on each way in its own manner, whichever arm stands first.
    [
      "op keep(take f: File) -> Unit; flow main(ok: Bool) -> Result<Unit, E> effects(state.File) { call open() as r; match r { Failed => { return Failed; } Ok(f) => { if ok { transition f -> Closed; } else { call keep(take f); } } } return Failed; }",
      "main O006 Transfer to keep preserves an unresolved cleanup obligation for f",
    ],
    // Who gets it answers for it.
    [use + "{ call main(); }", "use O004 Returned owned resource is discarded"],
    [
      use +
        "{ call main() as r; match r { Ok(f) => { return unit; } Failed => { return unit; } } }",
      left("use", "f"),
    ],
    [
      use +
        `{ call main() as r; match r { Ok(f) => { ${close} return unit; } Failed => { return unit; } } }`,
    ],
    // Not seen, now as before: it was closed, or handed on, already.
    [
      main +
        `{ call open() as r; match r { Ok(f) => { ${close} } Failed => { } } return r; }`,
    ],
    [
      "op keep(take f: File) -> Unit; " +
        main +
        "{ call open() as r; match r { Ok(f) => { call keep(take f); } Failed => { } } return r; }",
      "main O006 Transfer to keep preserves an unresolved cleanup obligation for f",
    ],
  ])
    assert.deepEqual(
      check(head + source)
        .report.diagnostics.filter((d) => d.code.startsWith("O"))
        .map((d) => `${d.path.join()} ${d.code} ${d.message}`),
      found,
      source,
    );
});
test("a name that is bound again has nothing of what was known of it before", () => {
  // Each design keeps something as NAME in one block, and in the next binds it
  // again: it says the same as with two names, whatever binds it.
  const ops = `type E = Failed; op need(ok: Bool) -> Unit requires ok; op above(n: Nat) -> Unit requires n > 2;
op few(xs: List<Nat>) -> Unit requires xs.count >= 3; op atMost(a: Nat, b: Nat) -> Unit requires a <= b;
op load() -> Result<List<Nat>, E>; op give() -> List<Nat>; op tick() -> Unit cost ticks exact 1;
rule big(n: Nat) -> Nat requires n > 2 = n; resource Door { states Open, Shut; initial Open; terminal Shut; Open -> Shut; }
`;
  const given =
    "c: Bool, n: Nat, xs: List<Nat>, xss: List<List<Nat>>, b: Option<Bool>, m: Option<Nat>, l: Option<List<Nat>>";
  const known = {
    truth: "let NAME = true;",
    number: "let NAME = 5;",
    list: "let NAME = [1, 2, 3];",
    relation: "let NAME = n;",
  };
  const kinds = [
    ["let", "truth", "let NAME = !c; call need(NAME);"],
    [
      "what a ? leaves",
      "list",
      "call load() as r; let NAME = r?; call few(NAME);",
    ],
    ["as", "list", "call give() as NAME; call few(NAME);"],
    [
      "as, of calls at once",
      "list",
      "parallel { call give() as NAME; call give() as other; } call few(NAME);",
    ],
    [
      "an arm",
      "truth",
      "match b { Some(NAME) => { call need(NAME); } None => { } }",
    ],
    [
      "an arm that holds a list",
      "list",
      "match l { Some(NAME) => { call few(NAME); } None => { } }",
    ],
    [
      "an arm, and what others say of it",
      "relation",
      "match m { Some(NAME) => { call atMost(NAME, n); } None => { } }",
    ],
    [
      "an arm of an expression",
      "list",
      "let v = match l { Some(NAME) => NAME.count >= 3, None => true }; call need(v);",
    ],
    [
      "a call in an arm of an expression",
      "number",
      "let v = match m { Some(NAME) => big(NAME), None => 3 };",
    ],
    [
      "an arm that is given back",
      "truth",
      "match b { Some(NAME) => { return Ok(NAME); } None => { } }",
    ],
    ["a loop over a list", "list", "for NAME in xss { call few(NAME); }"],
    ["a loop that counts", "number", "for NAME in n { call above(NAME); }"],
    ["all", "number", "let v = all(NAME in xs, big(NAME) > 0);"],
    ["any", "number", "let v = any(NAME in n, big(NAME) > 0);"],
  ];
  const says = (first, then, name) => {
    const path = "/tmp/bound-again.pym";
    const { report } = analyseFile(path, () => {}, {
      buffers: {
        [path]: `${ops}flow f(${given}) -> Result<Bool, E> ensures match result { Ok(it) => it, Failed => true } { if c { ${first.replaceAll("NAME", "same")} } else { return Ok(true); } ${then.replaceAll("NAME", name)} return Ok(true); }`,
      },
    });
    return [
      ...report.diagnostics.map(({ code }) => code),
      ...report.results.map(
        ({ propertyId, outcome }) =>
          `${propertyId
            .split("#")
            .at(-1)
            .replace(/repeated\/\w+/, "repeated")
            .replaceAll(/\d+/g, "")} ${outcome}`,
      ),
    ];
  };
  for (const [kind, what, then] of kinds) {
    const twice = says(known[what], then, "same"),
      two = says(known[what], then, "it2");
    assert.deepEqual(twice, two, kind);
    // And it is not held to be shown, as it would be of the one before.
    assert.ok(
      two.some((one) => /^C0|inconclusive|counterexample/.test(one)),
      kind,
    );
  }
  // What an arm gives back is what the flow promises, or it is not.
  const promised = (name) =>
    analyseFile("/tmp/promised.pym", () => {}, {
      buffers: {
        "/tmp/promised.pym": `flow f(c: Bool, b: Option<Bool>) -> Bool ensures result { if c { let same = true; } else { return true; } match b { Some(${name}) => { return ${name}; } None => { return true; } } }`,
      },
    }).report.results.map(({ propertyId, outcome }) => [
      propertyId.split("#").at(-1),
      outcome,
    ]);
  assert.deepEqual(promised("same"), promised("it2"));
  assert.ok(
    !promised("same").some(
      ([id, outcome]) => /post/.test(id) && outcome === "established",
    ),
  );
  // One that is given another value on one way only is another one from there
  // on; and the guard of a loop is asked after each round as well. Each design
  // breaks where it runs, and is not held to be shown.
  const shown = (body) => {
    const path = "/tmp/set-again.pym";
    return analyseFile(path, () => {}, {
      buffers: {
        [path]: `type P = { a: Nat, b: Nat }; rule ready(xs: List<Bool>) -> Bool requires xs.count > 0 = xs[0]; ${ops}${body}`,
      },
    }).report;
  };
  for (const [kind, id, body] of [
    [
      "a promise",
      "postconditions",
      "flow f(a: Bool, b: Bool, limit: Nat) -> Nat bound limit <= 2 ensures result <= limit { let mut x = 0; if a { x = 1; } if x <= limit { if b { x = 2; } return x; } return limit; }",
    ],
    [
      "a call",
      "call-contract",
      "flow f(a: Bool, b: Bool, m: Nat) -> Unit { let mut x = 0; if a { x = 1; } if x <= m { if b { x = 9; } call atMost(x, m); } }",
    ],
    [
      "the arms of a match",
      "call-contract",
      "flow f(a: Option<Nat>, b: Option<Nat>, m: Nat) -> Unit { let mut x = 0; match a { Some(v) => { x = v; } None => { } } if x <= m { match b { Some(v) => { x = 9; } None => { } } call atMost(x, m); } }",
    ],
    [
      "a field, rebuilt with ..",
      "call-contract",
      "flow f(a: Bool, b: Bool, q: P, m: Nat) -> Unit { let mut p = q; if a { p = P { a: 1, ..p }; } if p.a <= m { if b { p = P { a: 9, ..p }; } call atMost(p.a, m); } }",
    ],
    [
      "what a condition remembers",
      "call-contract",
      "flow f(a: Bool, b: Bool, some: List<Nat>, more: List<Nat>) -> Unit { let mut xs = some; if a { xs = more; } let ok = xs.count >= 3; if b { xs = []; } if ok { call few(xs); } }",
    ],
    [
      "a guard, a place in a list",
      "index",
      "flow f() -> Unit { let mut xs = [true]; while xs[0] bound 2 { xs = []; } }",
    ],
    [
      "a guard, what a rule needs",
      "call-contract",
      "flow f() -> Unit { let mut jobs: List<Bool> = [true]; while ready(jobs) bound 2 { jobs = []; } }",
    ],
    [
      "a field that another flow hands over outside its range",
      "call-contract",
      "type Few = Nat in 3..7; type Box<T> = { n: T }; flow f(p: Box<Few>) -> Unit { call atMost(p.n, 7); } flow main(a: Box<Nat>, b: Box<Few>, flag: Bool) -> Unit { call f(if flag { a } else { b }); }",
    ],
    [
      "a guard, two divisions that begin at one place",
      "division",
      "flow f() -> Unit { let mut d = 1; while 10 / 2 / d > 0 bound 2 { d = 0; } }",
    ],
    [
      "a guard, a place in a list that is in a list",
      "index",
      "flow f() -> Unit { let mut rows = [[true]]; while rows[0][0] bound 2 { rows = [[]]; } }",
    ],
  ]) {
    const { results } = shown(body);
    const asked = results.filter(({ propertyId }) =>
      propertyId.includes(`#f/${id}`),
    );
    assert.equal(asked.length, 1, kind);
    assert.notEqual(asked[0].outcome, "established", kind);
  }
  // And what does hold each time is still shown.
  for (const body of [
    "flow f(a: Bool, m: Nat) -> Unit { let mut x = 0; if a { x = 1; } if x <= m { call atMost(x, m); } }",
    "flow f(xs: List<Nat>) -> Unit { let mut i = 0; while i < xs.count && xs[i] > 0 bound 9 { i = i + 1; } }",
    "flow f(n: Nat) -> Unit { let mut x = 5; while big(x) > 0 bound 2 { x = 3; if n > 7 { x = 4; } } }",
  ])
    assert.deepEqual(
      shown(body).diagnostics.map(({ code }) => code),
      [],
      body,
    );
  // It rests on what it needs any of the times: here what `get` promises.
  const rests = shown(
    "op get() -> Nat ensures result > 0 bound result <= 2; flow f() -> Unit { call get() as n; let mut d = n; while 10 / d > 0 bound 2 { d = 20; } }",
  ).results.filter(({ propertyId }) => propertyId.includes("#f/division"));
  assert.equal(rests.length, 1);
  assert.match(rests[0].assumptions.join(), /get/);
  // What is known of another name stays, also by way of one that has ended.
  const kept = analyseFile("/tmp/kept-known.pym", () => {}, {
    buffers: {
      "/tmp/kept-known.pym": `${ops}flow f(n: Nat) -> Unit { let mut ok = false; if n > 0 { let positive = n > 3; ok = positive; } else { return unit; } if ok { call above(n); } }`,
    },
  });
  assert.deepEqual(
    kept.report.diagnostics.map(({ code }) => code),
    [],
  );
});
test("what a call requires is asked in a parallel block as it is one after the other", () => {
  const ops = `op need(ok: Bool) -> Unit requires ok; op above(n: Nat) -> Unit requires n > 2;
op give() -> Nat ensures result > 4; rule first(xs: List<Nat>) -> Nat requires xs.count > 0 = xs[0];
`;
  const says = (body) => {
    const path = "/tmp/at-once.pym";
    const { report } = analyseFile(path, () => {}, {
      buffers: {
        [path]: `${ops}flow f(c: Bool, n: Nat, xs: List<Nat>) -> Unit { ${body} }`,
      },
    });
    return report.results
      .filter(({ propertyId }) =>
        /#f\/(call-contract|defined|index|arith)/.test(propertyId),
      )
      .map(({ outcome, diagnostics }) =>
        [outcome, ...diagnostics.map(({ code }) => code)].join(" "),
      );
  };
  // Each says at once what it says alone, as calls and as branches; only an
  // example of the inputs is not played back inside a block.
  const broken = "counterexample C004";
  for (const [calls, alone, atOnce = alone] of [
    [["need(true)", "above(3)"], "established"],
    [["need(false)", "above(1)"], broken],
    [["need(c)", "above(n)"], broken, "inconclusive C006"],
  ]) {
    const steps = calls.map((one) => `call ${one};`);
    const branches = steps.map((one) => `branch { ${one} }`).join(" ");
    assert.deepEqual(steps.flatMap(says), [alone, alone], calls.join());
    for (const block of [steps.join(" "), branches])
      assert.deepEqual(says(`parallel { ${block} }`), [atOnce, atOnce], block);
  }
  const same = [
    [
      "for i in 3 { call above(i); }",
      "parallel for i in 3 { call above(i); }",
      1,
    ],
    [
      "if n > 2 { call above(n); }",
      "if n > 2 { parallel { call above(n); } }",
      0,
    ],
    // Over nothing nothing is asked, and what is gone through is not empty.
    [
      "let ys: List<Nat> = []; assert all(y in ys, y == first(ys)); for y in ys { call above(ys[0]); }",
      "let ys: List<Nat> = []; parallel { branch { assert all(y in ys, y == first(ys)); } branch { call need(true); } } parallel for y in ys { call above(ys[0]); }",
      0,
    ],
    [
      "assert all(x in xs, x == first(xs)); for x in xs { call need(xs.count > 0); }",
      "parallel { branch { assert all(x in xs, x == first(xs)); } branch { call need(true); } } parallel for x in xs { call need(xs.count > 0); }",
      0,
    ],
    [
      "assert all(x in xs, n == first([])); assert all(i in 3, first([]) == i);",
      "parallel { branch { assert all(x in xs, n == first([])); } branch { assert all(i in 3, first([]) == i); } }",
      2,
    ],
    // What a call promises holds after the block, and so does what was known.
    [
      "let k = 5; call give() as x; call above(x); call above(k);",
      "let k = 5; parallel { call give() as x; call need(true); } call above(x); call above(k);",
      0,
    ],
  ];
  const open = (body) =>
    says(body).filter((said) => !said.startsWith("established")).length;
  for (const [one, atOnce, left] of same)
    assert.deepEqual([open(one), open(atOnce)], [left, left], atOnce);
  // What another branch sends is not known, and may never come.
  const waits = says(
    "let ch: Channel<Nat> = channel(1); parallel { branch { send ch(n); } branch { recv ch as got; call above(1); match got { Some(v) => { call above(v); } None => { } } } }",
  );
  assert.equal(waits.length, 2);
  assert.ok(
    waits.every((said) => !said.startsWith("established")),
    waits.join(),
  );
});
