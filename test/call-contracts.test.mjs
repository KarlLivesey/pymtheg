// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { analyseFile } from "../dist/analysis/index.js";
import { tryFlow, trialSchema } from "../dist/behaviour/trial.js";
import { compileFlow } from "../dist/behaviour/flow.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contractDocument } from "../dist/contracts/document.js";
import {
  contractManifest,
  compareContractManifests,
} from "../dist/contracts/manifest.js";

// ---- contract-witness
// Call-contract witnesses: exact failing inputs that replay through the source.
const file = "/tmp/pym-contract-witness.pym";
const check = (source) =>
  analyseFile(file, () => {}, { buffers: { [file]: source } });
const examples = (run) =>
  run.report.results
    .filter((r) => r.witnessValidation === "source_replayed")
    .flatMap((r) => r.witnessOrDerivation.examples);

test("a witness gives the failing inputs whatever the inputs are named or ordered", () => {
  for (const [names, order] of [
    [
      ["a", "m", "z"],
      [0, 1, 2],
    ],
    [
      ["zz", "a", "b"],
      [2, 0, 1],
    ],
  ]) {
    const [a, b] = names;
    const run = check(`op r(q: Int) -> Unit requires q >= 0;
      flow f(${order.map((i) => `${names[i]}: Int`).join(",")}) -> Unit {
        let k = 5 + 9; if ${a} * ${a} * ${a} == 1 && ${b} * ${b} * ${b} == 125 { call r(-1); } return unit;
      }`);
    const found = examples(run);
    assert.equal(found.length, 1, names.join(","));
    assert.equal(found[0].inputs[a], "1");
    assert.equal(found[0].inputs[b], "5");
    assert.equal(
      tryFlow(run.ir, found[0].entry, found[0].inputs).completion,
      "violated",
    );
  }
  const run = check(`op notify(text: String) -> Unit requires text != "";
    flow regionalNotice(priority: Nat, region: String) -> Unit {
      if region == "eu" { call notify(""); } return unit;
    }`);
  assert.deepEqual(examples(run)[0].inputs, { priority: "0", region: "eu" });
});

test("trial results identify the exact failed call and condition", () => {
  const source =
    "op r(q: Int) -> Unit requires q > 0; flow f() -> Unit { call r(1); call r(-1); return unit; }";
  const run = check(source);
  const trial = trialSchema.parse(tryFlow(run.ir, "f", {}));
  assert.equal(trial.completion, "violated");
  assert.equal(trial.violation.code, "precondition");
  assert.equal(trial.violation.span.start, source.indexOf("call r(-1)"));
  assert.equal(trial.violation.condition.start, source.indexOf("q > 0"));
  assert.equal(trial.violation.span.file, file);
});

test("negative rule boundaries produce exact failing inputs and replay", () => {
  for (const boundary of [
    "-500",
    "-99999999999999999999999999999999999999999999",
  ]) {
    const run = check(`op r(q: Int) -> Unit requires q >= ${boundary};
      flow f(d: Int) -> Unit { call r(d); return unit; }`);
    const [example] = examples(run);
    assert.ok(example, boundary);
    assert.equal(BigInt(example.inputs.d), BigInt(boundary) - 1n);
    assert.equal(
      tryFlow(run.ir, example.entry, example.inputs).completion,
      "violated",
    );
  }
  const unsupported =
    check(`op r(q: Int) -> Unit requires q >= -500 effects(remote.Net);
    flow f(d: Int) -> Unit effects(remote.Net) { call r(d); return unit; }`);
  const candidate = unsupported.report.results.find(
    (r) => r.analysisKind === "call-contract",
  );
  assert.equal(candidate.witnessValidation, "unvalidated");
  assert.equal(candidate.witnessOrDerivation.candidates[0].arguments.q, "-501");
});

test("source replay confirms a violation before a hole but never crosses a hole or type error", () => {
  const prefix = check(`op r(q: Nat) -> Unit requires q > 0;
    flow f(minutes: Nat) -> Unit { call r(minutes); return unknown "finish later"; }`);
  assert.equal(examples(prefix).length, 1);
  const [example] = examples(prefix);
  assert.equal(
    tryFlow(prefix.ir, example.entry, example.inputs).completion,
    "violated",
  );
  assert.equal(
    tryFlow(prefix.ir, "f", { minutes: "1" }).completion,
    "unsupported",
  );
  assert.throws(() => compileFlow(prefix.ir, "f"), /unresolved/);
  for (const body of [
    'unknown "work first"; call r(0); return unit;',
    'let number = unknown "value"; call r(number); return unit;',
    "let number = missing; call r(0); return unit;",
  ]) {
    const run = check(
      `op r(q: Nat) -> Unit requires q > 0; flow f() -> Unit { ${body} }`,
    );
    assert.equal(examples(run).length, 0, body);
  }
});

