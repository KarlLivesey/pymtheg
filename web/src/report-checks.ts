// SPDX-License-Identifier: MIT
import type { Report } from "../../src/reporting/report";
import {
  entryCheck,
  searchDomain,
} from "../../src/reporting/search-comparison";
import { recordedEvents } from "./recorded-events";

export function reportEvents(report: Report) {
  const domain = searchDomain(report);
  return domain && recordedEvents(domain);
}

// An export has no Studio request. Recover the check labels, even when
// deadlock freedom is unresolved. Only the report supplies the verdict.
export function importedChecks(report: Report) {
  if (report.session.requested !== "verify") return {};
  const cover = reportEvents(report)?.required?.row.name;
  const deadlock = entryCheck(report, "/deadlock-free");
  return {
    ...(cover ? { cover } : {}),
    ...(deadlock?.analysisKind === "behaviour" &&
    deadlock.method === "finite_model_check"
      ? { deadlockFree: true }
      : {}),
  };
}
