// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import Ajv from "ajv";
import { analyseFile } from "../dist/analysis/index.js";
import { runBackend } from "../dist/backends/adapter.js";
import { json } from "../dist/shared/identity.js";
import { findingPresenter } from "../dist/reporting/explain.js";
import {
  firstOf,
  groupFindings,
  sameFinding,
  titlesOf,
} from "../dist/reporting/finding-list.js";
import { standing, standingWords } from "../dist/reporting/standing.js";
import { linesAround } from "../dist/shared/lines.js";
import { renderText } from "../dist/reporting/report.js";
import { parse } from "../dist/language/parser.js";
import { spawnSync } from "node:child_process";

// ---- explain
async function fixture(source, fn) {
  const root = await mkdtemp(join(tmpdir(), "pym-explain-"));
  try {
    const file = join(root, "main.pym");
    await writeFile(file, source);
    const { report } = analyseFile(file);
    await fn(report);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test("a wrong argument is explained with the call, expected interface and a decision to make", () =>
  fixture(
    "op save(n: Nat) -> Unit;\nflow main() -> Unit { call save(true); }",
    (report) => {
      const diagnostic = report.diagnostics.find((d) => d.code === "T002");
      assert.ok(diagnostic);
      const explanation = findingPresenter(report)(diagnostic);
      assert.equal(
        explanation.title,
        "Here a Nat is needed, and this is a Bool",
      );
      assert.match(explanation.message, /Expected Nat, got Bool/);
      assert.match(explanation.nextStep, /Give it a Nat/);
      assert.equal(explanation.location.line, 2);
      assert.ok(
        explanation.relatedLocations.some((s) => s.excerpt.includes("op save")),
      );
    },
  ));

test("common type notation mistakes explain the supported replacement", async () => {
  for (const [source, hint] of [
    ["op read(n: int) -> Unit;", /did you mean Int/],
    ["op read(n: String[]) -> Unit;", /List<String>/],
    ["type Status = | Ready | Done;", /without a leading/],
    ['type Status = "ready" | "done";', /Ready \| Done/],
    [
      "type Key = { id: Nat }; op read(n: Map<Key, Nat>) -> Unit;",
      /Map keys are String, Int, Nat or Bool/,
    ],
  ])
    await fixture(source, (report) => {
      assert.ok(report.diagnostics.length);
      assert.match(report.diagnostics[0].message, hint);
      assert.equal(report.diagnostics[0].span.file.endsWith("main.pym"), true);
      const text = renderText(report, {
        sources: [],
        diagnostics: [],
        measurements: {},
        id: "test",
      });
      assert.doesNotMatch(text, /counterexample/);
    });
});

test("empty loaded source has a real first location while absent source stays unlocated", () =>
  fixture("", (report) => {
    const finding = {
      code: "P002",
      severity: "error",
      message: "Expected a declaration",
      span: { file: report.snapshot.files[0].file, start: 0, end: 0 },
      related: [],
      path: [],
    };
    const present = findingPresenter(report);
    assert.equal(present(finding).location.line, 1);
    assert.equal(present(finding).location.column, 1);
    assert.equal(
      present({ ...finding, span: { ...finding.span, file: "/missing" } })
        .location.line,
      null,
    );
  }));
// Small designs and what is said of them: above all those of which a sentence
// that says more than the check knows would not be true.
const price = "op price() -> Unit stable;",
  priceOf = "op price(n: Nat) -> Unit stable;",
  wait = "op wait(d: Duration) -> Unit cost time upper d;",
  source = "interface Source { op read() -> Nat stable; }",
  file =
    "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; }";
const written = "price is asked for in two places in the same words";
const saidOf = [
  [
    "W001",
    "op price() -> Unit effects(remote.Prices) cost calls exact 1; flow quote(N: Nat) -> Unit bound N <= 200 effects(remote.Prices) { for i in N { for j in 3 { call price(); } } }",
    "price is asked for in a loop",
    "The check does not know whether its answers can differ.",
  ],
  // The same words, and not the same input.
  [
    "W001",
    `${priceOf} flow quote() -> Unit { let mut n = 1; call price(n); n = 2; call price(n); }`,
    written,
    "The check does not know whether its answers can differ.",
  ],
  // Only one of them is ever reached.
  [
    "W001",
    `${price} flow quote(ok: Bool) -> Unit { if ok { call price(); } else { call price(); } }`,
    written,
  ],
  // How often is not said: a round can end early, and a cancel can add some.
  [
    "W001",
    `${price} flow quote() -> Unit { for i in 2 { call price(); } for j in 5 { call price(); } }`,
    written,
  ],
  // What only looks alike to the check is not written the same.
  [
    "W001",
    'op show<T>(value: T) -> Unit stable; flow main() -> Unit { call show(1); call show("1"); call show("1"); }',
    "show is asked for in two places in the same words",
  ],
  [
    "W001",
    "op show(xs: List<Nat>) -> Unit stable; flow main(xs: List<Nat>) -> Unit requires xs.count > 1 { call show(xs[..1]); call show(xs[1..]); call show(xs[1..]); }",
    "show is asked for in two places in the same words",
  ],
  [
    "W001",
    `${price} flow quote(ok: Bool) -> Unit { for i in 3 { if ok { call price(); } } }`,
    "price is asked for in a loop",
  ],
  // It is given the same each time, which the check does not see.
  [
    "W001",
    `${priceOf} flow main() -> Unit { let key = 1; for i in 3 { call price(key); } }`,
    "price is asked for in a loop",
    "The check does not know whether its answers can differ.",
  ],
  [
    "W001",
    `${priceOf} flow main(key: Nat) -> Unit { for i in 3 { call price(key); } }`,
    "price is asked for in a loop",
    "It is given the same each time, and the design says that the same input always gets the same answer.",
  ],
  // What it is asked of counts as what it is given.
  [
    "W001",
    `${source} flow main(a: Source, b: Source) -> Nat { call a.read() as x; call b.read() as y; return x + y; }`,
    "",
  ],
  [
    "W001",
    `${source} flow main(a: Source) -> Nat { call a.read() as x; call a.read() as y; return x + y; }`,
    "Source.read is asked for in two places in the same words",
    "It is given the same each time, and the design says that the same input always gets the same answer.",
  ],
  [
    "W001",
    `${source} flow main(sources: List<Source>) -> Unit { for s in sources { call s.read() as x; } }`,
    "Source.read is asked for in a loop",
    "The check does not know whether its answers can differ.",
  ],
  // A variable that is called as its type is.
  [
    "W001",
    "interface reader { op read() -> Nat stable; } flow main(readers: List<reader>) -> Unit { for reader in readers { call reader.read() as x; } }",
    "reader.read is asked for in a loop",
    "The check does not know whether its answers can differ.",
  ],
  [
    "W001",
    `${source} flow main(a: Source, b: Source) -> Nat { let mut s = a; call s.read() as x; s = b; call s.read() as y; return x + y; }`,
    "Source.read is asked for in two places in the same words",
    "The check does not know whether its answers can differ.",
  ],
  [
    "B018",
    "op price() -> Unit effects(remote.Prices); flow quote() -> Unit effects(remote.Prices) { call price(); }",
    "quote cannot be tried out yet",
  ],
  // One way through it can be tried out.
  [
    "B018",
    `${file} flow main(ok: Bool) -> Unit effects(state.File) { own f: File; move f; assert ok; }`,
    "Where main comes to move, trying it out stops",
  ],
  // A list, a time and an answer as the design writes them.
  [
    "B010",
    "machine Queue { state waiting: List<Nat> in 0..7 max 3 = []; event come(n in 2) when waiting.count < 3 { waiting = waiting + [n]; } invariant present = 1 in waiting; }",
    "present can be broken: at the start, waiting is []",
  ],
  [
    "B010",
    "machine Wait { clock 5min; state delay: Duration in 0min..10min = 10min; state on: Bool = true; event stop when on { on = false; } invariant fresh = delay < 10min; }",
    "fresh can be broken: at the start, delay is 10min",
  ],
  [
    "B010",
    "machine Wait { clock 5min; timer since upto 10min; state on: Bool = true; event stop when on { on = false; } invariant soon = since <= 10min || !on; }",
    "soon can be broken: after clock tick, since is more than 10min and on is yes",
  ],
  [
    "B015",
    "machine Wait { state held: Bool = false; state sent: Bool = false; event take when !held { held = true; } event drop when held { held = false; } eventually freed after held = sent; }",
    "freed can be put off for ever",
    "The same 2 steps can come again and again without it.",
  ],
  [
    "B015",
    "machine Ends { state n: Nat in 0..2 = 0; state done: Bool = false; event up when n < 2 { n = n + 1; } eventually finished = done; }",
    "finished may never come",
    "After up nothing more can happen, and it has not come.",
  ],
  [
    "B016",
    "machine Both(k: Nat = 2) { state on[k]: Bool = true; event off when on[1] { on[1] = false; } event again when !on[1] { on[1] = true; } eventually back(i in k) after !on[i] = on[i]; }",
    "back(0) was never tried: what it waits for never came up",
  ],
  // It is closed on one way, which the check joins with the other.
  [
    "O004",
    `${file} flow keep(ok: Bool) -> Unit effects(state.File) { own f: File; if ok { transition f -> Closed; } return unit; }`,
    "f may still be Open",
    "f is a File: when keep gives back its result, it should be Closed or handed on. The check cannot be sure of that.",
  ],
  // What is left ends with the steps that have it, and not with the flow.
  [
    "O004",
    `${file} flow keep(ok: Bool) -> Unit effects(state.File) { if ok { own f: File; } }`,
    "f may still be Open",
    "f is a File: at the end of the steps in keep that have it, it should be Closed or handed on. The check cannot be sure of that.",
  ],
  [
    "O004",
    "resource Order { states Open, Sent; initial Open; terminal Sent; Open -> Sent; } flow keep() -> Unit effects(state.Order) { own o: Order; return unit; }",
    "o may still be Open",
    "o is an Order: when keep gives back its result, it should be Sent or handed on. The check cannot be sure of that.",
  ],
  [
    "K002",
    "op read() -> Unit cost calls exact 1; flow main() -> Unit budget calls <= 2 { for i in 3 { call read(); } }",
    "main may need more than the 2 calls it is allowed",
    "The check counts up to 3, which is more than 2.",
  ],
  // What is handed on in the arm for Ok is no error.
  [
    "O004",
    `${file} type E = Failed; op look() -> Result<Unit, E>; flow main() -> Result<Unit, E> effects(state.File) { own f: File; call look() as r; match r { Ok(v) => { propagate r; } Failed => { transition f -> Closed; propagate r; } } }`,
    "f may still be Open",
    "f is a File: when main gives back r, it should be Closed or handed on. The check cannot be sure of that.",
  ],
  [
    "O004",
    `${file} type E = Failed; op open() -> Result<File, E> creates result; flow main() -> Unit effects(state.File) { call open() as r; return unit; }`,
    "The File in r may still be Open",
    "r can hold a File: when main gives back its result, it should be Closed or handed on. The check cannot be sure of that.",
  ],
  // A list has no state of its own: what is in it has.
  [
    "O004",
    `${file} op open() -> List<File> creates result; flow main() -> Unit effects(state.File) { call open(); return unit; }`,
    "What open gives back is not kept",
    "It has no name here, and so no step can bring each File in it to Closed.",
  ],
  // There is one at most.
  [
    "O004",
    `${file} flow main(take files: List<File>) -> Unit bound files <= 1 effects(state.File) { return unit; }`,
    "A File in files may still be Open",
    "Each File in files should be Closed or handed on when main gives back its result. The check cannot be sure of that.",
  ],
  // How often is a number, and only what is waited is a time.
  [
    "K002",
    `${wait} flow main(d: Duration) -> Unit requires d <= 10ms budget time <= 3ms { call wait(d); call wait(d); }`,
    "main may take longer than the 3ms it is allowed",
    "The check counts 2 * d. With d = 10ms it is 20ms.",
  ],
  [
    "K002",
    `${wait} flow main(d: Duration) -> Unit requires d <= 10ms budget time <= d + d { call wait(d); call wait(d); call wait(d); }`,
    "main may take longer than the 2 * d it is allowed",
    "The check counts 3 * d. With d = 10ms it is 30ms, and 20ms is allowed.",
  ],
  [
    "K002",
    "op rest() -> Unit cost time exact 2ms; flow main(n: Nat) -> Unit bound n <= 5 budget time <= 4ms { for i in n { call rest(); } }",
    "main may take longer than the 4ms it is allowed",
    "The check counts 2ms * n. With n = 5 it is 10ms.",
  ],
  ["U001", 'flow main() -> Unit { unknown ""; }', "Still to decide"],
  // The name as it is written, and one that is close, if there is one.
  [
    "N002",
    "op price() -> Unit stable; flow quote() -> Unit { call prcie(); }",
    "prcie is not declared here. price is",
    "Nothing that can be used here is called prcie.",
  ],
  [
    "N002",
    "op price() -> Unit stable; flow quote() -> Unit { call warehouse(); }",
    "warehouse is not declared here",
    "Nothing that can be used here is called warehouse.",
  ],
  // Two that are close: none is told, and nothing is said of it.
  [
    "N002",
    "op save() -> Unit; op safe() -> Unit; flow main() -> Unit { call sale(); }",
    "sale is not declared here",
    "Nothing that can be used here is called sale.",
  ],
  // Only what can be called would do.
  [
    "N002",
    "type Price = Nat in 0..5; flow main() -> Unit { call Prcie(); }",
    "Prcie is not declared here",
  ],
  [
    "N002",
    "type Flag = Done | Error(Nat); flow main() -> Flag { return Error; }",
    "Error needs a value here: Error(…)",
    "Each Error holds a Nat.",
  ],
  [
    "E002",
    "op price() -> Unit effects(remote.Prices); flow quote() -> Unit { call price(); }",
    "quote uses remote.Prices and does not say so",
    "It has that from price. Whoever calls it relies on what its effects say.",
  ],
  // A rule cannot make a step of it.
  [
    "E001",
    "op price() -> Nat effects(remote.Prices); rule charge() -> Nat = price();",
    "charge is a rule, and calls price",
    "price is an operation. A rule can only call rules.",
  ],
  // It says so, and may not have one.
  [
    "E002",
    "op price() -> Nat effects(remote.Prices); rule charge() -> Nat effects(remote.Prices) = price();",
    "charge is a rule, and uses remote.Prices",
    "It has that from price. A rule has no effects.",
  ],
  // What it calls has something wrong in it: no number is told for that.
  [
    "K006",
    "op read() -> Unit cost calls exact 1; flow main() -> Unit budget calls <= 2 { assert 1; call read(); }",
    "The check cannot hold main to 2 calls",
    "Something that main does cannot be counted.",
  ],
  // Its type says how large it can be.
  [
    "K006",
    "type Count = Nat in 0..7; op read() -> Unit cost calls exact 1; flow main(n: Count) -> Unit budget calls <= 2 { for i in n { call read(); } }",
    "The check cannot hold main to 2 calls",
    "It counts n, and does not take for a bound what a type says.",
  ],
  // A sound design in which a bound is missing.
  [
    "K006",
    "op read() -> Unit cost calls exact 1; flow main(n: Nat) -> Unit budget calls <= 2 { for i in n { call read(); } }",
    "Nothing says how large n can be, so the check cannot hold main to 2 calls",
    "How much it does depends on n.",
  ],
  [
    "K006",
    "op read() -> Unit cost calls exact 3; flow main(n: Nat) -> Unit budget calls <= 2 { for i in n { call read(); } }",
    "Nothing says how large n can be, so the check cannot hold main to 2 calls",
    "It counts 3 * n, and nothing says how large that can be.",
  ],
  // Somebody pressed Verify: what keeps it from being tried, and what makes
  // that so.
  [
    "B001",
    "op read() -> Unit; flow main(N: Nat) -> Unit bound N <= 200 { for i in N { for j in N { call read(); } } }",
    "main is too large to be tried out",
    "It can be in more than 5,000 states, and the check goes through all of them or none. N alone has 201 values to try. What the check found without trying it out holds all the same.",
  ],
  [
    "B001",
    "op read() -> Unit; flow main(a: Nat, b: Nat, c: Nat) -> Unit bound a <= 9 bound b <= 29 bound c <= 99 { call read(); }",
    "main has too many inputs to be tried out",
    "There are more than 10,000 ways to put them together. c alone has 100 values to try. What the check found without trying it out holds all the same.",
  ],
  // Not its inputs: it has none.
  [
    "B001",
    "type Ticket = Nat in 0..100; type Pair = { a: Ticket, b: Ticket }; op get() -> Pair; flow main() -> Unit { call get() as pair; assert true; }",
    "main is too large to be tried out",
    "The check would have to put together more than 10,000 different things for what get gives back, before it looks at any condition. What the check found without trying it out holds all the same.",
  ],
  [
    "B001",
    "op read() -> Unit; flow main() -> Unit { for i in 100 { for j in 100 { call read(); } } }",
    "main is too large to be tried out",
    "It can be in more than 5,000 states, and the check goes through all of them or none. What the check found without trying it out holds all the same.",
  ],
  [
    "B001",
    "op price() -> Unit effects(remote.Prices); flow main() -> Unit effects(remote.Prices) { call price(); }",
    "main cannot be tried out yet",
  ],
  [
    "B001",
    'flow main() -> Unit { unknown "what then?"; }',
    "main cannot be tried out before it is settled",
    "Something it is made of is wrong, or still to decide.",
  ],
  // Both never come to their most in one run: that is no example.
  [
    "K006",
    "op read() -> Unit cost calls exact 1; flow main(n: Nat, m: Nat) -> Unit bound n <= 5 bound m <= 9 requires n + m <= 9 budget calls <= 10 { for i in n { call read(); } for j in m { call read(); } }",
    "The check cannot hold main to 10 calls",
    "It counts n + m. The check cannot tell whether that stays within 10 for all inputs that main allows.",
  ],
  // One is taken off where there is one, which the check sees, and then two.
  [
    "T002",
    "op save(n: Nat) -> Unit; flow main(n: Nat) -> Unit { if n > 0 { call save(n - 1); call save(n - 2); } }",
    "Here a Nat is needed, and a subtraction gives an Int",
    "A Nat is a whole number that is never below zero. A subtraction can go below zero, and the check cannot be sure that this one never does.",
  ],
  [
    "N001",
    "type Answer = Yes | No; flow main() -> Unit { let Yes = 1; }",
    "Yes is what an Answer can be",
  ],
  [
    "T002",
    "type Small = Nat in 0..7; op save(n: Small) -> Unit; flow main() -> Unit { call save(9); }",
    "9 is no Small: that goes from 0 to 7",
  ],
  [
    "U001",
    'flow main(ok: Bool) -> Unit { if ok { unknown "what then?"; } }',
    "Still to decide: what then?",
  ],
];
test("what a finding is about is said as far as the check knows it", async () => {
  const valid = new Ajv().compile(
    JSON.parse(await readFile("docs/report.schema.json", "utf8")),
  );
  const root = await mkdtemp(join(tmpdir(), "pym-said-"));
  try {
    const path = join(root, "main.pym"),
      told = [];
    for (const [code, source, , why] of saidOf) {
      await writeFile(path, source);
      const { report, ir } = analyseFile(path);
      const [entry] = ir.declarations.filter(
        (d) => d.kind === "machine" || (code === "B001" && d.name === "main"),
      );
      if (entry) {
        const found = await runBackend(
          ir,
          {
            entry: entry.name,
            seed: "1",
            maxSteps: 9,
            maxSamples: 9,
            scopeFile: null,
          },
          new AbortController().signal,
        );
        report.results.push(...found);
        report.diagnostics.push(...found.flatMap((r) => r.diagnostics));
      }
      const present = findingPresenter(report),
        said = report.diagnostics
          .filter((one) => one.code === code)
          .map((one) => present(one));
      told.push([
        code,
        source,
        said.map((one) => one.title).join(),
        ...(why ? [said[0]?.why] : []),
      ]);
      const sent = JSON.parse(json(report));
      assert.equal(valid(sent), true, JSON.stringify(valid.errors));
      const some = sent.diagnostics.find((one) => one.about);
      if (some) some.about = { kind: "broken-rule" };
      assert.equal(valid(sent), !some);
      // The report keeps the states as they were tried: two steps of 5min.
      const [state] =
        report.results.find((r) => r.outcome === "counterexample")
          ?.witnessOrDerivation?.states ?? [];
      if (state?.values.delay) assert.equal(state.values.delay, 2n);
    }
    assert.deepEqual(told, saidOf);
    // Several files: the import as it has to be written from here; and what
    // was read of a caller that is not whole counts.
    const put = async (name, text) => {
      await writeFile(join(root, name), text);
      return join(root, name);
    };
    const saysOf = (code, file, options) => {
      const { report } = analyseFile(file, () => {}, { root, ...options });
      const present = findingPresenter(report);
      return report.diagnostics
        .filter((one) => one.code === code)
        .map((one) => present(one));
    };
    await mkdir(join(root, "lib"));
    await put("lib/prices.pym", "op price() -> Unit;");
    await put("main.pym", "flow main() -> Unit { call price(); }");
    assert.match(
      saysOf("N002", path, { projectWide: true })[0].nextStep,
      /or import lib\/prices\.pym, which has one\.$/,
    );
    // One that has this file among its own imports cannot be imported.
    await put("lib/prices.pym", 'import "../main.pym"; op price() -> Unit;');
    assert.match(
      saysOf("N002", path, { projectWide: true })[0].nextStep,
      /or import the file that has it\.$/,
    );
    // Nor one that has something else by that name, or where two have it.
    for (const [others, main] of [
      ["op price() -> Nat;", "rule main() -> Nat = price();"],
      [
        "type File = Nat in 0..2;",
        "flow main() -> Unit { own f: File; return unit; }",
      ],
      ["op price() -> Unit;", "flow main() -> Unit { call price(); }"],
    ]) {
      await put("lib/prices.pym", others);
      await put(
        "lib/more.pym",
        main.includes("call") ? others : "op more() -> Unit;",
      );
      await put("main.pym", main);
      assert.match(
        saysOf("N002", path, { projectWide: true })[0].nextStep,
        /or import the file that has it\.$/,
        main,
      );
    }
    const sub = await put("sub.pym", "op sub(x: Nat) -> Unit;");
    await put(
      "caller.pym",
      'import "sub.pym";\nflow use() -> Unit { call sub(true); }\nflow unfinished(\n',
    );
    // Of another only the import was read: it uses this all the same.
    await put("late.pym", 'import "sub.pym";\nflow late(\n');
    assert.deepEqual(
      saysOf("L003", sub, { related: true }).map(({ title }) => title),
      [
        "caller.pym could not be read whole",
        "late.pym could not be read whole",
      ],
    );
    const [part] = saysOf("L003", sub, { related: true });
    assert.deepEqual(
      [part.title, part.why],
      [
        "caller.pym could not be read whole",
        "What is in the rest of it that uses this is not known.",
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("what may follow from a fault in the same file is not counted with the others", () => {
  const read = "op read() -> Unit cost calls exact 1; ";
  for (const [source, follows, faults, looks] of [
    [
      read + "flow main(n: Nat) -> Unit budget calls <= 2 { call raed(); }",
      [true],
      1,
      0,
    ],
    // The fault is in what it calls.
    [
      read +
        "flow inner() -> Unit { call raed(); } flow main() -> Unit budget calls <= 2 { call inner(); }",
      [true],
      1,
      0,
    ],
    // The fault is in another file: here nobody would see it otherwise.
    [
      'import "second.pym"; flow main() -> Unit budget calls <= 2 { call inner(); }',
      [true],
      1,
      1,
    ],
    // Beside a fault that it does not rest on it stands by itself.
    [
      read +
        "flow other() -> Unit { call raed(); } flow main(n: Nat) -> Unit budget calls <= 2 { for i in n { call read(); } }",
      [undefined],
      1,
      2,
    ],
  ]) {
    const { report } = analyseFile("first.pym", () => {}, {
      buffers: {
        [resolve("first.pym")]: source,
        [resolve("second.pym")]: read + "flow inner() -> Unit { call raed(); }",
      },
    });
    assert.deepEqual(
      report.diagnostics.filter((d) => d.code === "K006").map((d) => d.follows),
      follows,
      source,
    );
    const stands = standing(report, [], titlesOf(report));
    assert.deepEqual([stands.faults, stands.looks], [faults, looks], source);
  }
});
test("a text that cannot be read costs the part the mistake is in, and nothing else in the file is proven", () => {
  const before =
      "op price() -> Unit cost calls exact 1;\n\nflow first() -> Unit budget calls <= 2 {\n  call price();\n}\n",
    last = "flow last() -> Unit budget calls <= 2 {\n  call price();\n}\n",
    open = "flow quote(N: Nat) -> Unit bound N <= 200\n",
    loop = "  for i in N { call price(); }\n";
  for (const [source, lines, why, read] of [
    [
      before + open + loop + "}\n" + last,
      "6 to 8",
      "a “{” is missing before “for”, in line 7",
      "price,first,last",
    ],
    [
      before + last + open + loop + "}\n",
      "9 to 11",
      "a “{” is missing before “for”, in line 10",
      "price,first,last",
    ],
    [
      before + last + open + "{\n" + loop,
      "9 to 11",
      "a “}” is missing at the end, in line 11",
      "price,first,last",
    ],
    // It costs the part the end is missing in, and not the next one as well.
    [
      before + open + "{\n" + loop + last,
      "6 to 8",
      "Expected statement, found 'flow', in line 9",
      "price,first,last",
    ],
    // A word that begins a part stands in it: two parts that are one.
    [
      before + open + loop.replace("i in", "type in") + "}\n" + last,
      "6 to 8",
      "a “{” is missing before “for”, in line 7",
      "price,first,last",
    ],
  ]) {
    const parsed = parse("first.pym", source);
    assert.equal(parsed.declarations.map((d) => d.name).join(), read);
    const { report } = analyseFile("first.pym", () => {}, {
      buffers: { [resolve("first.pym")]: source },
    });
    const [[lost, , reason]] = standingWords(standing(report)).found;
    assert.deepEqual(
      [lost.text, reason.text],
      [`Lines ${lines} cannot be read`, why],
      source,
    );
    assert.ok(report.results.length);
    assert.ok(report.results.every((r) => r.outcome !== "established"));
  }
  // A string that never ends takes all that follows, and what was read before
  // it is the rest; where nothing was, there is none.
  const wide = 'flow quote() -> String {\n  return "a;\n}\n';
  for (const [source, said] of [
    [
      'import "a.pym;\n' + last,
      "Lines 1 to 4 cannot be read, and were not checked: Invalid string, in line 1",
    ],
    [
      before + wide + last,
      "Lines 6 to 11 cannot be read, and were not checked: Invalid string, in line 7. The rest of the file was checked, but nothing in it counts as proven until this is put right",
    ],
    // As one types: the end of the text is told as any other word.
    [
      "import",
      "Line 1 cannot be read, and was not checked: Expected quoted string, in line 1",
    ],
  ]) {
    const { report } = analyseFile("first.pym", () => {}, {
      buffers: { [resolve("first.pym")]: source },
    });
    assert.equal(
      standingWords(standing(report))
        .found.map((one) => one.map((p) => p.text).join(""))
        .join(". "),
      said,
    );
  }
  // Two parts with a sound one between: neither is said to be checked.
  const { report } = analyseFile("first.pym", () => {}, {
    buffers: {
      [resolve("first.pym")]:
        before + open + loop + "}\n" + last + open + loop + "}\n",
    },
  });
  assert.equal(
    standingWords(standing(report))
      .found.map((one) => one.map((p) => p.text).join(""))
      .join(". "),
    "Two parts of the file cannot be read, and were not checked. The first is lines 6 to 8: a “{” is missing before “for”, in line 7. The rest was checked, but nothing in it counts as proven until this is put right",
  );
});
test("budget guidance does not present a conservative work bound as measured runtime", () =>
  fixture(
    "op read() -> Unit cost calls exact 1; flow main(N: Nat) -> Unit bound N <= 5 budget calls <= 2 { for i in N { call read(); } }",
    (report) => {
      const diagnostic = report.diagnostics.find((d) => d.code === "K002");
      assert.ok(diagnostic);
      const explanation = findingPresenter(report)(diagnostic);
      assert.equal(
        explanation.title,
        "main may need more than the 2 calls it is allowed",
      );
      assert.match(explanation.why, /^The check counts N\. /);
      assert.doesNotMatch(explanation.why, /measured|milliseconds/);
    },
  ));
test("missing decisions remain unresolved in the explanation", () =>
  fixture(
    'flow main() -> Unit { unknown "what happens on failure?"; }',
    (report) => {
      const diagnostic = report.diagnostics.find((d) => d.code === "U001");
      const explanation = findingPresenter(report)(diagnostic);
      assert.equal(
        explanation.title,
        "Still to decide: what happens on failure?",
      );
      assert.match(explanation.why, /cannot prove what rests on it/);
      assert.match(explanation.evidenceNote, /incomplete/);
    },
  ));

test("arity, unreachable statements and absent work metrics have distinct actionable guidance", () =>
  fixture(
    "op f(n: Nat) -> Unit; flow main() -> Unit budget reads <= 2 { call f(); return unit; call f(1); }",
    (report) => {
      const present = findingPresenter(report);
      assert.match(
        present(report.diagnostics.find((d) => d.code === "T004")).nextStep,
        /number of arguments/,
      );
      assert.match(
        present(report.diagnostics.find((d) => d.code === "C001")).why,
        /earlier return/,
      );
      assert.match(
        present(report.diagnostics.find((d) => d.code === "K004")).why,
        /limit alone/,
      );
    },
  ));

test("direct lifecycle effects name the missing declaration without inventing a call", () =>
  fixture(
    "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; } flow main() -> Unit { own f: File; transition f -> Closed; }",
    (report) => {
      const diagnostic = report.diagnostics.find((d) => d.code === "E002");
      assert.ok(diagnostic);
      const explanation = findingPresenter(report)(diagnostic);
      assert.match(
        explanation.nextStep,
        /Add state.File to effects\(\.\.\.\) of main/,
      );
      assert.doesNotMatch(explanation.why, /indirect call/);
    },
  ));

test("a unique misspelt declaration gets a bounded hint, not implicit resolution", () =>
  fixture(
    "rule eligible(age: Nat) -> Bool = age >= 18; flow main(age: Nat) -> Bool { return eligble(age); }",
    (report) => {
      assert.match(
        report.diagnostics.find((d) => d.code === "N002").message,
        /did you mean eligible/,
      );
      assert.ok(report.results.some((r) => r.completion === "incomplete"));
    },
  ));

test("an operation in an expression gets call syntax guidance rather than an unrelated effect-declaration fix", () =>
  fixture(
    "op charge(order: Nat) -> Bool effects(remote.Payments); flow pay(order: Nat) -> Bool { let r = charge(order); return r; }",
    (report) => {
      const finding = report.diagnostics.find((d) => d.code === "E001");
      assert.match(
        finding.message,
        /^Only rules can be called inside an expression; charge is an operation\./,
      );
      const explanation = findingPresenter(report)(finding);
      assert.equal(explanation.title, "charge is called inside an expression");
      assert.match(explanation.nextStep, /call charge\(order\) as result;/);
      assert.doesNotMatch(explanation.nextStep, /Declare the effect/);
      const missing = report.diagnostics.find((d) => d.code === "E002");
      assert.ok(missing);
      assert.match(
        findingPresenter(report)(missing).nextStep,
        /remote.Payments/,
      );
    },
  ));

test("newcomer syntax errors give an actionable first correction without false spelling advice", async () => {
  for (const [source, hint] of [
    [
      "type T = { a?: Nat };",
      /Optional fields use the built-in Option<T>.*Option<Nat>/,
    ],
    [
      "flow f(a?: Nat) -> Bool { return true; }",
      /Optional inputs use the built-in Option<T>.*Option<Nat>/,
    ],
    [
      "flow f() -> Unit { let x = 1; x = 2; }",
      /x is not mutable; declare it with let mut x/,
    ],
    [
      "flow f(n: Nat) -> Bool { await g(n); return true; }",
      /call.*finite.*event/i,
    ],
    [
      "op g(n: Nat) -> Bool; flow f(n: Nat) -> Bool { let r = g(n); return r; }",
      /call g\(n\) as result;/,
    ],
  ])
    await fixture(source, (report) => {
      assert.match(report.diagnostics[0].message, hint);
      if (source.includes("?:")) assert.equal(report.diagnostics.length, 1);
    });
  await fixture(
    "type T = { a: Nat }\nflow f(x: T) -> Bool { return x.a > 0; }",
    (report) => {
      assert.match(report.diagnostics[0].message, /Expected ';'/);
      const unresolved = report.diagnostics.find((d) => d.code === "N002");
      assert.match(unresolved.message, /syntax error/);
      assert.doesNotMatch(unresolved.message, /did you mean f/);
      assert.ok(unresolved.related.length);
    },
  );
});

test("ordinary repeated work is information; a stable hoisting opportunity remains a warning", async () => {
  for (const [stable, severity] of [
    ["", "info"],
    ["stable", "warning"],
  ])
    await fixture(
      `op read() -> Unit effects(remote.Store) ${stable}; flow f(N: Nat) -> Unit effects(remote.Store) bound N <= 3 { for i in N { call read(); } }`,
      (report) => {
        assert.equal(
          report.diagnostics.find((d) => d.code === "W001").severity,
          severity,
        );
        assert.ok(
          report.results.some((r) => r.analysisKind === "repeated-work"),
        );
      },
    );
});

test("cancellation cleanup explains an already-closed path without assuming a real close is repeatable", () =>
  fixture(
    "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; } flow process(take file: File) -> Unit effects(state.File) { transition file -> Closed; return unit; } on cancel { transition file -> Closed; }",
    (report) => {
      const diagnostic = report.diagnostics.find((d) => d.code === "R002");
      assert.match(diagnostic.message, /during cancellation cleanup/);
      const explanation = findingPresenter(report)(diagnostic);
      assert.match(explanation.why, /already completed cleanup/);
      assert.match(explanation.nextStep, /Closed -> Closed/);
      assert.match(explanation.nextStep, /If cleanup can safely do nothing/);
      assert.ok(explanation.relatedLocations.length);
    },
  ));

// ---- newcomer-syntax
const cases = [
  [
    "await expression",
    "op g(n: Nat) -> Bool; flow f(n: Nat) -> Bool { let r = await g(n); return r; }",
    /call g\(.*as result/i,
  ],
  [
    "bare component call",
    "op g(n: Nat) -> Unit; flow f(n: Nat) -> Unit { g(n); }",
    /call g\(/i,
  ],
  [
    "optional result",
    "flow f() -> Nat? { return 1; }",
    /built-in Option<Nat> \(Some\(value\) or None\)/,
  ],
];
for (const [name, source, hint] of cases)
  test(`newcomer ${name} keeps a source-spanned actionable explanation`, () => {
    const parsed = parse("first.pym", source);
    assert.ok(parsed.diagnostics.length > 0);
    assert.match(parsed.diagnostics.map((d) => d.message).join("\n"), hint);
    assert.ok(
      parsed.diagnostics.every(
        (d) => d.span.start >= 0 && d.span.end <= source.length,
      ),
    );
  });
test("an ordinary identifier named await remains valid in an expression", () => {
  assert.deepEqual(
    parse(
      "valid.pym",
      "rule await(input: Nat) -> Nat = input; rule invoke() -> Nat = await(1);",
    ).diagnostics,
    [],
  );
});

test("missing semicolons point at the insertion, including before comments and EOF", () => {
  for (const [before, after] of [
    ["flow f(n: Nat) -> Nat { let r = n", "\n return r; }"],
    ["flow f(n: Nat) -> Nat { return n", " }"],
    ["type T = { n: Nat }", " // keep this note\nflow g() -> Unit {}"],
    ["op g() -> Unit", "\n"],
    ['rule s() -> String = "hello 🌍"', "\r\n// note\r\nflow g() -> Unit {}"],
  ]) {
    const source = before + after;
    const parsed = parse("first.pym", source);
    const diagnostic = parsed.diagnostics[0];
    assert.equal(diagnostic.code, "P002");
    assert.match(diagnostic.message, /Expected ';'.*Add ';'/);
    assert.deepEqual(diagnostic.span, {
      file: "first.pym",
      start: before.length,
      end: before.length,
    });
    assert.deepEqual(parse("first.pym", before + ";" + after).diagnostics, []);
    if (after.includes("flow g"))
      assert.ok(parsed.declarations.some((d) => d.name === "g"));
  }
});

test("an ambiguous token does not get a speculative semicolon insertion", () => {
  const source = "flow f(n: Nat) -> Nat { let r = n as result; return r; }";
  const diagnostic = parse("first.pym", source).diagnostics[0];
  assert.match(diagnostic.message, /Expected ';', found 'as'/);
  assert.equal(source.slice(diagnostic.span.start, diagnostic.span.end), "as");
});

test("CLI missing-semicolon guidance preserves invalid source and incomplete evidence", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-semicolon-"));
  try {
    const file = join(root, "first.pym");
    const before = "flow f(n: Nat) -> Nat { let r = n";
    const after = "\n return r; }\nflow valid() -> Unit {}\n";
    await writeFile(file, before + after);
    const broken = analyseFile(file).report;
    assert.ok(broken.results.some((r) => r.completion === "incomplete"));
    const run = spawnSync(
      process.execPath,
      ["dist/cli/main.js", "check", file],
      {
        encoding: "utf8",
      },
    );
    assert.ifError(run.error);
    assert.equal(run.status, 1);
    assert.ok(
      run.stdout.includes(`first.pym:1:${before.length + 1} error P002`),
    );
    assert.match(run.stdout, /Add ';' at the highlighted position/);
    assert.equal(await readFile(file, "utf8"), before + after);
    await writeFile(file, before + ";" + after);
    const corrected = analyseFile(file).report;
    assert.deepEqual(corrected.diagnostics, []);
    assert.ok(corrected.results.every((r) => r.completion !== "incomplete"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ---- finding-list
test("the same title is said once, faults first, and an open finding is found again after an edit", () => {
  // One rule of each kind: "N" a fault, "W" worth a look, told by its words.
  const listOf = (source, ...found) => {
    const explain = findingPresenter({
      results: [],
      snapshot: { files: [{ file: "a.pym", text: source }] },
    });
    let from = 0;
    return groupFindings(
      found.map(([code, words, message = `${code} here`]) => {
        const start = source.indexOf(words, from);
        from = start + 1;
        return {
          code,
          message,
          severity: code === "W" ? "warning" : "error",
          span: { file: "a.pym", start, end: start + words.length },
          related: [],
          path: [],
        };
      }),
      explain,
      () => source,
    );
  };
  const before = listOf(
    "one bad\ntwo bad bad\nsix",
    ["W", "one"],
    ["N", "bad"],
    ["N", "bad"],
    ["N", "bad"],
    ["N", "six", "another"],
  );
  assert.deepEqual(
    before.map(({ title, isFault, places }) => [
      title,
      isFault,
      places.map((p) => `${p.line}:${p.column}${p.isShared ? "!" : ""}`),
    ]),
    [
      ["N here", true, ["1:5", "2:5!", "2:9!"]],
      ["another", true, ["3:1"]],
      ["W here", false, ["1:1"]],
    ],
  );
  const [first, second, third] = before[0].places;
  assert.equal(
    new Set(before.flatMap((g) => g.places.map((p) => p.name))).size,
    5,
  );
  const bad = (n) => Array(n).fill(["N", "bad"]);
  const at = (place, source, n, from = before) => {
    const after = listOf(source, ...bad(n));
    const name = sameFinding(place.name, from, after);
    const now = after.flatMap((g) => g.places).find((p) => p.name === name);
    return now ? `${now.line}:${now.column}` : null;
  };
  // Two alike on lines alike: only where they stand tells them apart.
  const twins = "a bad;\nx\na bad;\ny";
  const pair = listOf(twins, ...bad(2));
  const [upper, lower] = pair[0].places;
  for (const [what, place, source, n, expected] of [
    ["a note on its line", lower, "a bad; // n\nx\na bad; // n\ny", 2, "3:3"],
    ["on the lower alone", lower, "a bad;\nx\na bad; // n\ny", 2, "3:3"],
    ["the upper stays that", upper, "a bad;\nx\na bad; // n\ny", 2, "1:3"],
    ["the lower is mended", lower, "a bad;\nx\na;\ny", 1, null],
    ["the upper is mended", lower, "a;\nx\na bad;\ny", 1, "3:3"],
    ["mended, and one above", lower, "z\na bad;\nx\na;\ny!", 1, null],
    ["mended, and one below", upper, "a;\nx\na bad;\ny bad", 2, null],
  ])
    assert.equal(at(place, source, n, pair), expected, what);
  for (const [what, place, source, n, expected] of [
    ["lines put above", second, "\n\none bad\ntwo bad bad", 3, "4:5"],
    ["an alike one above mended", second, "one\ntwo bad bad", 2, "2:5"],
    ["the second of a line", third, "\none bad\ntwo bad bad", 3, "3:9"],
    ["its own line edited", first, "one more bad\ntwo bad bad", 3, "1:10"],
    ["mended itself", first, "one\ntwo bad bad", 2, null],
    ["all mended", first, "one", 0, null],
  ])
    assert.equal(at(place, source, n), expected, what);
  // What is folded: not one alone, and never what has to be there.
  const five = [1, 2, 3, 4, 5];
  assert.deepEqual(
    firstOf(five, 4, () => false),
    five,
  );
  assert.deepEqual(
    firstOf(five, 2, () => false),
    [1, 2],
  );
  assert.deepEqual(
    firstOf(five, 2, (n) => n === 4),
    [1, 2, 4],
  );
  // Where the text is not beside it, a row shows its line and those around it.
  for (const [offset, first, line, lines] of [
    [1, 1, 1, ["one", "  two"]],
    [12, 1, 2, ["one", "  two"]],
    [22, 4, 4, ["six"]],
  ])
    assert.deepEqual(linesAround("  one\r\n    two\r\n\r\n  six", offset), {
      first,
      line,
      lines,
    });
});