// ---- contract-candidate
const reportOf = (source) => check(source).report;
test("a mixed safe/unsafe input range gives a located replay-confirmed counterexample", () => {
  const report = reportOf(
    "op charge(amount: Nat) -> Unit requires amount > 0;\nflow checkout(total: Nat) -> Unit { call charge(total); return unit; }\n",
  );
  const review = report.diagnostics.find((d) => d.code === "C004");
  assert.ok(review);
  assert.equal(review.severity, "error");
  assert.match(review.message, /source inputs.*total.*0.*replayed/);
  assert.equal(review.span.file, file);
  assert.equal(
    review.span.start,
    report.snapshot.files[0].text.indexOf("call charge"),
  );
  const result = report.results.find((r) => r.analysisKind === "call-contract");
  assert.equal(result.outcome, "counterexample");
  assert.equal(result.witnessValidation, "source_replayed");
  assert.deepEqual(result.witnessOrDerivation.examples[0].inputs, {
    total: "0",
  });
  assert.deepEqual(result.outstandingObligations, []);
});
test("guarded calls stay established and definite violations retain their existing error", () => {
  // Signed (Int) and unsigned (Nat) inputs are both refined by the guard.
  for (const type of ["Nat", "Int"]) {
    const guarded = reportOf(
      `op charge(amount: ${type}) -> Unit requires amount > 0; flow checkout(total: ${type}) -> Unit { if total > 0 { call charge(total); } return unit; }`,
    );
    assert.equal(
      guarded.diagnostics.some((d) => d.code === "C006"),
      false,
      type,
    );
    assert.equal(
      guarded.results.find((r) => r.analysisKind === "call-contract").outcome,
      "established",
      type,
    );
  }
  const sizes = reportOf(
    "op positive(n: Nat) -> Unit requires n > 0; flow checkSizes(ids: Set<Int>, prices: Map<String, Nat>) -> Unit requires prices.size > 0 { let copy = prices; call positive(copy.size); if ids.size > 0 { call positive(ids.size); } } " +
      "type Cart = { items: Map<String, Nat> }; op fit(n: Nat) -> Unit requires n <= 2; flow pack(c: Cart) -> Unit bound c.items <= 2 { call fit(c.items.size); }",
  );
  assert.deepEqual(
    sizes.results
      .filter((r) => r.analysisKind === "call-contract")
      .map((r) => r.outcome),
    ["established", "established", "established"],
  );
  // A record field's precondition is carried by the caller's own precondition or guard.
  // A generic record's field is read with the value's type arguments.
  for (const [pre, body, established, generic] of [
    ["requires o.amount >= 1", "call charge(o);", true],
    ["", "if o.amount > 0 { call charge(o); }", true],
    ["requires o.amount >= 0", "call charge(o);", false],
    ["requires o.amount >= 1", "call charge(o);", true, true],
  ]) {
    const order = generic ? "Order<Nat>" : "Order";
    const report = reportOf(
      `type Order${generic ? "<T> = { amount: T }" : " = { amount: Nat }"}; op charge(o: ${order}) -> Unit requires o.amount >= 1; flow checkout(o: ${order}) -> Unit ${pre} { ${body} return unit; }`,
    );
    assert.equal(
      report.results.find((r) => r.analysisKind === "call-contract").outcome ===
        "established",
      established,
      pre || body,
    );
  }
  const violated = reportOf(
    "op charge(amount: Nat) -> Unit requires amount > 0; flow checkout() -> Unit { call charge(0); return unit; }",
  );
  assert.ok(
    violated.diagnostics.some(
      (d) => d.code === "C004" && d.severity === "error",
    ),
  );
  assert.equal(
    violated.diagnostics.some((d) => d.code === "C006"),
    false,
  );
  // Division: a literal or guarded divisor is established, an unconstrained
  // one is C011, a zero divisor C010, and running it violates arithmetic.
  const division =
    "rule half(n: Nat) -> Nat = n / 2 + n % 2; rule ratio(a: Nat, b: Nat) -> Nat = a / b; flow split(a: Nat, b: Nat) -> Nat { if b > 0 { return a / b; } return a % b; }";
  const divided = check(division);
  assert.deepEqual(
    divided.report.results
      .filter((r) => r.analysisKind === "arithmetic")
      .map((r) => [
        r.propertyId.split("/").at(-1),
        r.outcome,
        r.diagnostics.map((d) => d.code).join(),
      ]),
    [
      [String(division.indexOf("n / 2")), "established", ""],
      [String(division.indexOf("n % 2")), "established", ""],
      [String(division.indexOf("a / b")), "inconclusive", "C011"],
      [String(division.indexOf("a / b; }")), "established", ""],
      [String(division.indexOf("a % b")), "counterexample", "C010"],
    ],
  );
  const zero = trialSchema.parse(
    tryFlow(divided.ir, "split", { a: "7", b: "0" }),
  );
  assert.equal(zero.completion, "violated");
  assert.equal(zero.violation.code, "arithmetic");
  assert.equal(
    trialSchema.parse(tryFlow(divided.ir, "split", { a: "7", b: "2" })).output,
    "3",
  );
  // A ranged result, or a typed let's conversion to a ranged type, stays in
  // its range: a guard or precondition shows it, otherwise C017.
  const width =
    "type U32 = Nat in 0..4294967295; flow add(a: U32, b: U32) -> U32 { if a <= 4294967295 - b { return a + b; } return a - b; } flow convert(n: Nat) -> U32 requires n <= 10 { let v: U32 = n + n; return v; } flow loose(n: Nat) -> U32 { let v: U32 = n; return v; }";
  assert.deepEqual(
    check(width)
      .report.results.filter((r) => r.propertyId.includes("/range/"))
      .map((r) => [
        r.propertyId.split("/").at(-1),
        r.outcome,
        r.diagnostics.map((d) => d.code).join(),
      ]),
    [
      // An operation is named by its right operand.
      [String(width.indexOf("4294967295 - b") + 13), "established", ""],
      [String(width.indexOf("a + b") + 4), "established", ""],
      [String(width.indexOf("a - b") + 4), "counterexample", "C016"],
      [String(width.indexOf("let v: U32 = n + n")), "established", ""],
      [String(width.indexOf("let v: U32 = n;")), "inconclusive", "C017"],
    ],
  );
  // The product's hint is a guard the facts prove (a rule is not replayed,
  // so its product stays unshown), and a negative dividend divides as the
  // executor truncates.
  const factors = check(
    "type U8 = Nat in 0..255; type I8 = Int in -128..127; rule loose(a: U8, b: U8) -> U8 = a * b; flow bounded(a: U8, b: U8) -> U8 { if a <= 15 && b <= 15 { return a * b; } return a; } flow signed(a: I8) -> I8 { if a < 0 { return a / 2; } return a; }",
  ).report;
  assert.deepEqual(
    [
      factors.diagnostics.find((d) => d.code === "C017")?.message,
      factors.results
        .filter((r) => r.propertyId.includes("/range/"))
        .map((r) => r.outcome),
    ],
    [
      "The result of * is not shown to stay within U8's range 0..255. Add a guard, for example if a <= 15 && b <= 15.",
      ["inconclusive", "established", "established"],
    ],
  );
  // Running a ranged result or conversion that leaves its range fails
  // there, and that replay makes the obligation a counterexample (C016).
  const overflow = check(
    "type U8 = Nat in 0..255; flow add(a: U8, b: U8) -> U8 { return a + b; } flow convert(n: Nat) -> U8 { let v: U8 = n; return v; }",
  );
  const run = (flow, inputs) =>
    trialSchema.parse(tryFlow(overflow.ir, flow, inputs)).violation?.code;
  assert.deepEqual(
    [
      run("add", { a: "255", b: "1" }),
      run("add", { a: "254", b: "1" }),
      run("convert", { n: "256" }),
      overflow.report.results
        .filter((r) => r.propertyId.includes("add/range/"))
        .map((r) => [r.outcome, r.diagnostics.map((d) => d.code).join()]),
    ],
    ["range", undefined, "range", [["counterexample", "C016"]]],
  );
  // Only the second call can fail for a value in the element's range.
  const tickets = check(
    "type Ticket = Nat in 10..20; op valid(x: Nat) -> Unit requires x >= 10; op reserve(x: Nat) -> Unit requires x >= 15; flow f(xs: List<Ticket>) -> Unit { for x in xs { call valid(x); call reserve(x); } }",
  );
  const failures = examples(tickets);
  assert.equal(failures.length, 1);
  const ticket = BigInt(failures[0].inputs.xs[0]);
  assert.ok(ticket >= 10n && ticket < 15n);
  // A relation from a guard lapses in a later loop that reassigns its value.
  const looped = check(
    "flow f(x: Nat, m: Nat, n: Nat) -> Int { let mut i = n; let mut t = 0; while t < 2 bound 2 { i = i + 1; t = t + 1; } let mut total: Int = 0; if i < m { let mut k = 0; while k < 3 bound 3 { total = total + x / (m - i); i = i + 1; k = k + 1; } } return total; }",
  );
  assert.deepEqual(
    looped.report.results
      .filter((r) => r.analysisKind === "arithmetic")
      .map((r) => [r.outcome, r.diagnostics.map((d) => d.code).join()]),
    [["counterexample", "C010"]],
  );
  // List positions, checked the same way: a precondition or guard shows the
  // index or slice in range, an unconstrained one is C014, one outside the
  // list C013, and running it violates the index property. `>>` still closes
  // nested type arguments.
  const listed =
    'rule word(b: List<Nat>) -> Nat requires b.count >= 2 = (b[0] << 8) + (b[1] >> 0); rule tail(b: List<List<Nat>>) -> List<List<Nat>> requires b.count >= 1 = b[1..]; rule at(b: List<Nat>, i: Nat) -> Nat = b[i]; rule head(b: List<Nat>) -> Nat requires b.count > 1 = b[1]; rule lead(b: List<Nat>) -> Nat requires b.count > 1 = b[0]; flow near(b: List<Nat>, n: Nat) -> Nat { if n < b.count { return b[n]; } return 0; } flow two() -> Nat { let xs = [1, 2]; return xs[2]; } rule cut(s: String) -> String requires s.length >= 2 = s.slice(1, 2); flow clip() -> String { let s = "ab"; return s.slice(1, 3); } flow pick() -> Nat { let xs = [10, 20]; let ys = xs + [30]; let zs = ys[1..]; return xs[1] + ys[2] + zs[1]; } flow sub() -> String { let s = "abc"; return s.slice(1, 3); } flow sum(c: List<Nat>) -> Nat bound c <= 4 { let mut t = 0; for i in c.count { t = t + c[i]; } return t; } flow first(d: List<Nat>, n: Nat) -> Nat bound d <= 4 bound n <= 4 { if d.count < n { return 0; } let mut t = 0; for j in n { t = t + d[j]; } return t; } flow over(e: List<Nat>, n: Nat) -> Nat bound n <= 4 { let mut t = 0; for k in n { t = t + e[k]; } return t; } flow shrink() -> Nat { let mut w: List<Nat> = [0, 1]; let mut t = 0; for i in w.count { t = t + w[i]; w = []; } return t; } type Inner = { label: String }; type Outer = { inner: Inner }; flow deep(o: Outer) -> String requires o.inner.label.length >= 3 { return o.inner.label.slice(1, 3); }';
  const indexed = check(listed);
  assert.deepEqual(
    indexed.report.results
      .filter((r) => r.analysisKind === "index")
      .map((r) => [
        r.propertyId.split("/").at(-1),
        r.outcome,
        r.diagnostics.map((d) => d.code).join(),
      ]),
    [
      [String(listed.indexOf("b[0]")), "established", ""],
      [String(listed.indexOf("b[1]")), "established", ""],
      [String(listed.indexOf("b[1..]")), "established", ""],
      [String(listed.indexOf("b[i]")), "inconclusive", "C014"],
      [String(listed.lastIndexOf("b[1]")), "established", ""],
      [String(listed.lastIndexOf("b[0]")), "established", ""],
      [String(listed.indexOf("b[n]")), "established", ""],
      [String(listed.indexOf("xs[2]")), "counterexample", "C013"],
      // A String slice is checked the same way.
      [String(listed.indexOf("s.slice(1, 2)")), "established", ""],
      [String(listed.indexOf("s.slice(1, 3)")), "counterexample", "C013"],
      // A literal's size, and a join's or slice's of known sizes, is a fact.
      [String(listed.indexOf("ys[1..]")), "established", ""],
      [String(listed.indexOf("xs[1] +")), "established", ""],
      [String(listed.indexOf("ys[2]")), "established", ""],
      [String(listed.indexOf("zs[1]")), "established", ""],
      [String(listed.indexOf("s.slice(1, 3); } flow sum")), "established", ""],
      // A loop index is below its count, and below what a guard bounds the
      // count by; without a guard, an empty list is a replayed violation.
      [String(listed.indexOf("c[i]")), "established", ""],
      [String(listed.indexOf("d[j]")), "established", ""],
      [String(listed.indexOf("e[k]")), "counterexample", "C013"],
      // Not when the body replaces the list the count was taken from.
      [String(listed.indexOf("w[i]")), "counterexample", "C013"],
      // A slice through a record field reads that field's length.
      [String(listed.indexOf("o.inner.label.slice")), "established", ""],
    ],
  );
  // `head` and `lead` differ only by position: not copies of each other.
  assert.equal(
    indexed.report.results.some((r) =>
      r.diagnostics.some((d) => d.code === "D001"),
    ),
    false,
  );
  const outside = trialSchema.parse(tryFlow(indexed.ir, "two", {}));
  assert.equal(outside.completion, "violated");
  assert.equal(outside.violation.code, "index");
  // A frame `b[h..h + n]` is in range by a guard, a length checked against
  // what is left, a precondition over the sum, or a guard on a local holding
  // the sum, including a length a loop sums from Nat values; not without one.
  const framing =
    "flow cut(b: List<Nat>, h: Nat, n: Nat) -> List<Nat> { if b.count < h + n { return []; } return b[h..h + n]; } flow left(f: List<Nat>, h: Nat, n: Nat) -> List<Nat> { if n > f.count - h { return []; } return f[h..h + n]; } rule whole(g: List<Nat>, h: Nat, n: Nat) -> List<Nat> requires h + n <= g.count = g[h..h + n]; flow ends(m: List<Nat>, h: Nat, n: Nat) -> List<Nat> { let end = h + n; if end > m.count { return []; } return m[h..end]; } flow headed(p: List<Nat>, h: Nat) -> List<Nat> bound p <= 8 bound h <= 4 { if p.count < h { return []; } let mut n = 0; for i in h { n = n + p[i]; } let end = h + n; if end > p.count { return []; } return p[h..end]; } rule loose(k: List<Nat>, h: Nat, n: Nat) -> List<Nat> requires h <= k.count = k[h..h + n];";
  assert.deepEqual(
    check(framing)
      .report.results.filter((r) => r.analysisKind === "index")
      .map((r) => [r.outcome, r.diagnostics.map((d) => d.code).join()]),
    [
      ["established", ""],
      ["established", ""],
      ["established", ""],
      ["established", ""],
      ["established", ""],
      ["established", ""],
      ["inconclusive", "C014"],
    ],
  );
});
test("correlated source arguments are replayed while unsupported execution remains unresolved", () => {
  const correlated = reportOf(
    "op pair(a: Nat, b: Nat) -> Unit requires a == b; flow f(n: Nat) -> Unit { call pair(n, n + 1); return unit; }",
  );
  const result = correlated.results.find(
    (r) => r.analysisKind === "call-contract",
  );
  assert.equal(result.outcome, "counterexample");
  assert.equal(result.witnessValidation, "source_replayed");
  assert.equal(result.witnessOrDerivation.examples[0].sourceReplay, true);
  const unsupported = reportOf(
    'op consume(text: String) -> Unit requires text == "ok" effects(remote.Net); flow f(text: String) -> Unit { call consume(text); return unit; }',
  );
  assert.equal(
    unsupported.diagnostics.some(
      (d) => d.code === "C007" && /no concrete candidate/.test(d.message),
    ),
    true,
  );
});

