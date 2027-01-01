// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
// What a result takes for granted: each promise of a design is taken away
// once. Whatever result then changes rested on it, and must have said so.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
        {
          kind: "settles",
          of: "a#close",
          what: "f",
          ends: ["Ok", "Late", "Cancelled"],
        },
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

test("what is not known says why, and doing what it says closes it", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-open-"));
  const check = async (files) => {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
    const { ir, report } = analyseFile(join(root, "main.pym"));
    return { report, text: renderText(report, ir.snapshot, root) };
  };
  const notKnown = (text, name) =>
    new RegExp(
      `^${name}: .*\\n(?:  (?!Not known).*\\n)*  Not known:\\n    (.*)$`,
      "m",
    ).exec(text)?.[1];
  const flow = (calls) =>
    `flow all(n: Nat) -> Unit {\n${calls.map((one) => `  ${one}\n`).join("")}}\n`;
  const price = "op price() -> Nat;\n",
    wrong = "flow price() -> Nat { return nothing; }\n",
    open = 'flow price() -> Nat { unknown "which price counts"; return 1; }\n';
  try {
    for (const [files, name, says, then] of [
      // A fault of its own; in what it uses; in another file.
      [
        { "main.pym": price + flow(["call price() as p;", "call pric();"]) },
        "all",
        "all could not be checked to the end: line 4 has a fault. Put that right first.",
        { "main.pym": price + flow(["call price() as p;", "call price();"]) },
      ],
      [
        { "main.pym": wrong + flow(["call price() as p;"]) },
        "all",
        "all could not be checked to the end: it uses price, and line 1 has a fault. Put that right first.",
        { "main.pym": price + flow(["call price() as p;"]) },
      ],
      [
        {
          "main.pym": 'import "./prices.pym";\n' + flow(["call price() as p;"]),
          "prices.pym": `// Prices.\n${wrong}`,
        },
        "all",
        "all could not be checked to the end: it uses price, and line 2 of prices.pym has a fault. Put that right first.",
        { "prices.pym": price },
      ],
      // A file that stops in the middle: there, and not where its name is used.
      [
        {
          "main.pym": 'import "./prices.pym";\n' + flow(["assert fits(n);"]),
          "prices.pym": "// Prices.\nrule fits(n: Nat) -> Bool = n <=",
        },
        "all",
        "all could not be checked to the end: line 2 of prices.pym cannot be read. Put that right first.",
        { "prices.pym": "// Prices.\nrule fits(n: Nat) -> Bool = n <= 9;\n" },
      ],
      // An import that leads nowhere, or round: nothing is wrong with what
      // stands below it.
      [
        {
          "main.pym":
            '// A word.\nimport "price.pym";\nop tell() -> Unit;\n' +
            flow(["call price() as p;"]),
          "prices.pym": price,
        },
        "tell",
        "tell could not be checked to the end: line 2 has a fault. Put that right first.",
        {
          "main.pym":
            'import "prices.pym";\nop tell() -> Unit;\n' +
            flow(["call price() as p;"]),
        },
      ],
      [
        {
          "main.pym": 'import "mid.pym";\n' + flow(["call price() as p;"]),
          "mid.pym": 'import "price.pym";\nop mid() -> Unit;\n',
          "prices.pym": price,
        },
        "all",
        "all could not be checked to the end: line 1 of mid.pym has a fault. Put that right first.",
        { "mid.pym": 'import "prices.pym";\nop mid() -> Unit;\n' },
      ],
      [
        {
          "main.pym": '// A word.\nimport "b.pym";\nop tell() -> Unit;\n',
          "b.pym": 'import "main.pym";\nflow back() -> Unit { call tell(); }\n',
        },
        "back",
        "back could not be checked to the end: it uses tell, and line 2 of main.pym has a fault. Put that right first.",
        { "main.pym": "op tell() -> Unit;\n" },
      ],
      // Two files with one name; and what is wrong in an implementation stops
      // the count of who goes through its interface.
      [
        {
          "main.pym":
            'import "a/types.pym";\nimport "b/types.pym";\nflow all(x: A) -> Unit { call use(); }\n',
          "a/types.pym": "type A = { n: Nat };\n",
          "b/types.pym": "\nflow use() -> Unit { return nothing; }\n",
        },
        "all",
        "all could not be checked to the end: it uses use, and line 2 of b/types.pym has a fault. Put that right first.",
        { "b/types.pym": "flow use() -> Unit { return unit; }\n" },
      ],
      [
        {
          "main.pym":
            "interface Store { op load() -> Unit; }\ntype Disk = { id: Nat };\nimpl Store for Disk {\n  op load() -> Unit effects(read.Disk) cost calls exact 1; }\nflow all(s: Store) -> Unit budget calls <= 3 { call s.load(); }\n",
        },
        "all/cost/calls",
        "all could not be checked to the end: it uses Disk.load, and line 4 has a fault. Put that right first.",
        {
          "main.pym":
            "interface Store { op load() -> Unit; }\ntype Disk = { id: Nat };\nimpl Store for Disk {\n  op load() -> Unit cost calls exact 1; }\nflow all(s: Store) -> Unit budget calls <= 3 { call s.load(); }\n",
        },
      ],
      [
        {
          "main.pym":
            'flow all() -> Unit {\n  unknown "one";\n  unknown "two"; }\n',
        },
        "all",
        'all could not be checked to the end: "one" in line 2 is still to be decided. Decide it, and write there what happens. There is one more after that.',
        { "main.pym": "flow all() -> Unit { }\n" },
      ],
      // A fault in an interface is none of who implements it.
      [
        {
          "main.pym":
            "interface Store {\n  op load(n: Natt) -> Nat; }\ntype Disk = { id: Nat };\nimpl Store for Disk { op load(n: Nat) -> Nat cost calls exact 1; }\nflow all(d: Disk) -> Unit { call d.load(3) as n; }\n",
        },
        "all",
        "all could not be checked to the end: it uses Store.load, and line 2 has a fault. Put that right first. There is one more after that.",
        {
          "main.pym":
            "interface Store {\n  op load(n: Nat) -> Nat; }\ntype Disk = { id: Nat };\nimpl Store for Disk { op load(n: Nat) -> Nat cost calls exact 1; }\nflow all(d: Disk) -> Unit { call d.load(3) as n; }\n",
        },
      ],
      // Of two as near, what is wrong comes first.
      [
        {
          "main.pym":
            open +
            "flow sum() -> Nat { return nothing; }\n" +
            flow(["call price() as p;", "call sum() as s;"]),
        },
        "all",
        "all could not be checked to the end: it uses sum, and line 2 has a fault. Put that right first. There is one more after that.",
        { "main.pym": price + flow(["call price() as p;"]) },
      ],
      // A name much like one that is there is mistyped, whatever is not found
      // further up.
      [
        {
          "main.pym": 'import "mid.pym";\n' + flow(["call mib();"]),
          "mid.pym": 'import "gone.pym";\nop mid() -> Unit;\n',
        },
        "all",
        "all could not be checked to the end: line 3 has a fault. Put that right first.",
        {
          "main.pym": "op mid() -> Unit;\n" + flow(["call mid();"]),
          "mid.pym": "op mid() -> Unit;\n",
        },
      ],
      // The nearest are kept, and how many there are beside them.
      [
        {
          "main.pym":
            Array.from(
              { length: 9 },
              (_, i) => `flow f${i}() -> Unit { return nothing; }\n`,
            ).join("") +
            flow(Array.from({ length: 9 }, (_, i) => `call f${i}();`)),
        },
        "all",
        "all could not be checked to the end: it uses f0, and line 1 has a fault. Put that right first. There are 8 more after that.",
        { "main.pym": flow([]) },
      ],
      // Still to be decided; and more than one, the nearest first.
      [
        { "main.pym": open + flow(["call price() as p;"]) },
        "all",
        'all could not be checked to the end: it uses price, and "which price counts" in line 1 is still to be decided. Decide it, and write there what happens.',
        { "main.pym": price + flow(["call price() as p;"]) },
      ],
      [
        {
          "main.pym":
            open + flow(['unknown "what to do";', "call price() as p;"]),
        },
        "all",
        'all could not be checked to the end: "what to do" in line 3 is still to be decided. Decide it, and write there what happens. There is one more after that.',
        { "main.pym": price + flow(["call price() as p;"]) },
      ],
    ]) {
      const { report, text } = await check(files);
      assert.equal(
        notKnown(
          text,
          name.includes("/") ? name : `${name}/types-effects-outcomes`,
        ),
        says,
      );
      // Each result says why: nothing that is open is without a reason.
      for (const one of report.results)
        assert.equal(
          one.open.length > 0,
          one.completion === "incomplete" ||
            one.outstandingObligations.length > 0,
          one.propertyId,
        );
      const after = await check({ ...files, ...then });
      assert.deepEqual(
        after.report.results.flatMap(({ open }) => open),
        [],
        says,
      );
    }
    // Clean-up: each design has what is taken out of it or put in to close it.
    const file =
      "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; Closed -> Closed; }\n";
    const handler = " on cancel { transition f -> Closed; }",
      // It works outside, so no run of it finds an example.
      store =
        "op store(n: Nat) -> Unit effects(remote.Store) requires n <= 12;\n",
      order =
        "resource Order { states New, Paid, Shipped, Dropped; initial New; terminal Shipped, Dropped; New -> Paid; New -> Dropped; Paid -> Shipped; }\n";
    const shut =
        "op close(take f: File) -> Unit effects(state.File) settles f on (Unit, Cancelled);\n",
      begin = "op begin() -> File effects(state.File) creates result;\n";
    const all = (body, after = handler) =>
      `flow all(n: Nat, take f: File) -> Unit effects(state.File) { ${body} }${after}\n`;
    for (const [text, says, ...edits] of [
      // Two things: it can be closed already when it is cancelled.
      [
        file.replace(" Closed -> Closed;", "") +
          all("transition f -> Closed;", ""),
        [
          "f can be Closed when all is cancelled, and no single step leads from Closed to Closed. (line 1) Write `Closed -> Closed;` in File, if to do it twice does no harm.",
          "What becomes of f when all is cancelled. (line 2) Write `on cancel { transition f -> Closed; }` after all.",
        ],
        ["transition f -> Closed; }", `transition f -> Closed; }${handler}`],
        ["Open -> Closed; }", "Open -> Closed; Closed -> Closed; }"],
      ],
      // Which of two ends is right only a person knows, and none is written.
      [
        "resource Tx { states Begun, Committed, RolledBack; initial Begun; terminal Committed, RolledBack; Begun -> Committed; Begun -> RolledBack; }\n" +
          "op commit(take t: Tx) -> Unit effects(state.Tx) settles t on (Unit, Cancelled);\n" +
          "flow all(n: Nat, take t: Tx) -> Unit effects(state.Tx) { if n >= 1 { transition t -> Committed; } else { transition t -> RolledBack; } }\n",
        [
          "t can be Begun, Committed or RolledBack when all is cancelled, and no end can be reached from each of them in one step. (line 1)",
        ],
        ["transition t -> Committed; }", "call commit(take t); }"],
        [
          "else { transition t -> RolledBack; } }",
          "else { call commit(take t); } } on cancel { transition t -> RolledBack; }",
        ],
      ],
      // Two ends behind different steps: what would let one be reached from
      // both, each only if it may be; and the ends are named once they are.
      [
        order +
          "op ship(take o: Order) -> Unit effects(state.Order) settles o on (Unit, Cancelled);\n" +
          "flow all(take o: Order) -> Unit effects(state.Order) { transition o -> Paid; move o; }\n",
        [
          "o can be New or Paid when all is cancelled, and no end can be reached from both in one step. (line 1) Let Order have `New -> Shipped` or `Paid -> Dropped`, whichever may happen.",
          "Who has o after `move o`. (line 3)",
        ],
        [
          "{ transition o -> Paid; move o; }",
          "{ call ship(take o); } on cancel { transition o -> Dropped; }",
        ],
      ],
      [
        order +
          "flow all(take l: List<Order>) -> Unit effects(state.Order) { for x in l { transition x -> Dropped; } }\n",
        [
          "l can be New or Dropped when all is cancelled, and no end can be reached from both in one step. (line 1)",
        ],
        ["Paid -> Shipped;", "Paid -> Shipped; Dropped -> Dropped;"],
        [
          "Dropped; } }",
          "Dropped; } } on cancel { for x in l { transition x -> Dropped; } }",
        ],
      ],
      [
        order.replace(
          "Paid -> Shipped;",
          "New -> Shipped; Shipped -> Dropped; Dropped -> Dropped; Shipped -> Shipped; Dropped -> Shipped;",
        ) +
          "flow all(take l: List<Order>) -> Unit effects(state.Order) { for x in l { transition x -> Dropped; } }\n",
        [
          "What becomes of l when all is cancelled. (line 2) Write `on cancel` after all, and bring each in l, in a `for` over it, to Shipped or Dropped there, whichever is right then.",
        ],
        [
          "Dropped; } }",
          "Dropped; } } on cancel { for x in l { transition x -> Dropped; } }",
        ],
      ],
      // A step that is not there is said as it is, and only with an "if".
      [
        "resource Job { states New, Running, Done; initial New; terminal Done; New -> Running; Running -> Done; Done -> Done; }\n" +
          "flow all(take j: Job) -> Unit effects(state.Job) { transition j -> Running; transition j -> Done; }\n",
        [
          "j can be New when all is cancelled, and no single step leads from New to Done. (line 1) Write `New -> Done;` in Job, if that may happen.",
          "What becomes of j when all is cancelled. (line 2) Write `on cancel { transition j -> Done; }` after all.",
        ],
        ["Done -> Done;", "Done -> Done; New -> Done;"],
        [
          "transition j -> Done; }",
          "transition j -> Done; } on cancel { transition j -> Done; }",
        ],
      ],
      // What is in a result has no name for a handler.
      [
        file +
          "type Full = Busy;\nop open() -> Result<File, Full> effects(state.File) creates result;\n" +
          "flow all() -> Result<File, Full> effects(state.File) { call open() as r; propagate r; }\n",
        [
          "What becomes of what r holds when all is cancelled: a handler can name only what was taken out of a result. (line 4) Take it out of r first, with `match r`, and then write `on cancel` for it.",
        ],
        [
          "propagate r; }",
          "match r { Ok(f) => { return Ok(f); } Busy => { return Busy; } } }" +
            handler,
        ],
      ],
      // Two of one name at a time: one line of a handler settles one of them.
      [
        file +
          "type Full = Busy;\nop open() -> Result<File, Full> effects(state.File) creates result;\n" +
          "flow all() -> Unit effects(state.File) { call open() as a; call open() as b; match a { Ok(f) => { transition f -> Closed; } Busy => { } } match b { Ok(f) => { transition f -> Closed; } Busy => { } } }\n",
        [
          "What becomes of f when all is cancelled: two different things have that name. (line 4) Give each a name of its own first.",
        ],
        [
          "match b { Ok(f) => { transition f -> Closed; } Busy => { } } }",
          "match b { Ok(g) => { transition g -> Closed; } Busy => { } } } on cancel { transition f -> Closed; transition g -> Closed; }",
        ],
      ],
      // An answer without outcomes has no words for how it ends.
      [
        file +
          "op keep(take f: File) -> Bool effects(state.File);\n" +
          all("call keep(take f) as kept;"),
        [
          "Whether keep is done with f, however it ends: it cannot say so, as its answer has no outcomes. (line 2) Let it answer with `Unit` or a `Result`, and write there what it settles.",
        ],
        [
          "-> Bool effects(state.File);",
          "-> Unit effects(state.File) settles f on (Unit, Cancelled);",
        ],
        ["(take f) as kept;", "(take f);"],
      ],
      // The round of a loop gets a name that is free.
      [
        file +
          "flow all(one: Nat, take l: List<File>) -> Unit effects(state.File) { for x in l { transition x -> Closed; } }\n",
        [
          "What becomes of l when all is cancelled. (line 2) Write `on cancel { for one2 in l { transition one2 -> Closed; } }` after all.",
        ],
        [
          "{ transition x -> Closed; } }",
          "{ transition x -> Closed; } } on cancel { for one2 in l { transition one2 -> Closed; } }",
        ],
      ],
      // What a call is given, in the words of who calls; and what settles it.
      [
        store +
          "flow all(total: Nat) -> Unit effects(remote.Store) { call store(total); }\n",
        [
          "Whether total <= 12 holds here, as store asks. (line 2) Write `requires total <= 12` in all, and whoever calls it sees to that, or come here only where it does, with `if total <= 12`.",
        ],
        ["{ call store", "requires total <= 12 { call store"],
      ],
      [
        store +
          "op size() -> Nat;\nflow all() -> Unit effects(remote.Store) { call size() as total; call store(total + 1); }\n",
        [
          "Whether total + 1 <= 12 holds here, as store asks. (line 3) Come here only where it does, with `if total + 1 <= 12`.",
        ],
        [
          "call store(total + 1);",
          "if total + 1 <= 12 { call store(total + 1); }",
        ],
      ],
      [
        'op name(s: String) -> Unit effects(remote.Store) requires s != "";\nflow all(t: String) -> Unit effects(remote.Store) { call name(t); }\n',
        [
          'Whether name is given here what it asks: s != "". (line 2) Look at it yourself.',
        ],
        [' requires s != ""', ""],
      ],
      [
        store +
          "op ready() -> Bool;\nflow all() -> Unit effects(remote.Store) { call ready() as go; if go { call store(20); } }\n",
        [
          "store asks for 20 <= 12, and does not get it here. Whether it ever comes here is not known. (line 3) If it can, change what store is given. If it cannot, leave this step out.",
        ],
        ["call store(20);", "call store(2);"],
      ],
      // A guard has no room beside the calls of a `parallel`.
      [
        store +
          "op size() -> Nat;\nflow all() -> Unit effects(remote.Store) { call size() as total; parallel { call store((total)); call store(2); } }\n",
        [
          "Whether total <= 12 holds here, as store asks. (line 3) Begin the `parallel` only where it does, with `if total <= 12`: else none of its calls is made.",
        ],
        [
          "parallel { call store((total)); call store(2); }",
          "if total <= 12 { parallel { call store((total)); call store(2); } }",
        ],
      ],
      [
        store +
          "flow all(total: Nat) -> Unit effects(remote.Store) { parallel for one in total { call store(one); } }\n",
        [
          "Whether one <= 12 holds here, as store asks. (line 2) Look at it yourself.",
        ],
        ["for one in total", "for one in 12"],
      ],
      [
        "rule low(ok: Bool, n: Nat) -> Nat requires (!(ok) && (n) <= 9) = n;\nflow all(off: Bool) -> Nat { let mut x = 0; while low(off, x) < 5 bound 5 { x = x + 1; } return x; }\n",
        [
          "Whether !(off) && (x) <= 9 holds here, as low asks. (line 2) Look at it yourself.",
        ],
        [" requires (!(ok) && (n) <= 9)", ""],
      ],
      // What an operator, a position or a ranged type needs.
      [
        store +
          "flow all(xs: List<Nat>, at: Nat) -> Nat effects(remote.Store) { call store(2); return xs[at]; }\n",
        [
          "Whether at < xs.count holds here. (line 2) Write `requires at < xs.count` in all, and whoever calls it sees to that, or come here only where it does, with `if at < xs.count`.",
        ],
        ["{ call store(2);", "requires at < xs.count { call store(2);"],
      ],
      [
        "op size() -> Nat;\nflow all(sum: Nat) -> Nat { call size() as n; return sum / n; }\n",
        [
          "Whether n != 0 holds here. (line 2) Come here only where it does, with `if n != 0`.",
        ],
        ["return sum / n;", "if n != 0 { return sum / n; } return 0;"],
      ],
      [
        "type Small = Nat in 0..200;\nop size() -> Nat;\nflow all() -> Small { call size() as raw; if raw <= 200 { let n: Small = raw; return n + 2; } return 0; }\n",
        [
          "Whether n <= 198 holds here. (line 3) Come here only where it does, with `if n <= 198`.",
        ],
        ["return n + 2;", "if n <= 198 { return n + 2; }"],
      ],
      // One that no value tried fits says so; any that fits is proof.
      [
        "flow all(x: Int) -> Unit requires x * x == 169 { return unit; }\n",
        [
          "Whether anything meets all that all asks. (line 1) Look at it yourself.",
        ],
        ["x * x == 169", "x * x == 169 || x > 3"],
      ],
      // A bound on another input is asked too: here no value of it fits.
      [
        "type Port = Nat in 1024..65535;\nflow all(port: Port, n: Nat) -> Unit requires n % 2 == 0 && n >= 2 bound port <= 1000 { return unit; }\n",
        [
          "Whether anything meets all that all asks. (line 2) Look at it yourself.",
        ],
        ["port <= 1000", "port <= 2000"],
      ],
      // Something long is tried too.
      [
        "flow all(xs: List<Nat>, n: Nat) -> Unit requires n * n == 169 requires 2 * n < xs.count { return unit; }\n",
        [
          "Whether anything meets all that all asks. (line 1) Look at it yourself.",
        ],
        ["n * n == 169", "n * n >= 9"],
      ],
      // What it is taken from is no value of the type itself.
      [
        store +
          "type Byte = Nat in 0..255;\nflow all(b: Byte) -> Byte effects(remote.Store) { call store(2); return 256 - b; }\n",
        ["Whether 256 - b <= 255 holds here. (line 3) Look at it yourself."],
        ["return 256 - b;", "return 255 - b;"],
      ],
      // A list is gone through; what is used up already is passed over.
      [
        file +
          shut +
          "op many() -> List<File> effects(state.File) creates result bound result <= 2;\n" +
          all(
            "call many() as l; for x in l { call close(take x); } call close(take f);",
            "",
          ),
        [
          "What becomes of f and l when all is cancelled. (line 4) Write `on cancel { transition f -> Closed; for one in l { transition one -> Closed; } }` after all.",
        ],
        [
          "call close(take f); }",
          "call close(take f); } on cancel { transition f -> Closed; for one in l { transition one -> Closed; } }",
        ],
      ],
      [
        file + shut + all("move f;"),
        [
          "Who has f after `move f`. (line 3) Hand it to an operation or a flow that settles it, with `take f`.",
        ],
        ["move f;", "call close(take f);"],
      ],
      [
        file +
          shut.replace(" settles f on (Unit, Cancelled)", "") +
          all("call close(take f);"),
        [
          "Whether close is done with f, however it ends: it does not say so. (line 2) Write `settles f on (Unit, Cancelled)` there, if it is so.",
        ],
        [
          "effects(state.File);",
          "effects(state.File) settles f on (Unit, Cancelled);",
        ],
      ],
      [
        file + shut.replace(", Cancelled", "") + all("call close(take f);"),
        [
          "Whether close is done with f, however it ends: it does not say so for Cancelled. (line 2) Write `settles f on (Unit, Cancelled)` there, if it is so.",
        ],
        ["on (Unit)", "on (Unit, Cancelled)"],
      ],
      [
        file +
          begin.replace(" creates result", "") +
          all(
            "call begin() as g; transition g -> Closed; transition f -> Closed;",
            " on cancel { transition f -> Closed; transition g -> Closed; }",
          ),
        [
          "Whether begin gives a new File, or one that somebody has already. (line 2) Write `creates result` there, if it is new.",
        ],
        [
          "-> File effects(state.File);",
          "-> File effects(state.File) creates result;",
        ],
      ],
      [
        file +
          "flow inner(take g: File) -> Unit effects(state.File) { transition g -> Closed; }\n" +
          all("call inner(take f);"),
        [
          "Whether inner is done with f, however it ends: that is not known of inner itself. (line 2) See to inner first.",
        ],
        [
          "transition g -> Closed; }",
          "transition g -> Closed; } on cancel { transition g -> Closed; }",
        ],
      ],
      [
        file +
          all(
            "if n >= 1 { call all(0, take f); } else { transition f -> Closed; }",
          ),
        [
          "Whether f is settled in the end: all hands it round in a circle, and the check does not follow that. (line 2) Look at it yourself.",
        ],
        [
          "if n >= 1 { call all(0, take f); } else { transition f -> Closed; }",
          "for i in n { } transition f -> Closed;",
        ],
      ],
    ]) {
      const { report, text: shown } = await check({ "main.pym": text });
      const [, lines] =
        /^all\/(?:ownership|feasibility|(?:call-contract|division|index|range)\S*): inconclusive .*\n(?: {2}(?!Not known).*\n)* {2}Not known:\n((?: {4}.*\n)*)/m.exec(
          shown,
        );
      assert.deepEqual(
        lines
          .trimEnd()
          .split("\n")
          .map((one) => one.trim().replace(/\(\S+:(\d+):\d+\)/, "(line $1)")),
        says,
      );
      // What it says to write is in what closes it.
      const closed = edits.reduce((t, [from, to]) => {
        assert.ok(t.includes(from), from);
        return t.replace(from, to);
      }, text);
      for (const { write = "" } of report.results.flatMap(({ open }) => open))
        assert.ok(closed.includes(write), write);
      const after = await check({ "main.pym": closed });
      assert.deepEqual(
        after.report.results.flatMap(({ open }) => open),
        [],
        says[0],
      );
      for (const { propertyId, outcome } of after.report.results)
        if (
          /#all\/(ownership|feasibility|call-contract|division|index|range)/.test(
            propertyId,
          )
        )
          assert.equal(outcome, "established", says[0]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
