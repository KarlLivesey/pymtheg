// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { analyseFile } from "../dist/analysis/index.js";
import { allWork, workBefore } from "../dist/reporting/work-said.js";
function check(source) {
  const root = mkdtempSync(join(tmpdir(), "pym-budget-proof-"));
  try {
    const file = join(root, "main.pym");
    writeFileSync(file, source);
    return analyseFile(file).report;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const main = (report) =>
  report.results.find((r) => r.propertyId.endsWith("#main/cost/calls"));
test("an unconstrained work variable cannot establish a constant budget", () => {
  const report = check(
    "op scan(n: Nat) -> Unit cost calls exact n; flow main(n: Nat) -> Unit budget calls <= 5 { call scan(n); }",
  );
  assert.notEqual(main(report).outcome, "established");
  assert.equal(main(report).completion, "incomplete");
  assert.ok(main(report).outstandingObligations.length);
  // What a called flow has of its own is not the caller's input of that name;
  // nor is the input of an implementation, which may call it otherwise.
  const ops =
    "op read() -> Unit cost calls exact 1; op get() -> Nat cost calls exact 0; interface Store { op load(n: Nat) -> Unit; } type Disk = { id: Nat }; impl Store for Disk { op load(c: Nat) -> Unit cost calls upper c; } ";
  const inner =
    "flow inner() -> Unit { call get() as c; for i in c { call read(); } } ";
  for (const [source, outcome, maximum] of [
    [
      inner +
        "flow main(c: Nat) -> Unit bound c <= 1 budget calls <= 2 { call inner(); }",
      "inconclusive",
      null,
    ],
    [
      "flow main(s: Store, c: Nat, n: Nat) -> Unit bound c <= 1 bound n <= 9 budget calls <= 9 { call s.load(n); }",
      "established",
      "9",
    ],
  ]) {
    const result = main(check(ops + source));
    assert.deepEqual(
      [result.outcome, result.witnessOrDerivation.maximum],
      [outcome, maximum],
      source,
    );
  }
  assert.ok(
    main(
      check(
        ops + inner + "flow main() -> Unit budget calls <= 2 { call inner(); }",
      ),
    ).outstandingObligations.some((o) => o.includes("size of c in inner")),
  );
  // A size is that of one field of one record, and what comes back of a call
  // is not an input that is called `result`.
  const page =
    "type Page = { count: Nat, size: Nat }; type Pile = { count: Nat, items: List<Nat> }; op read() -> Unit cost calls exact 1; op scan(p: Page) -> Unit cost calls exact p.size; op pile(result: List<Nat>) -> Pile ensures result.items.count <= result.count cost calls exact 0; op cut(xs: List<Nat>) -> Pile ensures result.items.count <= xs.count cost calls exact 0; ";
  for (const [source, isHeld] of [
    [
      "flow main(p: Page) -> Unit budget calls <= p.count { for i in p.size { call read(); } }",
      false,
    ],
    [
      "flow main(p: Page) -> Unit budget calls <= p.size { for i in p.size { call read(); } }",
      true,
    ],
    [
      "flow main(p: Page) -> Unit budget calls <= p.count { call scan(p); }",
      false,
    ],
    [
      "flow main(p: Page) -> Unit budget calls <= p.count { call scan(Page { size: p.count, ..p }); }",
      true,
    ],
    [
      "flow main(xs: List<Nat>) -> Unit budget calls <= xs.count { call pile(xs) as p; for i in p.items { call read(); } }",
      false,
    ],
    [
      "flow main(xs: List<Nat>) -> Unit budget calls <= xs.count { call cut(xs) as p; for i in p.items { call read(); } }",
      true,
    ],
    [
      "flow main(xs: List<Nat>) -> Unit budget calls <= xs.count { call cut(xs) as p; for i in p.count { call read(); } }",
      false,
    ],
    [
      "flow main(p: Pile) -> Unit budget calls <= p.count { for i in p.items.count { call read(); } }",
      false,
    ],
    [
      "flow main(p: Pile) -> Unit bound p.items <= 4 budget calls <= 4 { for i in p.items { call read(); } }",
      true,
    ],
    [
      "op least(limit: String) -> String ensures result <= limit cost calls exact 0; flow main(s: String) -> Unit budget calls <= s.length { call least(s) as x; for i in x.length { call read(); } }",
      false,
    ],
    [
      "op like(limit: String) -> String ensures result.length <= limit.length cost calls exact 0; flow main(s: String) -> Unit budget calls <= s.length { call like(s) as x; for i in x.length { call read(); } }",
      true,
    ],
    [
      "flow main(s: String) -> Unit bound s <= 1 budget calls <= 1 { for i in s.length { call read(); } }",
      false,
    ],
    [
      "op few(n: Nat) -> Nat bound result <= 1 ensures result <= n cost calls exact 0; flow main() -> Unit budget calls <= 1 { call few(3) as n; for i in n { call read(); } }",
      true,
    ],
    [
      "op few(n: Nat) -> Nat bound result <= 1 ensures result <= n cost calls exact 0; flow main(k: Nat) -> Unit bound k <= 3 budget calls <= 1 { call few(k) as n; for i in n { call read(); } }",
      true,
    ],
    [
      "op some(n: Nat) -> List<Nat> bound result <= 9 ensures result.count <= n cost calls exact 0; flow main(k: Nat) -> Unit budget calls <= k { call some(k) as xs; for x in xs { call read(); } }",
      true,
    ],
    // What was sent in an `if` can still be received after it.
    [
      "flow main(more: Bool) -> Unit budget calls <= 1 { let q: Channel<Nat> = channel(4); parallel { branch { send q(1); } } if more { parallel { branch { send q(2); } } } parallel { branch { close q; } branch { for x in q { call read(); } } } }",
      false,
    ],
    [
      "flow main(more: Bool) -> Unit budget calls <= 1 { let a: Channel<Nat> = channel(4); let b: Channel<Nat> = channel(4); parallel { branch { send a(1); } } if more { parallel { branch { for v in a { send b(v); } } branch { send a(2); close a; } } } parallel { branch { close b; } branch { for w in b { call read(); } } } }",
      false,
    ],
    // A branch may send on what another one, written after it, sends to it.
    [
      "flow main() -> Unit budget calls <= 2 { let a: Channel<Nat> = channel(4); let b: Channel<Nat> = channel(4); parallel { branch { send a(1); } branch { send b(1); } } parallel { branch { for v in a { send b(v); } close b; } branch { send a(2); close a; } branch { for w in b { call read(); } } } }",
      false,
    ],
  ])
    assert.equal(
      main(check(page + source)).outcome === "established",
      isHeld,
      source,
    );
});
test("the maximum of a variable budget is not a lower bound on that budget", () => {
  // n=0 is permitted: five calls violate a budget of zero.
  const report = check(
    "op five() -> Unit cost calls exact 5; flow main(n: Nat) -> Unit bound n <= 10 budget calls <= n { call five(); }",
  );
  assert.notEqual(main(report).outcome, "established");
  // An example is one that the flow can be given, or there is none.
  for (const [says, example] of [
    ["requires n != 7 budget calls <= 6", null],
    ["requires n <= limit budget calls <= limit", null],
    ["requires n * n < 40 budget calls <= 6", null],
    ["requires n < limit budget calls <= 6", null],
    ["requires n <= limit budget calls <= 6", "n = 7"],
    ["requires limit <= n budget calls <= limit", "n = 7, limit = 0"],
    ["requires n > 2 && ready budget calls <= 1", "n = 3"],
    ["requires !ready budget calls <= limit", "n = 7, limit = 0"],
    ["requires n > 7 budget calls <= 6", null],
    ["requires n < 9 budget calls <= few", null],
    // What a rule may be given itself, and a range that a type is given.
    ["requires fits(n) budget calls <= 6", null],
    ["requires suits(n) budget calls <= 6", "n = 7"],
    ["budget calls <= box.n", null],
  ]) {
    const { diagnostics } = main(
      check(
        `type Few = Nat in 8..9; type Box<T> = { n: T }; rule fits(n: Nat) -> Bool bound n <= 6 = n > 0; rule suits(n: Nat) -> Bool bound n <= 9 = n > 0; op one() -> Unit cost calls exact 1; flow main(n: Nat, limit: Nat, few: Few, box: Box<Few>, ready: Bool) -> Unit bound n <= 7 bound limit <= 7 ${says} { for i in n { call one(); } }`,
      ),
    );
    const found = diagnostics.find(({ code }) => /^K00[26]$/.test(code));
    assert.deepEqual(
      [
        found.code,
        found.about.example?.inputs
          .map(({ name, value }) => `${name} = ${value}`)
          .join(", ") ?? null,
      ],
      [example ? "K002" : "K006", example],
      says,
    );
  }
});
test("a pointwise symbolic budget can be proved without a numeric population bound", () => {
  const report = check(
    "op scan(n: Nat) -> Unit cost calls exact 2 * n + 1; flow main(n: Nat) -> Unit budget calls <= 3 * n + 2 { call scan(n); }",
  );
  assert.equal(main(report).outcome, "established");
  assert.equal(main(report).completion, "complete");
  // Time in durations: a timeout, a deadline and the backoff waits between
  // attempts (1s, 2s, 2s for four attempts) add up.
  const timed = (count, deadline, backoff = "1s..2s", within = "") =>
    check(`type Err = Busy | Timeout;
op fetch() -> Result<Unit, Err> timeout 2s;
flow main(n: Nat) -> Result<Unit, Err> deadline ${deadline} {
  retry ${count} on Busy backoff ${backoff}${within} {
    call fetch() as r;
    match r { Ok(v) => { return Ok(unit); } Busy => { } Timeout => { return Timeout; } }
  }
  return Busy;
}`).results.find((r) => r.propertyId.endsWith("#main/cost/time"));
  const within = timed("4", "13s");
  assert.equal(within.outcome, "established");
  assert.equal(within.witnessOrDerivation.expression, "13s");
  assert.ok(timed("4", "12s").diagnostics.some((d) => d.code === "K002"));
  assert.equal(timed("n", "1min").witnessOrDerivation.expression, "4s * n");
  // Backoff waits are summed in closed form, never once per attempt: a zero
  // backoff or a huge count finishes at once.
  assert.equal(timed("4", "1min", "0s").witnessOrDerivation.expression, "8s");
  const huge = "1000000000000000000000000000000";
  assert.ok(
    timed(huge, "1min", "0s").diagnostics.some((d) => d.code === "K002"),
  );
  assert.notEqual(timed(huge, "1min").outcome, "established");
  // `within 20s`: no attempt starts after 20s, so at most 20s + one attempt.
  assert.equal(
    timed("11", "1min", "1s..2s", " within 20s").witnessOrDerivation.expression,
    "22s",
  );
  // A precondition bounds a Duration input as `bound` bounds a Nat one.
  const paused = check(
    "op pause(d: Duration) -> Unit cost time exact d; flow main(d: Duration) -> Unit requires d <= 3s deadline 5s { call pause(d); }",
  ).results.find((r) => r.propertyId.endsWith("#main/cost/time"));
  assert.equal(paused.outcome, "established");
  assert.notEqual(
    check(
      "op pause(d: Duration) -> Unit cost time exact d; flow main(d: Duration) -> Unit deadline 5s { call pause(d); }",
    ).results.find((r) => r.propertyId.endsWith("#main/cost/time")).outcome,
    "established",
  );
  // A timeout bounds an operation's stated time instead of adding to it; a
  // stated time above the timeout is reported.
  const bounded = (cost) => {
    const report = check(`type Err = Timeout;
op fetch() -> Result<Unit, Err> ${cost} timeout 2s;
flow main() -> Result<Unit, Err> deadline 2s { call fetch() as r; propagate r; }`);
    const time = (name) =>
      report.results.find((r) => r.propertyId.endsWith(`#${name}/cost/time`));
    return { main: time("main"), fetch: time("fetch") };
  };
  const quick = bounded("cost time exact 1s");
  assert.equal(quick.main.outcome, "established");
  assert.equal(quick.main.witnessOrDerivation.expression, "1s");
  const slow = bounded("cost time exact 3s");
  assert.equal(slow.main.outcome, "established");
  assert.equal(slow.main.witnessOrDerivation.expression, "2s");
  assert.ok(slow.fetch.diagnostics.some((d) => d.code === "K007"));
  // Parallel branches: time is the longest branch, calls add up.
  const together = check(
    "op a() -> Unit cost calls exact 1 cost time upper 2s; op b() -> Unit cost calls exact 1 cost time upper 3s; flow main() -> Unit { parallel { call a(); call b(); } }",
  ).results;
  const metric = (m) =>
    together.find((r) => r.propertyId.endsWith("#main/cost/" + m))
      .witnessOrDerivation.expression;
  assert.equal(metric("time"), "3s");
  assert.equal(metric("calls"), "2");
  // A fan-out: all calls at once, so one call's time; calls per element.
  const fan = check(
    "op a(n: Nat) -> Unit cost calls exact 1 cost time upper 2s; flow main(n: Nat) -> Unit bound n <= 5 { parallel for i in n { call a(i); } }",
  ).results;
  const fanned = (m) =>
    fan.find((r) => r.propertyId.endsWith("#main/cost/" + m))
      .witnessOrDerivation.expression;
  assert.equal(fanned("time"), "2s");
  assert.equal(fanned("calls"), "n");
  // An empty fan-out makes no call: no time, so a zero deadline holds.
  assert.equal(
    check(
      "op a(n: Nat) -> Unit cost calls exact 1 cost time upper 2s; flow main() -> Unit deadline 0s { parallel for i in 0 { call a(i); } }",
    ).diagnostics.some((d) => d.code === "K002"),
    false,
  );
  assert.ok(
    check("op f() -> Unit timeout 1s;").diagnostics.some(
      (d) => d.code === "T005" && /Timeout outcome/.test(d.message),
    ),
  );
});

test("an upper-bound budget excess is unresolved until its source path is validated", () => {
  const report = check(
    "op step() -> Unit cost calls exact 1; flow main(n: Nat) -> Unit bound n <= 10 budget calls <= 1 { for i in n { if i == 0 { return unit; } call step(); } return unit; }",
  );
  const result = main(report);
  assert.ok(result.diagnostics.some((d) => d.code === "K002"));
  assert.equal(result.outcome, "inconclusive");
  assert.equal(result.completion, "unsupported");
  assert.equal(result.witnessValidation, "unvalidated");
  assert.ok(
    result.outstandingObligations.some((o) =>
      o.includes("source-path feasibility"),
    ),
  );
});

test("a stated result size bounds loops over it, and unnamed metrics of a costed op are zero", () => {
  const inputOnly = main(
    check(
      "op fetch(result: Nat) -> Nat bound result <= 2 cost calls exact 0; op touch() -> Unit cost calls exact 1; flow main() -> Unit budget calls <= 2 { call fetch(1) as n; for i in n { call touch(); } }",
    ),
  );
  assert.equal(inputOnly.outcome, "inconclusive");
  assert.equal(inputOnly.witnessOrDerivation.maximum, null);
  const items =
    "type Item = { k: Nat }; type Batch = { items: List<Item> }; op handle(i: Item) -> Unit cost calls exact 1; op note(i: Item) -> Unit cost ticks exact 2; ";
  for (const source of [
    "op fetch(n: Nat) -> List<Item> ensures result.count <= n cost calls exact 1; flow main(n: Nat) -> Unit budget calls <= n + 1 { call fetch(n) as got; for i in got { call handle(i); call note(i); } }",
    "op fetch() -> Batch ensures result.items.count <= 4 cost calls exact 1; flow main() -> Unit budget calls <= 5 { call fetch() as b; for i in b.items { call handle(i); call note(i); } }",
    // A bound on a Result value bounds its Ok payload.
    "type E = Down; op fetch() -> Result<List<Item>, E> bound result <= 4 cost calls exact 1; flow main() -> Unit budget calls <= 5 { call fetch() as r; match r { Ok(got) => { for i in got { call handle(i); call note(i); } } Down => { } } }",
    // So does `?`: list, then process each.
    "type E = Down; op fetch() -> Result<List<Item>, E> bound result <= 4 cost calls exact 1; flow main() -> Result<Unit, E> budget calls <= 5 { call fetch() as r; let got = r?; for i in got { call handle(i); call note(i); } return Ok(unit); }",
    // An ensures on the Ok payload sizes it from the inputs: list, then
    // process each.
    "type E = Down; op fetch(n: Nat) -> Result<List<Item>, E> ensures match result { Ok(got) => got.count <= n, _ => true } cost calls exact 1; flow main(n: Nat) -> Unit budget calls <= n + 1 { call fetch(n) as r; match r { Ok(got) => { for i in got { call handle(i); call note(i); } } Down => { } } }",
  ]) {
    const result = main(check(items + source));
    assert.equal(result.outcome, "established", result.reason);
    assert.ok(result.assumptions.some((a) => a.includes("calls exact 0")));
  }
  const errors = (source) =>
    check(source)
      .diagnostics.filter((d) => d.severity === "error")
      .map((d) => d.code);
  assert.deepEqual(
    errors("flow f(n: Nat) -> List<Nat> bound result <= 3 { return []; }"),
    ["N002"],
  );
  assert.deepEqual(errors("op f() -> String bound result <= 3;"), ["N002"]);
  // An impossible Ok arm sizes nothing: a list count is never negative, so
  // `count < 0` cannot hold. When no arm can hold, the contract is V002.
  const impossible = (others) => {
    const report = check(
      `type E = Down; op handle(i: Nat) -> Unit cost calls exact 1; op fetch() -> Result<List<Nat>, E> ensures match result { Ok(items) => items.count < 0, ${others} } cost calls exact 1; flow main() -> Unit budget calls <= 1 { call fetch() as r; match r { Ok(items) => { for i in items { call handle(i); } } Down => { } } }`,
    );
    const contract = report.results.find((r) =>
      r.propertyId.endsWith("#fetch/postconditions"),
    );
    return {
      v002: contract.diagnostics.some((d) => d.code === "V002"),
      budget: main(report).outcome,
    };
  };
  assert.deepEqual(impossible("_ => false"), {
    v002: true,
    budget: "inconclusive",
  });
  assert.deepEqual(impossible("Down => true"), {
    v002: false,
    budget: "inconclusive",
  });
  // A Result has no count of its own; the message shows the Ok-payload form.
  assert.ok(
    check(
      "type E = Down; op f() -> Result<List<Nat>, E> ensures result.count <= 3;",
    ).diagnostics.some(
      (d) => d.code === "T005" && /ensures match result/.test(d.message),
    ),
  );
});

test("the work of a design is said by what is known of it, and by no more", () => {
  const ops =
    "op price() -> Unit cost calls exact 1; op stock() -> Unit cost calls upper 2; ";
  const quote = (rest, body = "for i in N { call price(); call stock(); }") =>
    `${ops}flow quote(N: Nat) -> Unit ${rest} { ${body} }`;
  const said = (source) => allWork(check(source).results);
  const spoken = ({ name, unit, sum, allowed, how }) =>
    [`${name}, ${unit}:`, sum, allowed, ...how].filter(Boolean).join(" ");
  for (const [source, words, scale] of [
    [
      quote("bound N <= 200 budget calls <= 1500"),
      "quote, calls: at most 600. You allow 1,500. 3 × N, and N is at most 200.",
      { most: 600, allowed: 1500 },
    ],
    [
      quote("bound N <= 200 budget calls <= 500"),
      "quote, calls: at most 600. You allow 500. 3 × N, and N is at most 200. With N = 200 it is more than is allowed. Whether a run ever does that much is not known: it was reckoned, not tried.",
      { most: 600, allowed: 500 },
    ],
    [
      quote(""),
      "quote, calls: 3 × N. It grows with N, and the count has no limit for N to go by.",
      null,
    ],
    [
      quote("", 'call price(); unknown "ask again";'),
      "quote, calls: at most 1, not counting the part that is still open. Still open: ask again.",
      null,
    ],
    [quote("", "call price();"), "quote, calls: exactly 1.", null],
    [
      quote("budget calls <= 4 * N"),
      "quote, calls: 3 × N. You allow 4 × N. It grows with N, and the count has no limit for N to go by. It never comes to more than is allowed.",
      null,
    ],
  ]) {
    const [one, ...others] = said(source);
    assert.deepEqual([spoken(one), one.scale], [words, scale]);
    // What an operation says of itself is told where it counts.
    assert.ok(others.every(({ name }) => name !== "price"));
  }
  const [first] = said(quote("bound N <= 9"));
  assert.deepEqual(
    first.parts.map(({ name, words }) => `${name} ${words}`),
    ["price makes exactly 1 each time", "stock makes at most 2 each time"],
  );
  // How it is counted is not the design's word, and its word is said in words.
  const [rests] = said(
    "op read(N: Nat) -> Unit requires N > 0 cost calls exact 1; op close() -> Unit cost calls exact 1; " +
      "flow main() -> Unit { call read(1); } on cancel { call close(); }",
  );
  assert.deepEqual(
    [rests.sum, rests.how, rests.taken.map((x) => `${x.name} ${x.words}`)],
    [
      "at most 2.",
      [
        "It can be cancelled at any step, so what is done then is counted on top of all the rest.",
      ],
      ["read is only called with N > 0"],
    ],
  );
  // A cancel is told of the flow that has it, and a time limit is no end; a
  // unit of which there is none is not told of.
  const around = said(
    "op read() -> Unit cost calls exact 1; op close() -> Unit cost calls exact 1 cost mails exact 1; " +
      "flow inner() -> Unit { call read(); } on cancel { call close(); } flow outer() -> Unit { call inner(); } flow plain() -> Unit { call read(); }",
  );
  assert.deepEqual(
    around
      .filter(({ unit }) => unit === "calls")
      .map(({ name, how }) => `${name}: ${how.join(" ").slice(0, 32)}`),
    [
      "inner: It can be cancelled at any step,",
      "outer: inner can be cancelled at any st",
      "plain: ",
    ],
  );
  assert.ok(
    around.every(({ name, unit }) => name !== "plain" || unit !== "mails"),
  );
  // Its own cancel and that of one it calls are both told of, and with them what
  // it adds itself and how often its loop goes round.
  const both =
    "op read() -> Unit cost calls exact 1; op more() -> Bool cost mails exact 1; flow inner() -> Unit { call read(); } on cancel { call read(); } " +
    "flow outer() -> Unit overhead calls exact 2 { call more() as first; let mut go = first; while go bound 5 { call inner(); call more() as next; go = next; } } on cancel { call read(); }";
  const counts = (results) =>
    allWork(results).find(
      ({ name, unit }) => name === "outer" && unit === "calls",
    );
  const { results } = check(both),
    outer = counts(results);
  assert.deepEqual(
    [
      outer.sum,
      outer.how,
      [...outer.parts, ...outer.taken].map(
        ({ name, words, span }) =>
          `${name} ${words}: ${both.slice(span.start, span.end)}`,
      ),
    ],
    [
      "at most 13.",
      [
        "outer and inner can be cancelled at any step, so what is done then is counted on top of all the rest.",
      ],
      [
        "more does not name calls, so it counts as none: op more() -> Bool cost mails exact 1;",
        "read makes exactly 1 each time: cost calls exact 1",
        "outer itself, beside what it calls, makes exactly 2 each time: overhead calls exact 2",
        "outer goes round its loop at most 5 times: 5",
      ],
    ],
  );
  // A run that was kept from an earlier version has the sum, and says so.
  const kept = structuredClone(results);
  for (const one of kept) {
    delete one.takes;
    delete one.witnessOrDerivation?.parts;
    delete one.witnessOrDerivation?.counted;
  }
  const earlier = counts(kept);
  assert.deepEqual(
    [earlier.sum, earlier.how, earlier.parts, earlier.taken],
    [outer.sum, ["This run did not record what it takes for granted."], [], []],
  );
  // One that calls nothing has no rest beside it; and a sum is written one way.
  const alone = said(
    "op put(n: Nat) -> Unit requires n <= 2 * 9 cost calls exact 2 * n; flow alone(n: Nat) -> Unit overhead calls exact 2 * n bound n <= 9 { } flow with(n: Nat) -> Unit bound n <= 9 { call alone(n); call put(n); }",
  );
  const pageOf = (wanted) =>
    alone
      .filter(({ name }) => name === wanted)
      .flatMap(({ parts, taken }) =>
        [...parts, ...taken].map(({ name, words }) => `${name} ${words}`),
      );
  assert.deepEqual(pageOf("alone"), [
    "alone itself makes exactly 2 × n each time",
    "alone is only called with n <= 9",
  ]);
  assert.deepEqual(pageOf("with"), [
    "alone itself makes exactly 2 × n each time",
    "put makes exactly 2 × n each time",
    "put is only called with n <= 2 × 9",
    "with is only called with n <= 9",
  ]);
  const told = (all) => allWork(all).map(({ property }) => property);
  // One that has a cancel of its own makes none of a unit that nobody names.
  assert.ok(!told(results).some((one) => one.endsWith("#inner/cost/mails")));
  assert.deepEqual(told(kept), told(results));
  const [late] = said(
    "type Err = Timeout; op a() -> Result<Unit, Err> cost time exact 1s timeout 5s; flow f() -> Result<Unit, Err> { call a() as r; propagate r; }",
  );
  assert.deepEqual(
    [late.sum.slice(-3), ...late.taken.map((one) => one.words)],
    ["1s.", "is given up after 5s at the latest"],
  );
  // One that states a cost in other units alone counts as none, and that is
  // said; of one that states none at all nothing is counted, nor a most known.
  const beside = (note) =>
    said(
      `op price() -> Unit cost calls exact 1; op note() -> Unit${note}; flow quote(N: Nat) -> Unit bound N <= 200 budget calls <= 500 { for i in N { call price(); call note(); } }`,
    ).find(({ name, property }) => name === "quote" && /calls$/.test(property));
  assert.deepEqual(
    said("op note() -> Unit; op price() -> Unit cost calls exact 1;").map(
      ({ name }) => name,
    ),
    ["price"],
  );
  const elsewhere = beside(" cost io_ops exact 1"),
    silent = beside("");
  assert.deepEqual(
    [
      elsewhere.sum,
      elsewhere.parts.map(({ name, words }) => `${name} ${words}`),
    ],
    [
      "at most 200.",
      [
        "price makes exactly 1 each time",
        "note does not name calls, so it counts as none",
      ],
    ],
  );
  assert.deepEqual(
    [silent.sum, silent.scale, silent.isOver],
    ["the most is not known.", null, false],
  );
  assert.ok(silent.how.includes("note does not say what it costs."));
  assert.ok(
    silent.how.includes(
      "Whether it stays within what is allowed is not known.",
    ),
  );
  // Each unit for itself, a time as a time; the one over its budget first.
  const several = said(
    "op ask() -> Unit cost calls exact 1 cost time exact 2s; " +
      "flow small() -> Unit { call ask(); } flow large() -> Unit budget calls <= 1 { call ask(); call ask(); }",
  );
  assert.deepEqual(
    several.map(({ name, unit, sum }) => `${name}, ${unit}: ${sum}`).sort(),
    [
      "large, calls: exactly 2.",
      "large, time: exactly 4s.",
      "small, calls: exactly 1.",
      "small, time: exactly 2s.",
    ],
  );
  assert.deepEqual([several[0].name, several[0].isOver], ["large", true]);
  // What another check said is told where it said something else.
  const was = check(quote("bound N <= 100")).results.map((one) => ({
      ...one,
      propertyId: first.property,
    })),
    same = check(quote("bound N <= 9")).results.map((one) => ({
      ...one,
      propertyId: first.property,
    }));
  const costs = (all) =>
    all.filter(({ witnessOrDerivation: w }) => /N/.test(w?.expression ?? ""));
  assert.equal(
    workBefore(first, costs(was)),
    "Counted before this: at most 300.",
  );
  assert.equal(workBefore(first, costs(same)), undefined);
  assert.equal(workBefore(first, undefined), undefined);
});