// ---- contract-guard-continuations
function checked(body, inputs = "qty: Nat") {
  return analyseFile(file, () => {}, {
    buffers: {
      [file]: `op r(q: Nat) -> Unit requires q > 0 requires q <= 50; flow f(${inputs}) -> Unit { ${body} return unit; }`,
    },
  }).report;
}
for (const body of [
  "if qty > 50 { return unit; } if qty == 0 { return unit; } call r(qty);",
  "if qty == 0 { return unit; } if qty > 50 { return unit; } call r(qty);",
  "if qty == 0 { return unit; } else { if qty > 50 { return unit; } else { call r(qty); } }",
  "if qty > 50 { return unit; } else { if qty == 0 { return unit; } } call r(qty);",
  "if !(qty != 0) { return unit; } if 50 < qty { return unit; } call r(qty);",
  "if qty != 0 { if qty <= 50 { call r(qty); } }",
  "if qty == 0 { return unit; } if qty > 50 { return unit; } for i in 2 { call r(qty); }",
])
  test(
    "guard continuation proves only the surviving scalar range: " + body,
    () => {
      const report = checked(body);
      assert.deepEqual(
        report.diagnostics.filter((d) => ["C004", "C006"].includes(d.code)),
        [],
      );
      const calls = report.results.filter(
        (r) => r.analysisKind === "call-contract",
      );
      assert.ok(calls.length);
      assert.ok(calls.every((r) => r.outcome === "established"));
    },
  );
