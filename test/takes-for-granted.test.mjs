// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
// What a result takes for granted: each promise of a design is taken away
// once. Whatever result then changes rested on it, and must have said so.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { analyseContracts } from "../dist/analysis/contracts.js";
import { analyseFile } from "../dist/analysis/index.js";
import { runBackend } from "../dist/backends/adapter.js";
import { mapReportPaths } from "../dist/reporting/report-paths.js";
import { renderText } from "../dist/reporting/report.js";
import {
  limitSentence,
  takenLines,
  takenSentence,
} from "../dist/reporting/taken-sentence.js";

const resource =
  "resource File {\n  states Open, Closed; initial Open; terminal Closed;\n  Open -> Closed; Closed -> Closed;\n}\n";
const payment = `type Receipt = { providerId: String };
type PaymentErrors = Declined | OutcomeUnknown;
type Ended = Receipt2 | Declined2 | Unknown2;
op capture(key: String) -> Result<Receipt, PaymentErrors> effects(remote.Payments) cost remote_calls exact 1;
op note(key: String) -> Unit;
flow payment(key: String) -> Ended effects(remote.Payments) {
  call note(key);
  call capture(key) as result;
  match result {
    Ok(receipt) => { return Receipt2; }
    Declined => { return Declined2; }
    OutcomeUnknown => { return Unknown2; }
  }
}
`;
const designs = {
  payment: {
    text: payment,
    // [what is taken away, its kind, whose promise, text, text without it]
    promises: [
      ["outcomes", "capture", "| OutcomeUnknown;", "| OutcomeUnknown | Late;"],
      [
        "effects",
        "note",
        "note(key: String) -> Unit",
        "note(key: String) -> Unit effects(remote.Mail)",
      ],
    ],
  },
  budget: {
    text: `op price() -> Unit cost remote_calls exact 1;
flow quote(N: Nat) -> Unit bound N <= 200 budget remote_calls <= 300 {
  for i in N { call price(); }
}
`,
    promises: [
      ["cost", "price", "exact 1", "exact 2"],
      ["callers", "quote", " bound N <= 200", ""],
    ],
  },
  work: {
    text: `${resource}op list() -> List<Nat> ensures result.count <= 5 cost calls exact 1;
type Late = Timeout;
op ask(n: Nat) -> Result<Unit, Late> requires n <= 12 timeout 5s cost calls upper 2 cost time exact 9s;
op quiet() -> Unit cost bytes exact 1;
op close(take f: File) -> Unit effects(state.File) settles f on (Unit, Cancelled) cost calls exact 1;
flow inner(take f: File) -> Unit effects(state.File) { call close(take f); } on cancel { call close(take f); }
flow all(take f: File, n: Nat) -> Unit effects(state.File) requires n <= 9 {
  call list() as items;
  for i in items { call ask(n) as one; match one { Ok(x) => { } Timeout => { } } }
  for j in n { call quiet(); call ask(3) as two; match two { Ok(x) => { } Timeout => { } } }
  call inner(take f);
} on cancel { call close(take f); }
op more() -> Bool cost bytes exact 4;
flow rounds(n: Nat, none: Nat) -> Unit bound none <= 0 overhead calls exact 2 {
  call more() as first;
  let mut go = first;
  while go bound 5 { call list() as l; call more() as next; go = next; }
  for i in none { call list() as l; }
}
flow around(n: Nat) -> Unit { call rounds(n, 0); }
`,
    promises: [
      ["rounds", "rounds", "go bound 5", "go bound 6"],
      ["overhead", "rounds", "overhead calls exact 2", ""],
      ["callers", "rounds", "bound none <= 0", ""],
      ["cost", "list", "<= 5 cost calls exact 1", "<= 5 cost calls exact 2"],
      [
        "answers",
        "list",
        "ensures result.count <= 5",
        "ensures result.count <= 6",
      ],
      ["cost", "ask", "upper 2", "upper 3"],
      ["timeout", "ask", "timeout 5s", "timeout 6s"],
      [
        "cost-not-named",
        "quiet",
        "cost bytes exact 1",
        "cost bytes exact 1 cost calls exact 1",
      ],
      [
        "cost",
        "close",
        "Cancelled) cost calls exact 1",
        "Cancelled) cost calls exact 2",
      ],
      ["callers", "all", " requires n <= 9", ""],
    ],
  },
  run: {
    entry: "job",
    text: `machine Queue {
  state pending: Bool = false;
  state done: Nat in 0..2 = 0;
  event submit when !pending && done == 0 { pending = true; }
  event answer when pending { pending = false; done = 1; }
  invariant once = done <= 1;
}
type Small = Nat in 0..3;
op send() -> Small protocol Queue { submit submit; outcome 1 when done == 1; };
op level() -> Small ensures result <= 2 effects(remote.Level) atomic;
flow job(n: Small) -> Unit requires n <= 2 effects(remote.Level) {
  assert n <= 2;
  call level() as l;
  assert l <= 2;
  call send() as s;
  assert s == 1;
}
`,
    promises: [
      ["callers", "job", " requires n <= 2", ""],
      ["answers", "level", "ensures result <= 2", "ensures result <= 3"],
      ["event-whole", "level", " atomic", ""],
      ["protocol", "send", "outcome 1 when", "outcome 2 when"],
    ],
  },
  // A protocol says how it answers; what becomes of what it is given and gives
  // is said beside it.
  handed: {
    entry: "job",
    text: `${resource}machine Desk(most: Nat = 2) {
  clock 5min;
  state busy: Bool = false;
  event submit when !busy { busy = true; }
  event answer when busy { busy = false; }
  invariant any = busy || !busy;
}
type Full = Busy;
op give(take f: File) -> Unit effects(state.File) settles f on (Unit, Cancelled) protocol Desk { submit submit; outcome unit when !busy; };
op open() -> Result<File, Full> effects(state.File) creates result protocol Desk { submit submit; outcome Ok(_) when !busy; outcome Busy when !busy; };
op touch(borrow mut f: File) -> Unit;
op begin() -> File effects(state.File) creates result;
op shut(take f: File) -> Unit effects(state.File) settles f on (Unit);
flow job() -> Unit effects(state.File) {
  call open() as got;
  match got { Ok(f) => { call touch(borrow mut f); call give(take f); } Busy => { call begin() as g; call shut(take g); } }
}
`,
    promises: [
      ["settles", "give", " settles f on (Unit, Cancelled)", ""],
      ["settles", "shut", " settles f on (Unit);", ";"],
      ["gives-back", "touch", "touch(borrow mut f", "touch(take f"],
    ],
  },
  machine: {
    entry: "Lamp",
    text: `machine Lamp {
  state on: Bool = false;
  event idle when !on { on = false; }
  fair event light when !on { on = true; }
  invariant any = on || !on;
  eventually lit = on;
}
`,
    promises: [["fair", "Lamp", "fair event", "event"]],
  },
  conditions: {
    text: `op size() -> Nat ensures result <= 10;
op store(n: Nat) -> Unit requires n <= 12;
op unused() -> Nat ensures result >= 1;
type Order = { count: Nat };
flow keep(m: Nat, free: Nat) -> Nat requires m <= 9 ensures result <= 10 {
  call unused() as u;
  call size() as n;
  call store(n);
  call store(m);
  return n;
}
flow given(m: Nat) -> Nat requires m <= 9 ensures result <= 10 {
  return m;
}
flow smaller(a: Nat, b: Nat) -> Nat requires a <= b ensures result <= b {
  return a;
}
flow part(order: Order) -> Unit requires order.count <= 5 {
  call store(order.count);
}
flow divided(a: Nat, by: Nat) -> Nat requires by > 0 {
  return a / by;
}
flow limited(m: Nat) -> Unit bound m <= 7 {
  call store(m);
}
flow partly(order: Order) -> Unit
    bound order.count <= 6 {
  call store(order.count);
}
flow again(n: Nat) -> Unit requires n <= 8 { if n >= 1 { call again(n); } }
`,
    promises: [
      ["answers", "size", "ensures result <= 10;", "ensures result >= 0;"],
      ["answers", "unused", "ensures result >= 1", "ensures result >= 0"],
      [
        "callers",
        "keep",
        " requires m <= 9 ensures result <= 10 {\\n  call",
        " ensures result <= 10 {\\n  call",
      ],
      [
        "callers",
        "given",
        " requires m <= 9 ensures result <= 10 {\\n  return",
        " ensures result <= 10 {\\n  return",
      ],
      ["callers", "smaller", " requires a <= b", ""],
      ["callers", "part", " requires order.count <= 5", ""],
      ["callers", "divided", " requires by > 0", ""],
      ["callers", "limited", " bound m <= 7", ""],
      ["callers", "partly", " bound order.count <= 6", ""],
    ].map((row) => row.map((text) => text.replaceAll("\\n", "\n"))),
  },
  through: {
    text: `${resource}op begin() -> File creates result;
op note(key: String) -> Unit;
op close(take f: File) -> Unit effects(state.File) settles f on (Unit, Cancelled);
flow inner(key: String) -> Unit { call note(key); }
flow outer(key: String) -> Unit { call inner(key); }
op next() -> Nat ensures result >= 1;
flow guard(total: Nat, first: Nat) -> Nat requires first >= 1 {
  let mut size = first;
  while total / size > 3 bound 5 { call next() as n; size = n; }
  return size;
}
op store(n: Nat) -> Unit requires n <= 12;
flow never(a: Nat, b: Nat, c: Nat) -> Unit requires a <= b requires c >= 1 {
  let mut y = c;
  while a / y > 1 bound 4 { while a <= b bound 4 { call note("a"); } y = b; }
}
flow ended(m: Nat, k: Nat) -> Unit requires m <= 20 {
  if k >= 1 { if m > 12 { return unit; } call note("a"); } else { return unit; }
  call store(m);
}
`,
    promises: [
      [
        "effects",
        "note",
        "note(key: String) -> Unit;",
        "note(key: String) -> Unit effects(remote.Mail);",
      ],
      ["answers", "next", "ensures result >= 1", "ensures result >= 0"],
      ["callers", "guard", " requires first >= 1", ""],
      ["callers", "never", " requires a <= b", ""],
    ],
  },
  // A name that is an outcome too; a rule with a condition of its own; a loop
  // that leaves a local at least 0.
  around: {
    text: `type State = Open | Closed;
op store(n: Nat) -> Unit requires n <= 12;
op tell() -> Unit;
flow outcome(s: State, m: Nat) -> Unit requires s != Closed {
  let ok = s == Open && m <= 9;
  if s == Open { call tell(); }
  if ok { call store(m); }
}
rule safe(m: Nat, k: Nat) -> Bool requires k >= 1 = m <= 9;
flow ruled(m: Nat, k: Nat) -> Unit requires k >= 1 {
  assert safe(m, k);
  call store(m);
}
op pos(n: Int) -> Unit requires n >= 0;
op count() -> Nat;
flow looped(start: Int) -> Unit requires start >= 0 {
  let mut left = start;
  for i in 3 { call pos(left); call count() as n; left = n; }
}
`,
    promises: [
      ["callers", "ruled", " requires k >= 1 {", " {"],
      ["callers", "looped", " requires start >= 0", ""],
    ],
  },
  settles: {
    text: `${resource}op close(take f: File) -> Unit effects(state.File) settles f on (Unit, Cancelled);
op peek(borrow f: File) -> Bool;
flow process(take f: File) -> Unit effects(state.File) {
  call peek(borrow f);
  call close(take f);
} on cancel { transition f -> Closed; }
flow look(borrow f: File) -> Unit { call peek(borrow f); }
flow over(borrow f: File) -> Unit { call look(borrow f); }
flow through(take x: File) -> Unit effects(state.File) {
  call over(borrow x);
  transition x -> Closed;
} on cancel { transition x -> Closed; }
`,
    promises: [
      ["settles", "close", "(Unit, Cancelled)", "(Unit)"],
      ["gives-back", "peek", "peek(borrow f", "peek(take f"],
    ],
  },
};

