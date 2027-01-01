// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { foundIn } from "../dist/reporting/finding-list.js";
import { reportStatus, uncheckedMachines } from "../dist/reporting/status.js";
import { emptyReport } from "../dist/reporting/report.js";
import {
  endOf,
  isUnproven,
  standing,
  standingWords,
} from "../dist/reporting/standing.js";
import { machineStanding } from "../dist/reporting/machine-standing.js";
import {
  bySame,
  checkedSaid,
  openBySame,
} from "../dist/reporting/checked-said.js";
import { atItsRule } from "../dist/reporting/explain-about.js";
/** As it is read, with its full stops. */
const spoken = (sentences) =>
  sentences
    .map((one) => one.map((p) => p.text).join("") + endOf(one))
    .join(" ");
test("a completed session with unresolved evidence is visibly not fully checked", () => {
  const report = emptyReport("check");
  report.session.state = "Completed";
  report.results = [{ completion: "incomplete", outcome: "inconclusive" }];
  assert.equal(reportStatus(report), "Not fully checked");
  report.results = [];
  assert.equal(reportStatus(report), "Requested checks finished");
  // A clean check of a machine has not run its events.
  report.results = [
    { propertyId: "m.pym#M/types-effects-outcomes", completion: "complete" },
  ];
  assert.deepEqual(uncheckedMachines(report, ["m.pym#M", "m.pym#N"]), [
    "m.pym#M",
  ]);
  report.session.requested = "verify";
  assert.deepEqual(uncheckedMachines(report, ["m.pym#M"]), []);
  report.session.staleFiles = ["changed.pym"];
  assert.equal(reportStatus(report), "Earlier source snapshot");
});