test("a one-sided guard removes only the excluded witness; two surviving branches join conservatively", () => {
  const one = checked("if qty > 50 { return unit; } call r(qty);");
  const candidates = one.results
    .filter((r) => r.analysisKind === "call-contract")
    .flatMap((r) => r.witnessOrDerivation?.examples ?? []);
  assert.deepEqual(
    candidates.map((c) => c.inputs),
    [{ qty: "0" }],
  );
  const joined = checked(
    "if flag { if qty == 0 { return unit; } } if qty > 50 { return unit; } call r(qty);",
    "qty: Nat, flag: Bool",
  );
  assert.ok(
    joined.diagnostics.some(
      (d) => d.code === "C004" && /qty.*0/.test(d.message),
    ),
  );
  assert.equal(
    joined.results.find((r) => r.analysisKind === "call-contract").outcome,
    "counterexample",
  );
});
test("bounds cannot silently introduce misspelt symbolic names", () => {
  const source = "flow f(n: Nat) -> Unit bound nn <= 5 { return unit; }";
  const report = analyseFile(file, () => {}, {
    buffers: { [file]: source },
  }).report;
  const error = report.diagnostics.find((d) => d.code === "N002");
  assert.ok(error);
  assert.equal(error.severity, "error");
  assert.match(error.message, /Bound nn names no parameter/);
});