const short = (id) => id.split("#").at(-1);
/** Each result by what it is of: a call by its turn, not by its place. */
function resultsOf(report) {
  const seen = new Map();
  return new Map(
    report.results.map((result) => {
      const name = short(result.propertyId).replace(/\/\d+$/, "");
      const turn = (seen.get(name) ?? 0) + 1;
      seen.set(name, turn);
      return [`${name} ${turn}`, result];
    }),
  );
}
const held = ({ outcome, completion, witnessOrDerivation }) =>
  JSON.stringify([
    outcome,
    completion,
    witnessOrDerivation?.expression ?? null,
    witnessOrDerivation?.maximum ?? null,
    witnessOrDerivation?.budgetChecks?.map(({ status }) => status) ?? null,
  ]);
const names = (result, kind, of, promise) =>
  result.takes?.some(
    (one) =>
      one.kind === kind &&
      short(one.of) === of &&
      // Of several conditions, this one.
      (!["callers", "answers"].includes(kind) || promise.includes(one.what)),
  );

test("a result names every promise that it falls without", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-takes-"));
  const check = async (text, entry) => {
    const file = join(root, "d.pym");
    await writeFile(file, text);
    const { ir, report } = analyseFile(file);
    if (entry)
      report.results.push(
        ...(await runBackend(
          ir,
          { entry, method: "exhaustive" },
          new AbortController().signal,
        )),
      );
    return { ir, report };
  };
  const missing = new Set();
  let moved = 0;
  const idle = [];
  try {
    for (const [design, { text, promises, entry }] of Object.entries(designs)) {
      const whole = resultsOf((await check(text, entry)).report);
      // Missing would say that it was not recorded.
      for (const [name, { takes }] of whole) assert.ok(takes, name);
      for (const [kind, of, promise, without] of promises) {
        assert.ok(text.includes(promise), `${design}: ${promise}`);
        const before = moved;
        const then = resultsOf(
          (await check(text.replaceAll(promise, without), entry)).report,
        );
        for (const [name, was] of whole) {
          const after = then.get(name);
          // The promise's own record is about it, and falls with it.
          // A search that is refused now has no result; a sum is one in any case.
          const isSearch = was.analysisKind === "behaviour";
          if (
            (was.outcome !== "established" &&
              was.outcome !== "no_counterexample" &&
              was.analysisKind !== "cost") ||
            (name.startsWith(`${of}/`) && !["callers", "fair"].includes(kind))
          )
            continue;
          if (after ? held(was) === held(after) : !isSearch) continue;
          // A flow that is wrong by its types is not looked at further.
          const types = `${name.split("/")[0]}/types-effects-outcomes 1`;
          if (name !== types && then.get(types).outcome !== "established")
            continue;
          moved++;
          if (!names(was, kind, of, promise))
            missing.add(
              `${kind}: ${design} ${name} without "${promise.trim()}" of ${of}`,
            );
        }
        if (moved === before) idle.push(`${of}: ${promise.trim()}`);
      }
    }
    assert.deepEqual([...missing], [], `of ${moved} that changed`);
    // A promise that nothing rests on is not blamed on anybody.
    assert.deepEqual(idle, ["unused: ensures result >= 1"]);

    // What is said of it, with the line; and nothing that it did not use.
    const { ir, report } = await check(payment);
    const [flow] = report.results.filter(
      (r) => short(r.propertyId) === "payment/types-effects-outcomes",
    );
    assert.deepEqual(
      takenLines(flow.takes).map(({ says }) => says),
      [
        "capture ends only as Ok, Declined or OutcomeUnknown.",
        "note always answers.",
        "note and capture do nothing outside but the effects that they name.",
      ],
    );
    // A report that one hands on names no folder of this machine.
    const portable = mapReportPaths(
      report,
      new Map(report.snapshot.files.map(({ file }) => [file, "d.pym"])),
    );
    const handed = JSON.stringify(
      portable.results.map((r) => [
        r.takes,
        r.witnessOrDerivation?.parts,
        r.witnessOrDerivation?.counted,
      ]),
    );
    assert.ok(handed.includes('"says":"exact"'));
    assert.ok(handed.includes('"of":"d.pym#capture"'));
    assert.equal(handed.includes(root), false);
    assert.equal(
      payment.slice(flow.takes[1].span.start, flow.takes[1].span.end),
      "Result<Receipt, PaymentErrors>",
    );
    const shown = renderText(report, ir.snapshot);
    assert.match(
      shown,
      /^payment\/types-effects-outcomes: every outcome is handled \(structural, complete\)\n {2}It takes for granted, and did not check:\n {4}capture ends only as Ok, Declined or OutcomeUnknown\. \(\S+:4:28\)\n {4}note always answers\. \(\S+:5:25\)\n {4}note and capture do/m,
    );
    const conditions = resultsOf((await check(designs.conditions.text)).report);
    const taken = (name) => conditions.get(name).takes?.map(takenSentence);
    assert.deepEqual(taken("keep/call-contract 3"), [
      "size answers with result <= 10.",
    ]);
    assert.deepEqual(taken("keep/call-contract 4"), [
      "Whoever calls keep gives it m <= 9.",
    ]);
    assert.deepEqual(taken("keep/postconditions 1"), [
      "size answers with result <= 10.",
    ]);
    // It asks of itself what it asks of others.
    assert.deepEqual(taken("again/call-contract 1"), [
      "Whoever calls again gives it n <= 8.",
    ]);
    // A field's bound is that clause, and not the flow that it stands in.
    const [field] = conditions.get("partly/call-contract 1").takes,
      { text: asked } = designs.conditions;
    assert.deepEqual(
      [field.what, asked.slice(field.span.start, field.span.end)],
      ["order.count <= 6", "bound order.count <= 6"],
    );
    // A way that came together with the other holds nothing up: here nothing
    // is needed, and nobody is blamed. A comment is no part of a condition.
    const apart = resultsOf(
      (
        await check(`op store(n: Nat) -> Unit requires n <= 12;
op tell() -> Unit;
flow f(urgent: Nat) -> Unit requires urgent <= 5 {
  if urgent >= 2 { if urgent >= 3 { call tell(); } call tell(); }
  call store(3);
}
flow g(m: Nat) -> Unit requires m // as agreed
    <= 9 {
  call store(m);
}
${resource}op begin() -> File creates result;
flow h(take f: File) -> Unit effects(state.File) { transition f -> Closed; }
flow i() -> Unit effects(state.File) { call begin() as f; call h(take f); }
`)
      ).report,
    );
    const said = (name) => apart.get(name).takes.map(takenSentence);
    assert.deepEqual(said("f/call-contract 1"), []);
    assert.deepEqual(said("g/call-contract 1"), [
      "Whoever calls g gives it m <= 9.",
    ]);
    assert.ok(
      said("i/types-effects-outcomes 1").includes(
        "begin does nothing outside but state.File.",
      ),
    );
    const around = resultsOf((await check(designs.around.text)).report),
      outcome = around.get("outcome/call-contract 1");
    assert.deepEqual([outcome.outcome, outcome.takes], ["established", []]);
    // Each of two is enough: one of them is named, and not both. In a design
    // that is too large to ask, all are, and that is said.
    const either = async (calls) => {
      const { ir, report } =
        await check(`op store(n: Nat) -> Unit requires n <= 12;
op next() -> Nat;
flow f(a: Nat) -> Unit requires a <= 9 requires a <= 5 {
  call store(a);
  ${Array.from({ length: calls }, (_, i) => `call next() as n${i};`).join(" ")}
}
`);
      return [
        resultsOf(report).get("f/call-contract 1"),
        renderText(report, ir.snapshot),
      ];
    };
    const [one] = await either(1);
    assert.deepEqual([one.takes.length, one.takesAll], [1, undefined]);
    const [many, text] = await either(1_500);
    assert.deepEqual([many.takes.length, many.takesAll], [2, true]);
    assert.match(text, /Which of these it needs was not tried one by one/);
    // A count says what it is put together from, and whose cancel it has: its
    // own, and that of one it calls.
    const work = resultsOf((await check(designs.work.text)).report);
    const calls = work.get("all/cost/calls 1");
    assert.deepEqual(
      calls.witnessOrDerivation.counted.map(({ way, of }) => [way, short(of)]),
      [
        ["cancel", "inner"],
        ["cancel", "all"],
      ],
    );
    assert.deepEqual(
      calls.witnessOrDerivation.parts.map(({ of, says, amount }) => [
        short(of),
        says,
        amount,
      ]),
      [
        ["list", "exact", "1"],
        ["ask", "upper", "2"],
        ["quiet", "nothing", undefined],
        ["close", "exact", "1"],
      ],
    );
    assert.deepEqual(calls.takes.map(takenSentence), [
      "list counts as calls: exactly 1 each time.",
      "list answers with result.count <= 5.",
      "Whoever calls ask gives it n <= 12.",
      "ask counts as calls: at most 2 each time.",
      "quiet does not name calls, so it counts as none.",
      "close counts as calls: exactly 1 each time.",
      "Whoever calls all gives it n <= 9.",
    ]);
    // What a flow adds of its own is a part too, for its callers as well.
    for (const name of ["rounds", "around"]) {
      const { takes, witnessOrDerivation } = work.get(`${name}/cost/calls 1`);
      assert.deepEqual(
        [
          witnessOrDerivation.expression,
          witnessOrDerivation.parts.map(({ of, overhead, amount }) => [
            short(of),
            overhead,
            amount,
          ]),
        ],
        [
          "7",
          [
            ["more", undefined, undefined],
            ["list", undefined, "1"],
            ["rounds", true, "2"],
          ],
        ],
      );
      const says = takes.map(takenSentence);
      for (const one of [
        "The loop in rounds goes round at most 5 times.",
        "rounds itself, beside what it calls, counts as calls: exactly 2 each time.",
        "Whoever calls rounds gives it none <= 0.",
      ])
        assert.ok(says.includes(one), `${name}: ${one} ${says.join(" ")}`);
    }
    assert.ok(
      work
        .get("all/cost/time 1")
        .takes.map(takenSentence)
        .includes("ask is given up after 5s at the latest."),
    );
    const { ir: lampIr, report: lamp } = await check(
      designs.machine.text,
      "Lamp",
    );
    assert.match(
      renderText(lamp, lampIr.snapshot),
      / {2}It takes for granted, and did not check:\n {4}Each event happens as a whole, or not at all\.\n {4}As long as something can happen, something does\.\n {4}light comes at some time if it stays possible\. \(\S+:4:\d+\)\n {2}It does not look at:\n {4}Two at the same time: one alone was tried\.\nsnapshot/,
    );
    // Only what is to happen at some time needs that anything does.
    const kinds = (name) => {
      const { takes, limits } = resultsOf(lamp).get(name);
      return [...takes, ...limits].map(({ kind }) => kind);
    };
    assert.deepEqual(kinds("Lamp/invariant/any 1"), [
      "event-whole",
      "one-instance",
      "safety-only",
    ]);
    assert.deepEqual(kinds("Lamp/eventually/lit 1"), [
      "event-whole",
      "progress",
      "fair",
      "one-instance",
    ]);
    const { report: job } = await check(designs.handed.text, "job");
    assert.deepEqual(
      resultsOf(job).get("job/state-domains 1").takes.map(takenSentence),
      [
        "open keeps to Desk.",
        "open gives a new File each time.",
        "touch always answers.",
        "touch leaves f in the state it was in.",
        "begin always answers.",
        "begin gives a new File each time.",
        "give keeps to Desk.",
        "give is done with f, however it ends.",
        "shut always answers.",
        "shut is done with f when it answers.",
        "Time passes in steps of 5min.",
      ],
    );
    // And how its machine is made.
    const desk = resultsOf(job).get("job/state-domains 1");
    assert.deepEqual(desk.limits.map(limitSentence).slice(0, 2), [
      "Two at the same time: one alone was tried.",
      "Any other than most = 2.",
    ]);
    // What is lent to a flow, and by it to another, comes back as it was; what
    // else that flow rests on is not asked here.
    const lent = resultsOf((await check(designs.settles.text)).report);
    assert.deepEqual(lent.get("through/ownership 1").takes.map(takenSentence), [
      "peek leaves f in the state it was in.",
    ]);
    // What is taken for granted decides nothing: with nothing asked again each
    // design has the same results, but for these names.
    for (const { text } of Object.values(designs)) {
      const { ir } = await check(text);
      const [asked, not] = [undefined, { left: 0 }].map((budget) =>
        analyseContracts(ir, undefined, budget).map((one) => ({
          ...one,
          takes: undefined,
          takesAll: undefined,
        })),
      );
      assert.deepEqual(asked, not);
    }
    assert.deepEqual(
      [
        { kind: "settles", of: "a#close", what: "f on (Ok, Late, Cancelled)" },
        { kind: "creates", of: "a#many", what: "List<File>" },
        { kind: "scenario", what: "it is late" },
      ].map(takenSentence),
      [
        "close is done with f when it ends as Ok or Late or when it is cancelled.",
        "many gives a List<File>, new each time.",
        "As you said with this run: it is late.",
      ],
    );
    assert.deepEqual(
      takenLines(
        [3, 9].map((start) => ({
          kind: "rounds",
          of: "a#f",
          what: "5",
          span: { file: "a", start, end: start + 1 },
        })),
      ).map(({ says }) => says),
      ["The loops in f go round at most 5 times each."],
    );
    // A kind from a later version is said with what it has.
    assert.equal(
      takenSentence({ kind: "weather", of: "a.pym#rain", what: "dry" }),
      "rain: weather, dry.",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
