// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { reportStatus, uncheckedMachines } from "../dist/reporting/status.js";
import { emptyReport } from "../dist/reporting/report.js";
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