// ---- contract-locations
test("pending preconditions identify real lines and columns after Unicode and CRLF", () => {
  for (const newline of ["\n", "\r\n"]) {
    const source = [
      "// A deliberately long first line so byte offsets cannot look like line numbers.",
      "// Welsh: pymtheg; symbol: 🔎",
      "op use(n: Nat) -> Unit requires n > 0 effects(remote.Net);",
      "",
      "flow caller(n: Nat) -> Unit effects(remote.Net) {",
      "  call use(n);",
      "  return unit;",
      "}",
    ].join(newline);
    const { report } = analyseFile(file, () => {}, {
      buffers: { [file]: source },
    });
    const result = report.results.find(
      (r) => r.analysisKind === "call-contract",
    );
    assert.equal(
      result.outstandingObligations[0],
      `Establish use precondition at ${file}:6:3`,
    );
    assert.equal(result.outcome, "inconclusive");
  }
});

// ---- contract-reachability
test("unvalidated reachability never turns a range-only violation into a complete counterexample", () => {
  for (const [params, guards, inputs] of [
    [
      "cents: Int",
      "if cents > 0 && cents < 100 { return unit; } if cents != 50 { return unit; }",
      { cents: "50" },
    ],
    [
      "cents: Int, label: String",
      'if label == "ok" { return unit; } if label != "ok" { return unit; }',
      { cents: "50", label: "ok" },
    ],
    [
      "cents: Int",
      "if cents > 0 && cents < 100 { return unit; } if cents != 50 { return unit; }",
      { cents: "0" },
    ],
  ]) {
    const run = check(
      `op charge(q: Int) -> Unit requires q >= 100; flow f(${params}) -> Unit { ${guards} call charge(50); return unit; }`,
    );
    assert.equal(tryFlow(run.ir, "f", inputs).completion, "complete");
    const call = run.report.results.find(
      (r) => r.analysisKind === "call-contract",
    );
    // A precise guard may eliminate the call entirely; otherwise it stays pending.
    if (call) {
      assert.equal(call.outcome, "inconclusive");
      assert.equal(call.completion, "unsupported");
      assert.equal(call.witnessValidation, "unvalidated");
      assert.ok(call.diagnostics.some((d) => d.code === "C009"));
    }
    assert.ok(!run.report.diagnostics.some((d) => d.code === "C004"));
  }
  const actual = check(
    "op charge(q: Int) -> Unit requires q >= 100; flow f() -> Unit { call charge(50); return unit; }",
  );
  assert.equal(tryFlow(actual.ir, "f", {}).completion, "violated");
  assert.ok(actual.report.diagnostics.some((d) => d.code === "C004"));
});