test("what is said of a run is never stronger than what it did", () => {
  const property = (method, completion, outcome, more) => ({
    assumptions: [],
    propertyId: "m.pym#M/" + method,
    analysisKind: "behaviour",
    diagnostics: [],
    measurements: {},
    method,
    completion,
    outcome,
    ...more,
  });
  const derived = property("structural", "complete", "established", {
    analysisKind: "types-effects-outcomes",
  });
  const count = { ...derived, analysisKind: "cost" };
  const budget = { ...count, method: "abstract_interpretation" };
  const condition = { ...derived, analysisKind: "contracts" };
  // A call to what requires nothing has a check of its own, with nothing in it.
  const call = { ...derived, analysisKind: "call-contract" };
  const open = {
    ...condition,
    completion: "incomplete",
    outcome: "inconclusive",
  };
  const every = property(
    "finite_model_check",
    "complete",
    "no_counterexample",
    {
      exhaustive: true,
    },
  );
  const sampled = property("simulation", "complete", "no_counterexample", {
    exhaustive: false,
    measurements: { samples: 1000 },
  });
  const advice = property("heuristic", "complete", "inconclusive");
  const machine = [{ id: "m.pym#M", name: "M" }];
  const tried = "Nothing wrong found, and every state was tried.",
    plain = "Nothing wrong found.",
    samples = "Nothing wrong found in 1,000 samples.",
    fault = "One thing to put right.",
    stoppedAt = "The check stopped before its end. ";
  // What was run, its results, and what may be said: of all, and of what is
  // open.
  for (const [asked, results, rest, unproven = "", proven = ""] of [
    // What every check derives by itself is nothing the design stated.
    ["check", [derived], plain],
    ["check", [derived, advice], plain],
    [
      "check",
      [derived, count, budget, condition, call],
      plain,
      "",
      "Two things that it states are proven.",
    ],
    ["check", [condition, open], plain, "M could not be checked to the end."],
    ["check", [], plain],
    ["check", [advice], plain],
    ["verify", [derived, every], tried],
    ["simulate", [derived, sampled], samples],
    // Settled in different ways: the weakest decides, the others are told.
    [
      "verify",
      [derived, every, property("structural", "incomplete", "inconclusive")],
      plain,
      "M could not be checked to the end.",
    ],
    ["verify", [every, sampled], samples],
    ...["incomplete", "unsupported", "timed_out"].map((completion) => [
      "verify",
      [derived, property("finite_model_check", completion, "inconclusive")],
      plain,
      "M could not be checked to the end.",
    ]),
    [
      "verify",
      // A search that came to a bound tried only a part.
      [property("finite_model_check", "incomplete", "no_counterexample")],
      plain,
      "M could not be checked to the end.",
    ],
    [
      "verify",
      [
        property("finite_model_check", "complete", "no_counterexample", {
          exhaustive: false,
        }),
      ],
      plain,
      "M could not be checked to the end.",
    ],
    [
      "check",
      [property("structural", "complete", "not_run")],
      plain,
      "M could not be checked to the end.",
    ],
    // What an operation outside promises is trusted.
    [
      "check",
      [
        condition,
        property("structural", "complete", "not_run", {
          assumptions: ["Trusted"],
        }),
      ],
      plain,
      "",
      "One thing that it states is proven.",
    ],
    ...["cancelled", "failed"].map((completion) => [
      "verify",
      [property("finite_model_check", completion, "inconclusive")],
      stoppedAt + "Until then it found nothing wrong.",
      "M could not be checked to the end.",
    ]),
    [
      "verify",
      [property("finite_model_check", "complete", "counterexample")],
      fault,
    ],
  ]) {
    const report = emptyReport(asked);
    report.session.state = "Completed";
    report.results = results;
    const { found, open } = standingWords(standing(report, machine));
    const label = `${asked}: ${results.map((r) => `${r.method} ${r.completion} ${r.outcome}`).join(", ")}`;
    assert.equal(
      spoken(found),
      [rest, proven].filter(Boolean).join(" "),
      label,
    );
    assert.equal(spoken(open), unproven, label);
    // The number, and the list it leads to.
    assert.equal(results.filter(isUnproven).length, unproven ? 1 : 0, label);
  }
  // It counts what one decides about, not how many checks wait for that.
  const waits = (of) => ({ ...open, propertyId: `m.pym#${of}` });
  assert.equal(
    spoken(
      standingWords(
        standing({
          ...emptyReport("check"),
          results: ["pay/contracts", "pay/ownership", "send/contracts"].map(
            waits,
          ),
        }),
      ).open,
    ),
    "Two parts could not be checked to the end.",
  );
  // A plain check of a machine has tried none of its states.
  const report = emptyReport("check");
  report.session.state = "Completed";
  report.results = [
    { ...derived, propertyId: "m.pym#M/types-effects-outcomes" },
  ];
  const words = standingWords(standing(report, machine));
  assert.deepEqual(
    [spoken(words.found), spoken(words.open)],
    [plain, "How M behaves has not been tried."],
  );
  // The same of one machine, at the machine itself. A rule is held only where
  // every state was tried, or where it was shown before.
  const rule = (name, one, measurements = {}, kind = "invariant") => ({
    ...one,
    propertyId: `m.pym#M/${kind}/${name}`,
    measurements: { ...one.measurements, ...measurements },
  });
  const states = { distinctStates: 1200 };
  const isBroken = {
    ...every,
    outcome: "counterexample",
  };
  const partly = property("finite_model_check", "incomplete", "inconclusive");
  for (const [results, said, held = []] of [
    [[derived], "Its states have not been tried."],
    [
      [rule("a", every, states), rule("b", every, states)],
      "Every rule held. Tried in all 1,200 states it can be in.",
      ["a", "b"],
    ],
    [
      [rule("a", every, states), rule("b", isBroken, states)],
      "One rule can be broken. Tried in all 1,200 states it can be in.",
      ["a"],
    ],
    [
      [
        rule("a", every, { distinctStates: 1 }),
        rule("b", { ...partly, exhaustive: true }),
      ],
      "Tried in the one state it can be in. One rule is still open.",
      ["a"],
    ],
    [
      [rule("a", sampled)],
      "No rule was broken. Tried in 1,000 samples, not in every state.",
    ],
    [
      [rule("a", partly, { distinctStates: 7 }), rule("b", budget)],
      "Tried in 7 states, but not in all. One rule is still open.",
      ["b"],
    ],
    [
      [rule("a", { ...partly, completion: "timed_out" })],
      "Not all of its states were tried. One rule is still open.",
    ],
    // Refused before the first: there is no number, and so no claim.
    ...["simulation", "finite_model_check"].map((method) => [
      [property(method, "unsupported", "inconclusive")],
      "Its states have not been tried.",
    ]),
    // One that is said for each of several is one rule.
    [
      ["a(0)", "a(1)"].map((name) => rule(name, every, states, "eventually")),
      "Its rule held. Tried in all 1,200 states it can be in.",
      ["a"],
    ],
    [
      [
        rule("a(0)", every, states, "eventually"),
        rule("a(1)", isBroken, states, "eventually"),
      ],
      "One rule can be broken. Tried in all 1,200 states it can be in.",
    ],
  ]) {
    const report = emptyReport("check");
    report.results = results.map((one) =>
      one === derived
        ? { ...one, propertyId: "m.pym#M/types-effects-outcomes" }
        : one,
    );
    const { broken = "", rest, held: ids } = machineStanding(report, "m.pym#M");
    assert.equal(`${broken} ${rest}`.trim(), said);
    assert.deepEqual(
      [...ids].map((id) => id.split("/").at(-1)),
      held,
      said,
    );
    assert.equal(machineStanding(report, "m.pym#Other"), null);
  }
  // Of one for each of several it is said which.
  for (const [name, lead] of [
    ["a", "It may never come."],
    ["a(1)", "a(1) may never come."],
  ])
    assert.equal(
      atItsRule({ about: { kind: "never-comes", rule: name }, path: ["go"] })
        .lead,
      lead,
    );
  // A run that was stopped says so beside what it had found.
  const stopped = emptyReport("verify");
  stopped.session.state = "Cancelled";
  stopped.diagnostics = [{ severity: "error", span: { file: "m.pym" } }];
  assert.equal(
    spoken(standingWords(standing(stopped)).found),
    stoppedAt + "Until then it found one thing to put right.",
  );
  // An edit since is said of it as of any other.
  assert.equal(
    spoken(standingWords(standing(stopped), "before-edit").found),
    "Before your last edit the check stopped before its end. Until then it found one thing to put right.",
  );
  // The first is said, and so is the only thing worth a look; of several there
  // is the number. What cannot be tried out is a sentence of its own.
  const of = (faults, looks, by = "derivation") => ({
    ...standing(emptyReport("check")),
    faults,
    looks,
    by,
  });
  const told = { fault: "f may still be Open", look: { title: "a is b" } };
  const cannot = { notTried: ["quote"] };
  for (const [stands, when, said] of [
    [of(1, 0), "now", "One thing to put right: f may still be Open."],
    [
      { ...of(3, 4), ...cannot },
      "now",
      "Three things to put right. The first: f may still be Open. Four more are worth a look.",
    ],
    [
      { ...of(1, 0), places: 10 },
      "now",
      "One thing to put right, in ten places: f may still be Open.",
    ],
    [
      { ...of(0, 4), ...cannot },
      "now",
      plain + " Four things are worth a look. quote cannot be tried out yet.",
    ],
    [of(0, 1), "now", plain + " One thing is worth a look: a is b."],
    [
      of(3, 0),
      "before-edit",
      "Before your last edit there were three things to put right. The first: f may still be Open.",
    ],
    [of(1, 1), "in-short", "one thing to put right. One more is worth a look."],
  ])
    assert.equal(spoken(standingWords(stands, when, told).found), said);
  // What is not in the file itself is said, and where it is.
  for (const [stands, others, said] of [
    [
      { ...of(2, 0), places: 3 },
      { places: 1, files: ["lib.pym"] },
      "Two things to put right, in three places, one of them in lib.pym.",
    ],
    [
      of(1, 0),
      { places: 1, files: ["lib.pym"] },
      "One thing to put right, in lib.pym.",
    ],
    [
      { ...of(1, 0), places: 2 },
      { places: 2, files: ["a.pym", "b.pym"] },
      "One thing to put right, in two places, all in two other files.",
    ],
  ])
    assert.equal(spoken(standingWords(stands, "now", { others }).found), said);
  assert.equal(
    spoken(
      standingWords(of(0, 1), "now", {
        look: { title: "Still to decide: what then?", what: "what then?" },
      }).found,
    ),
    plain + " One thing is still to decide: what then?",
  );
  // Several of one title are one row of the list, and so one thing here; that
  // somebody stopped the check is nothing it found.
  const span = (file) => ({ file, start: 0, end: 1 });
  const found = (code, severity = "warning") => ({
    code,
    severity,
    span: span("m.pym"),
  });
  const twice = emptyReport("verify");
  twice.session.state = "Cancelled";
  twice.diagnostics = [
    ...["T002", "K002"].map((code) => found(code, "error")),
    ...["W001", "W001", "B018", "B130", "B130"].map((code) => found(code)),
  ];
  const { faults, looks } = standing(twice, [], ({ code }) =>
    code === "K002" ? "T002" : code,
  );
  assert.deepEqual([faults, looks], [1, 2]);
  // What is found in a file that uses the one that was checked counts there.
  // Of one that was only met on the way nothing is said, also not that
  // nothing is wrong.
  const wide = emptyReport("check");
  wide.snapshot.files = ["m.pym", "caller.pym", "met.pym"].map((file) => ({
    file,
    hash: "",
    text: "",
  }));
  wide.diagnostics = [found("W001")];
  const codesIn = (file) => foundIn(wide, file)?.map(({ code }) => code);
  assert.deepEqual([codesIn("m.pym"), codesIn("met.pym")], [["W001"], []]);
  wide.consumers = {
    selectedFiles: ["m.pym"],
    symbolIds: [],
    diagnostics: [{ ...found("N002", "error"), span: span("caller.pym") }],
    results: [],
  };
  assert.deepEqual(
    [codesIn("m.pym"), codesIn("caller.pym"), codesIn("met.pym")],
    [["W001"], ["N002"], undefined],
  );
  // What is worth a look does not take back that every state was tried.
  const all = emptyReport("verify");
  all.session.state = "Completed";
  all.results = [every];
  all.diagnostics = [found("W001"), found("B018")];
  assert.equal(
    spoken(standingWords(standing(all)).found),
    tried + " Two things are worth a look.",
  );
  // An error that tells of a broken property is one fault, not two.
  const error = found("B010", "error");
  report.diagnostics = [error, found("W001")];
  report.results = [
    property("finite_model_check", "complete", "counterexample", {
      diagnostics: [error],
    }),
  ];
  assert.deepEqual(
    {
      ...standing(report),
      by: undefined,
      samples: undefined,
      proven: undefined,
    },
    {
      faults: 1,
      places: 1,
      looks: 1,
      notTried: [],
      unproven: [],
      untried: [],
      by: undefined,
      samples: undefined,
      proven: undefined,
    },
  );
});

