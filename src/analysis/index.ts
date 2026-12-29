// SPDX-License-Identifier: MIT
import { partitionSelection } from "../reporting/selection.js";
import {
  loadProject,
  type Snapshot,
  type SourceOptions,
} from "../language/project.js";
import {
  typecheck,
  type MachineCheck,
  type ProjectIR,
} from "../semantic/core.js";
import { analyseContracts } from "./contracts.js";
import { analyseCosts } from "./cost.js";
import { guaranteeCheck } from "./feasibility.js";
import { compareRules } from "./rules.js";
import { repeatedWork } from "./repeated.js";
import { analyseOwnership } from "./ownership.js";
import { localReport, type Report } from "../reporting/report.js";
import type { AnalysisProgress } from "../shared/protocol.js";
export function analyseFile(
  file: string,
  notify: (message: AnalysisProgress) => void = () => {},
  options: SourceOptions & { machineCheck?: MachineCheck } = {},
): {
  ir: ReturnType<typeof typecheck>;
  report: ReturnType<typeof localReport>;
} {
  const start = performance.now();
  const snapshot = loadProject(file, options);
  notify({ kind: "snapshot", value: snapshot });
  const parsed = performance.now();
  let typed = parsed;
  const { ir, report } = analyseSnapshot(
    snapshot,
    options.machineCheck,
    (ir, report) => {
      notify({
        kind: "partial",
        value: partitionSelection(ir, {
          ...report,
          diagnostics: [...report.diagnostics],
          results: [...report.results],
        }),
      });
      typed = performance.now();
    },
  );
  Object.assign(report.measurements, ir.measurements, {
    loadParseMs: parsed - start,
    typecheckMs: typed - parsed,
    localAnalysisMs: performance.now() - typed,
    totalLocalMs: performance.now() - start,
  });
  return { ir, report: partitionSelection(ir, report) };
}
/** All that is found in a design without running it, of all its files. */
export function analyseSnapshot(
  snapshot: Snapshot,
  machineCheck?: MachineCheck,
  onLocal?: (ir: ProjectIR, report: Report) => void,
): { ir: ProjectIR; report: Report } {
  const ir = typecheck(snapshot, machineCheck);
  const guaranteesPossible = guaranteeCheck(ir);
  const report = localReport(ir, guaranteesPossible);
  onLocal?.(ir, report);
  const contracts = analyseContracts(ir, guaranteesPossible),
    costs = analyseCosts(ir, guaranteesPossible),
    copies = compareRules(ir),
    ownership = analyseOwnership(ir),
    repeated = repeatedWork(ir);
  report.results.push(
    ...contracts,
    ...costs,
    ...copies,
    ...ownership,
    ...repeated,
  );
  report.diagnostics = [
    ...ir.diagnostics,
    ...report.diagnostics.filter((d) => !ir.diagnostics.includes(d)),
    ...contracts.flatMap((x) => x.diagnostics),
    ...costs.flatMap((x) => x.diagnostics),
    ...copies.flatMap((x) => x.diagnostics),
    ...ownership.flatMap((x) => x.diagnostics),
    ...repeated.flatMap((x) => x.diagnostics),
  ];
  return { ir, report };
}