test("single-variable affine guards refine with signed integer rounding", () => {
  for (const [guard, rule] of [
    ["-d < -5000", "q <= 5000"],
    ["d - 5000 > 0", "q <= 5000"],
    ["2 * d > 10001", "q <= 5000"],
    ["-2 * d > -10001", "q >= 5001"],
    ["3 * d < -7", "q >= -2"],
    ["3 * d <= -7", "q >= -2"],
  ]) {
    const run = check(
      `op charge(q: Int) -> Unit requires ${rule}; flow f(d: Int) -> Unit { if ${guard} { return unit; } call charge(d); return unit; }`,
    );
    const call = run.report.results.find(
      (r) => r.analysisKind === "call-contract",
    );
    assert.equal(call?.outcome, "established", guard);
    for (const d of [-5001, -4, -3, -2, -1, 0, 5000, 5001, 5002])
      assert.equal(
        tryFlow(run.ir, "f", { d: String(d) }).completion,
        "complete",
        `${guard}: ${d}`,
      );
  }
});

test("assertion continuations and short-circuit expressions keep source reachability honest", () => {
  const blocked = check(
    'op charge(q: Int) -> Unit requires q >= 100; flow f(label: String) -> Unit { assert label == "ok"; assert label != "ok"; call charge(50); return unit; }',
  );
  assert.ok(!blocked.report.diagnostics.some((d) => d.code === "C004"));
  const pending = blocked.report.results.find(
    (r) => r.analysisKind === "call-contract",
  );
  if (pending) assert.equal(pending.outcome, "inconclusive");
  for (const expression of ["false && allowed(0)", "true || allowed(0)"]) {
    const run = check(
      `rule allowed(q: Int) -> Bool requires q >= 100 = true; flow f() -> Bool { return ${expression}; }`,
    );
    assert.equal(tryFlow(run.ir, "f", {}).completion, "complete");
    assert.ok(
      !run.report.results.some((r) => r.analysisKind === "call-contract"),
    );
  }
  const conditional = check(
    "rule allowed(q: Int) -> Bool requires q >= 100 = true; flow f(flag: Bool) -> Bool { return flag && allowed(0); }",
  );
  const call = conditional.report.results.find(
    (r) => r.analysisKind === "call-contract",
  );
  assert.equal(call.outcome, "inconclusive");
  assert.equal(call.witnessValidation, "unvalidated");
});