test("what was checked: what is not known has its reason, and nothing holds more than it was tried", () => {
  const one = (property, outcome, more = {}) => ({
    propertyId: `m.pym#${property}`,
    analysisKind: property.split("/")[1],
    ...{ outcome, method: "structural", completion: "complete" },
    ...{ assumptions: [], outstandingObligations: [], diagnostics: [] },
    ...{ measurements: {}, scope: {}, ...more },
  });
  const capture = {
      kind: "outcomes",
      of: "m.pym#capture",
      ends: ["Ok", "Late"],
    },
    why = { completion: "incomplete", outstandingObligations: ["ask again"] };
  const search = (property, outcome, more) =>
    one(property, outcome, {
      ...{ analysisKind: "behaviour", method: "finite_model_check" },
      ...{ exhaustive: true, assumptions: ["one at a time"] },
      measurements: { distinctStates: 12 },
      scope: { bounds: { phase: "0..4", stateBudget: "1000000" } },
      ...more,
    });
  const sampled = {
    ...{ method: "simulation", exhaustive: false },
    measurements: { samples: 1000, distinctStates: 9 },
    scope: { bounds: { done: "Bool", maxSteps: "6" } },
  };
  const said = checkedSaid([
    one("pay/types-effects-outcomes", "established", { takes: [capture] }),
    one("pay/contracts", "inconclusive", why),
    one("pay/ownership", "inconclusive", why),
    one("pay/cost", "inconclusive", why),
    one("pay/repeated", "inconclusive", { method: "heuristic" }),
    one("pay/cost/calls", "established", { method: "abstract_interpretation" }),
    search("Shop/invariant/paid", "no_counterexample"),
    search("Shop/invariant/kept", "counterexample"),
    search("Mail/invariant/once", "no_counterexample", sampled),
  ]);
  // One reason stands once, for all that is open by it; work has its own panel.
  assert.deepEqual(
    said.open.map(({ says, of }) => [says, of.map(({ says }) => says)]),
    [["ask again", [["Result conditions", "Resource ownership and cleanup"]]]],
  );
  // What stops the look at one stops it at all that use it: once, where it
  // stands itself, with what to do first.
  const fault = { kind: "fault", of: "q.pym#quote", span: { file: "q.pym" } },
    halted = {
      ...why,
      open: [{ ...fault, span: { ...fault.span, start: 7 } }],
    },
    own = { ...one("quote/contracts", "inconclusive", halted) };
  const [stopped, ...others] = checkedSaid(
    [
      one("pay/contracts", "inconclusive", halted),
      one("pay/ownership", "inconclusive", halted),
      { ...own, propertyId: "q.pym#quote/contracts" },
      one("refund/contracts", "inconclusive", halted),
    ],
    () => ({ file: "q.pym", line: 8 }),
  ).open;
  assert.deepEqual(others, []);
  assert.equal(
    stopped.says,
    "quote could not be checked to the end: line 8 has a fault.",
  );
  assert.equal(stopped.stop.nextStep, "Put that right first.");
  assert.deepEqual(
    [stopped.stop.first.name, ...stopped.of.map(({ name }) => name)],
    ["quote", "pay", "refund"],
  );
  // What stops nothing else has its place, and what one would write there;
  // whoever waits is named once.
  const cleanup = (name, kind, of, write) =>
      one(`${name}/ownership`, "inconclusive", {
        ...why,
        open: [
          {
            ...{ kind, of: `m.pym#${of}`, what: "held", write },
            span: { file: "m.pym", start: 4 },
          },
        ],
      }),
    warned = { ...one("rules/x", "established"), analysisKind: "rule-copies" },
    bare = [one("pay/ownership", "inconclusive", { completion: "incomplete" })],
    toClose = checkedSaid([
      cleanup("pay", "cancel", "pay", "settles held"),
      cleanup("pay", "handed-over", "close"),
      cleanup("send", "handed-over", "close"),
    ]).open;
  assert.deepEqual(
    toClose.map(({ stop, close }) => [
      ...[stop, close.write, close.at.start],
      close.unnamed.map(({ name }) => name),
    ]),
    [
      [undefined, "settles held", 4, []],
      [undefined, undefined, 4, ["pay", "send"]],
    ],
  );
  // What the head counts is named, also without a reason; a warning holds
  // nothing.
  assert.deepEqual(
    checkedSaid([warned, ...bare]).open.map(({ says, of }) => [
      says,
      ...of.map(({ name }) => name),
    ]),
    [["No reason was recorded.", "pay"]],
  );
  assert.deepEqual(checkedSaid([warned]).holds, []);
  // Several that are stopped in the same way stand under one sentence.
  const undecided = (name, start) => ({
    ...one(`${name}/contracts`, "inconclusive", {
      ...why,
      open: [
        {
          ...{ kind: "undecided", of: `m.pym#${name}`, what: "who pays" },
          span: { file: "m.pym", start },
        },
      ],
    }),
  });
  assert.deepEqual(
    openBySame([
      ...checkedSaid([undecided("ask", 3), undecided("tell", 9)]).open,
      stopped,
    ]).map(({ says, all }) => [says, all.length]),
    [
      [
        "2 parts could not be checked to the end, because something is still to be decided:",
        2,
      ],
      [undefined, 1],
    ],
  );
  assert.deepEqual(
    said.openWork.map(({ name }) => name),
    ["pay"],
  );
  assert.deepEqual(
    said.broken.map(({ name, what }) => `${name} ${what}`),
    ["Shop kept"],
  );
  // Samples stand apart from what holds, and "established" stands nowhere.
  assert.deepEqual(
    [said.holds, said.notBroken].map((all) =>
      all.map(({ name, says }) => `${name}: ${says}`),
    ),
    [
      [
        "pay: every outcome is handled,calls stays within its budget",
        "Shop: paid",
      ],
      ["Mail: once"],
    ],
  );
  // Those of which the same is so stand together.
  const fits = ["its types fit together"];
  assert.deepEqual(
    bySame([
      { id: "a", name: "ask", says: fits },
      { id: "b", name: "Shop", says: ["paid"] },
      { id: "c", name: "tell", says: fits },
    ]).map(({ says, of }) => [says, ...of.map(({ name }) => name)]),
    [
      ["Types fit together", "ask", "tell"],
      ["paid", "Shop"],
    ],
  );
  assert.deepEqual(
    said.takes.map(({ says }) => says),
    ["capture ends only as Ok or Late."],
  );
  // The same of two results is told once; two loops of one flow stay two.
  const loop = (start) => ({
    ...{ kind: "rounds", of: "m.pym#pay", what: "3" },
    span: { file: "m.pym", start, end: start + 1 },
  });
  assert.deepEqual(
    checkedSaid([
      one("pay/ownership", "established", { takes: [loop(5), loop(9)] }),
      one("pay/contracts", "established", { takes: [loop(5)] }),
    ]).takes.map(({ says, taken }) => [says, taken.length]),
    [["The loops in pay go round at most 3 times each.", 2]],
  );
  // No record is told, and is not the same as nothing.
  assert.equal(said.isUnrecorded, true);
  const recorded = { takes: [] };
  assert.equal(
    checkedSaid([search("Shop/invariant/paid", "no_counterexample", recorded)])
      .isUnrecorded,
    false,
  );
  // What a search leaves out is told of whom it is so, each sentence once.
  const alone = { takes: [], limits: [{ kind: "one-instance" }] };
  assert.deepEqual(
    checkedSaid([
      search("Shop/invariant/paid", "no_counterexample", alone),
      search("Shop/invariant/kept", "no_counterexample", alone),
      search("Mail/invariant/once", "no_counterexample", alone),
      search("Post/invariant/sent", "counterexample", alone),
      one("pay/contracts", "established", { takes: [], takesAll: true }),
    ]).leftOut.map(({ says, of }) => [says, ...of.map(({ name }) => name)]),
    [["Two at the same time: one alone was tried.", "Shop", "Mail"]],
  );
  assert.deepEqual(
    said.tried.map(({ says, within }) => [says, ...within]),
    [
      ["Every state was tried: 12.", "phase: 0..4"],
      ["1,000 samples were tried, each of at most 6 steps.", "done: Bool"],
    ],
  );
});
