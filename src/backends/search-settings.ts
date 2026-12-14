// SPDX-License-Identifier: MIT
import type { ExploreRequest } from "../behaviour/explore-runner.js";
import { flowStateLimit } from "../behaviour/flow-scope.js";
import { portableSourcePath } from "../reporting/source-digest.js";
import type { ProjectIR } from "../semantic/core.js";
import { hash } from "../shared/identity.js";
import { sortedJson } from "../shared/order.js";

/** Compare alongside sourceDigest. Use the resolved entry and actual worker
 * settings so a scope file and inline scope have the same identity. */
export function searchSettingsDigest(
  ir: ProjectIR,
  entry: string,
  request: ExploreRequest,
  timeoutMs: number | undefined,
) {
  const portable = portableSourcePath(ir.snapshot.sources);
  if (!portable) return;
  const { model, method, options } = request;
  const flow = model.flow?.scope;
  const scope = flow
    ? {
        inputs: flow.inputs ?? {},
        results: flow.results ?? {},
        maxStates: flowStateLimit(flow),
      }
    : { domains: model.bounds, assumptions: model.assumptions };
  return hash(
    sortedJson({
      entry: portable(entry),
      method,
      options,
      timeoutMs,
      scope,
    }),
  );
}