test("reachable bad calls remain errors after requirements, choices, loops and source calls", () => {
  for (const source of [
    "flow f(x: Int) -> Unit requires x > 0 { call r(-1); return unit; }",
    "flow f(b: Bool) -> Unit { if b { return unit; } call r(-1); return unit; }",
    "flow f(d: Int) -> Unit { if d > 3 { call r(-1); return unit; } call r(-1); return unit; }",
    "flow f(n: Nat) -> Unit bound n <= 3 { for i in n { let value = i; } call r(-1); return unit; }",
    "flow child() -> Unit { return unit; } flow f() -> Unit { call child(); call r(-1); return unit; }",
    'flow f(ids: Set<Nat>, prices: Map<String, Int>) -> Unit { if ids.has(37) { match prices.get("standard") { Some(price) => { call r(price); } None => {} } } }',
    "flow f(ids: Set<Int>, prices: Map<Nat, Int>) -> Unit { if ids.size > 0 && ids.has(37) { match prices.get(7) { Some(price) => { call r(price); } None => {} } } }",
    "flow f(prices: Map<Nat, Int>) -> Unit { let offer = prices.get(7); match offer { Some(p) => { if p > 100 { call r(50 - p); } } None => {} } }",
    "type Batch = { ids: Set<Int>, prices: Map<String, Int> }; flow f(b: Batch) -> Unit requires b.ids.size >= 2 requires b.prices.size == 2 { call r(-1); }",
    'flow f(prices: Map<String, Int>) -> Unit { match prices.get("low") { Some(a) => { match prices.get("high") { Some(b) => { call r(a - b); } None => {} } } None => {} } }',
  ]) {
    const run = check("op r(q: Int) -> Unit requires q >= 0; " + source);
    const replayed = run.report.results.filter(
      (r) => r.witnessValidation === "source_replayed",
    );
    assert.ok(replayed.length, source);
    for (const property of replayed) {
      assert.equal(property.outcome, "counterexample");
      assert.ok(
        property.diagnostics.some(
          (d) => d.code === "C004" && d.severity === "error",
        ),
      );
      for (const example of property.witnessOrDerivation.examples)
        assert.equal(
          tryFlow(run.ir, example.entry, example.inputs).completion,
          "violated",
        );
    }
  }
});

