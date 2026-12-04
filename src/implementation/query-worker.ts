// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import type { ObservedGraph } from "./schema.js";
import type { QueryWorkerData, QueryWorkerMessage } from "./query-runner.js";
import { errorMessage } from "../shared/error-message.js";
import { declarationTypeInventory } from "../studio/declaration-type-inventory.js";
import { parentPort, workerData } from "node:worker_threads";
import {
  decodeImplementation,
  implementationPage,
  implementationDetail,
} from "./workspace.js";
import {
  compareImplementationLink,
  comparisonWorkingGraph,
} from "./comparison.js";
const data = workerData as QueryWorkerData;
const post = (message: QueryWorkerMessage) => parentPort!.postMessage(message);
let decodedGraphs = 0;
const sample = (
  phase: string,
  graphs: (ObservedGraph | null | undefined)[] = [],
) => {
  const unique = [...new Set(graphs.filter((g): g is ObservedGraph => !!g))];
  if (data.measureWorkingSet)
    post({
      kind: "working-set",
      sample: {
        phase,
        decodedGraphs,
        workingNodes: unique.reduce((n, g) => n + g.nodes.length, 0),
        workingEdges: unique.reduce((n, g) => n + g.edges.length, 0),
        heapUsedBytes: process.memoryUsage().heapUsed,
      },
    });
};
try {
  post({ kind: "ready" });
  if (data.kind === "type-inventory") {
    post({
      result: declarationTypeInventory(data.root, data.inputs, data.warnings),
    });
  } else {
    const plan = decodeImplementation(data.plan, false);
    const code = data.code ? decodeImplementation(data.code) : null;
    if (code?.graph) decodedGraphs++;
    if (data.kind === "comparison" && code)
      code.graph = comparisonWorkingGraph(code.graph, data.options.nodeId);
    sample("code-decoded", [code?.graph]);
    if (data.kind === "comparison") {
      // The selected revision and baseline often contain identical observation
      // parts. Reuse only exact path/text equality; matching revision IDs alone
      // cannot establish equality or justify skipping validation.
      const codeData = data.code,
        baselineData = data.baseline;
      const sameObservation =
        code &&
        codeData &&
        baselineData &&
        codeData.documents.length === baselineData.documents.length &&
        codeData.documents.every((d, i) => {
          const other = baselineData.documents[i]!;
          return d.path === other.path && d.text === other.text;
        });
      const baseline = baselineData
        ? sameObservation
          ? {
              ...decodeImplementation(baselineData, false),
              graph: code.graph,
            }
          : decodeImplementation(baselineData)
        : null;
      if (baseline?.graph && !sameObservation) decodedGraphs++;
      if (baseline && !sameObservation)
        baseline.graph = comparisonWorkingGraph(
          baseline.graph,
          data.options.nodeId,
        );
      sample("baseline-decoded", [code?.graph, baseline?.graph]);
      const result = compareImplementationLink(
        plan,
        code,
        baseline,
        data.options,
        data.baselineUnavailable,
      );
      sample("comparison-complete", [code?.graph, baseline?.graph]);
      post({ result: { ...result, reviewAllowed: false } });
    } else {
      const result = implementationPage(plan, code, data.options);
      const detail = data.options.detailId
        ? implementationDetail(
            plan,
            code,
            data.options.mode,
            data.options.detailId,
            data.options.characterOffset ?? 0,
          )
        : null;
      post({ result: { ...result, detail } });
    }
  }
} catch (error) {
  post({ error: errorMessage(error) });
}
