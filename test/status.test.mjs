// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { reportStatus, uncheckedMachines } from "../dist/reporting/status.js";
import { emptyReport } from "../dist/reporting/report.js";
import {
  isUnproven,
  standing,
  standingWords,
} from "../dist/reporting/standing.js";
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
  const tried = "No faults found, and every state tried",
    plain = "No faults found",
    samples = "No fault in 1,000 samples";
  // What was run, its results, and what may be said: of all, and of what is
  // open.
  for (const [asked, results, rest, unproven = "", proven = ""] of [
    // What every check derives by itself is nothing the design stated.
    ["check", [derived], plain],
    ["check", [derived, advice], plain],
    ["check", [derived, count, budget, condition, call], plain, "", "2 proven"],
    ["check", [condition, open], plain, "1 not proven"],
    ["check", [], plain],
    ["check", [advice], plain],
    ["verify", [derived, every], tried],
    ["simulate", [derived, sampled], samples],
    // Settled in different ways: the weakest decides, the others are told.
    [
      "verify",
      [derived, every, property("structural", "incomplete", "inconclusive")],
      plain,
      "1 not proven",
    ],
    ["verify", [every, sampled], samples],
    ...["incomplete", "unsupported", "timed_out"].map((completion) => [
      "verify",
      [derived, property("finite_model_check", completion, "inconclusive")],
      plain,
      "1 not proven",
    ]),
    [
      "verify",
      // A search that came to a bound tried only a part.
      [property("finite_model_check", "incomplete", "no_counterexample")],
      plain,
      "1 not proven",
    ],
    [
      "verify",
      [
        property("finite_model_check", "complete", "no_counterexample", {
          exhaustive: false,
        }),
      ],
      plain,
      "1 not proven",
    ],
    [
      "check",
      [property("structural", "complete", "not_run")],
      plain,
      "1 not proven",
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
      "1 proven",
    ],
    ...["cancelled", "failed"].map((completion) => [
      "verify",
      [property("finite_model_check", completion, "inconclusive")],
      "It stopped before its end",
      "1 not proven",
    ]),
    [
      "verify",
      [property("finite_model_check", "complete", "counterexample")],
      "",
    ],
  ]) {
    const report = emptyReport(asked);
    report.session.state = "Completed";
    report.results = results;
    const words = standingWords(standing(report, machine));
    const label = `${asked}: ${results.map((r) => `${r.method} ${r.completion} ${r.outcome}`).join(", ")}`;
    assert.equal(words.rest, rest, label);
    assert.equal(words.unproven, unproven, label);
    assert.equal(words.proven, proven, label);
    // The number, and the list it leads to.
    assert.equal(
      results.filter(isUnproven).length,
      Number.parseInt(unproven || "0"),
      label,
    );
    assert.equal(words.faults, rest ? "" : "one fault", label);
  }
  // A plain check of a machine has tried none of its states.
  const report = emptyReport("check");
  report.session.state = "Completed";
  report.results = [
    { ...derived, propertyId: "m.pym#M/types-effects-outcomes" },
  ];
  const words = standingWords(standing(report, machine));
  assert.deepEqual(
    [words.rest, words.untried],
    [plain, "Behaviour of M not checked"],
  );
  // A run that was stopped says so beside what it had found.
  const stopped = emptyReport("verify");
  stopped.session.state = "Cancelled";
  stopped.diagnostics = [{ severity: "error" }];
  const both = standingWords(standing(stopped));
  assert.deepEqual(
    [both.faults, both.rest],
    ["one fault", "It stopped before its end"],
  );
  // An error that tells of a broken property is one fault, not two.
  const error = { severity: "error" };
  report.diagnostics = [error, { severity: "warning" }];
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
      looks: 1,
      notTried: [],
      unproven: 0,
      untried: [],
      by: undefined,
      samples: undefined,
      proven: undefined,
    },
  );
});