test("a failure earlier in the source cannot confirm a different later condition", () => {
  const run = check(
    "op r(q: Int) -> Unit requires q > 0 requires q < 5; flow f() -> Unit { call r(0); call r(-1); return unit; }",
  );
  const calls = run.report.results.filter(
    (r) => r.analysisKind === "call-contract",
  );
  assert.equal(calls[0].outcome, "counterexample");
  assert.equal(calls[1].outcome, "inconclusive");
  assert.equal(calls[1].witnessValidation, "unvalidated");
});

test("return guarantee failures are replayed without claiming an unreachable return", () => {
  for (const source of [
    "flow f(x: Int) -> Int requires x > 0 ensures result > 0 { return -1; }",
    "flow f(result: Nat) -> Nat requires result == 1 ensures result == 3 { return result + 1; }",
    "flow f(xs: List<Nat>) -> Nat requires xs.count >= 3 ensures result < 3 { return xs.count; }",
    "type Batch = { xs: List<Nat> }; flow f(b: Batch) -> Nat requires b.xs.count >= 1 ensures result < 1 { return b.xs.count; }",
    "flow f(s: String) -> Nat requires s.length >= 3 ensures result < 3 { return s.length; }",
    "type R = { n: Nat }; type Config = { limit: R, enabled: Bool }; flow f(c: Config) -> Nat requires c.enabled requires c.limit.n >= 17 ensures result < 17 { return c.limit.n; }",
    "flow f(b: Bool) -> Int ensures result > 0 { if b { return -1; } return 1; }",
    'flow f() -> String ensures result == "ok" { return "bad"; }',
  ]) {
    const run = check(source);
    const property = run.report.results.find(
      (r) => r.analysisKind === "contracts",
    );
    assert.equal(property.outcome, "counterexample", source);
    assert.equal(property.witnessValidation, "source_replayed", source);
    assert.ok(
      property.diagnostics.some(
        (d) => d.code === "C005" && d.severity === "error",
      ),
    );
    assert.deepEqual(property.outstandingObligations, []);
    for (const example of property.witnessOrDerivation.examples)
      assert.equal(
        tryFlow(run.ir, example.entry, example.inputs).completion,
        "violated",
      );
  }
  const impossible = check(
    'flow f(label: String) -> Int ensures result >= 0 { if label == "ok" { return 0; } if label != "ok" { return 0; } return -1; }',
  );
  assert.ok(!impossible.report.diagnostics.some((d) => d.code === "C005"));
});

// ---- contract-semantics
const cases = [
  [
    "cost quality",
    "op fetch() -> Unit cost remote_calls exact 1;",
    "op fetch() -> Unit cost remote_calls upper 1;",
    false,
  ],
  [
    "stability promise",
    "op fetch() -> Unit;",
    "op fetch() -> Unit stable;",
    false,
  ],
  [
    "atomicity promise",
    "op fetch() -> Unit;",
    "op fetch() -> Unit atomic;",
    false,
  ],
  [
    "resource transition",
    "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; }",
    "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; Closed -> Closed; }",
    false,
  ],
  [
    "precondition formatting",
    "op fetch(n: Nat) -> Unit requires n > 0;",
    "op fetch(n: Nat) -> Unit requires (n>0);",
    true,
  ],
  [
    "precondition comment",
    "op fetch(n: Nat) -> Unit requires n > 0;",
    "op fetch(n: Nat) -> Unit requires n // context\n > 0;",
    true,
  ],
  [
    "changed condition",
    "op fetch(n: Nat) -> Unit requires n > 0;",
    "op fetch(n: Nat) -> Unit requires n > 1;",
    false,
  ],
  [
    "string contents",
    'op fetch(s: String) -> Unit requires s == "two words";',
    'op fetch(s: String) -> Unit requires s == "two  words";',
    false,
  ],
  [
    "cost formatting",
    "op fetch(n: Nat) -> Unit cost remote_calls upper n + 1;",
    "op fetch(n: Nat) -> Unit cost remote_calls upper (n+1);",
    true,
  ],
];
for (const [name, before, after, matches] of cases)
  test(`contract semantic drift: ${name}`, () => {
    const root = mkdtempSync(join(tmpdir(), "pym-contract-semantic-"));
    try {
      const file = join(root, "design.pym");
      const make = (source) => {
        writeFileSync(file, source);
        const { ir, report } = analyseFile(file);
        assert.deepEqual(
          report.diagnostics.filter((d) => d.severity === "error"),
          [],
        );
        return contractManifest(contractDocument(ir));
      };
      const previous = make(before),
        current = make(after);
      const drift = compareContractManifests(previous, current);
      assert.equal(drift.matches, matches, JSON.stringify(drift));
      if (!matches) assert.equal(drift.changed.length, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
