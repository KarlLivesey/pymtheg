// SPDX-License-Identifier: MIT
/** Whether an imported catalogue's call edges agree with the signatures they
 * call. Each catalogue function with call edges is modelled
 * (`recordModel`) and the model is type-checked; each edge argument is then
 * one row:
 *
 * - `disagrees`: the checker reports an error on the bound argument (the
 *   value bound has a type the callee's parameter does not take);
 * - `agrees`: the argument is bound and the checker reports nothing on it;
 * - `unresolved`: the model could not bind it (no binding, a binding to no
 *   value of the caller, an edge to no definition, a step that is not a
 *   call), with its reason. Unresolved is never a pass.
 *
 * An error in the model outside every bound argument is a disagreement of
 * the function itself. The rules are the language's own type rules; none
 * names a catalogue. */
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { loadProject } from "../language/project.js";
import { typecheck } from "../semantic/core.js";
import { readStoreIndexAsync } from "../architecture/store.js";
import { StudioError } from "./errors.js";
import * as architectureAccess from "./service-architecture-access.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import { recordModel } from "./service-record-model.js";

export type Agreement = "agrees" | "disagrees" | "unresolved";

/** One argument of one call edge. */
export interface ContractRow {
  /** The calling function's and the callee's record IDs (the callee's is
   * `unresolved:<name>` when no record defines it). */
  from: string;
  to: string;
  step: number;
  /** The callee's parameter, or a binding's name for no parameter. */
  parameter: string;
  /** The caller's value bound to it, if any. */
  bound?: string;
  agreement: Agreement;
  /** The checker's messages (disagrees) or why it is unresolved. */
  reasons: string[];
}

/** One catalogue function's call edges. */
export interface FunctionContracts {
  id: string;
  key: string;
  document: string;
  /** The caller's and each callee's content hashes, as checked. */
  contentHash: string;
  callees: Record<string, string>;
  rows: ContractRow[];
  /** Errors in the model on no bound argument: the function disagrees. */
  errors: string[];
  /** Facts the model withholds outside the rows (the catalogue gives no
   * type, no result step, an unread field). */
  unresolved: { where: string; what: string }[];
}

export interface CatalogueContracts {
  revision: string;
  /** Catalogue functions with call edges, in index order. */
  totalFunctions: number;
  offset: number;
  functions: FunctionContracts[];
  /** Rows on this page by agreement; a function with errors counts as one
   * disagreement. */
  counts: Record<Agreement, number>;
}

const modelFile = "record-model.pym";
const isLink = (path: string) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};
/** At most this many functions are modelled and checked per page. */
export const contractsPageLimit = 20;

export async function catalogueContracts(
  architecture: ArchitectureAccess,
  revision: string,
  offset: number,
  limit: number,
): Promise<CatalogueContracts> {
  const store = await architectureAccess.open(architecture),
    index = store ? await readStoreIndexAsync(store, revision) : undefined;
  if (!store || !index)
    throw new StudioError(404, "Architecture revision not found");
  const callers = new Set(
    index.edges
      .filter((e) => e.pointer[2] === "edges" || e.pointer[2] === "calls")
      .map((e) => e.from),
  );
  // Only an imported catalogue's functions (`["functions", i]`), as the
  // model takes them.
  const functions = index.entities.filter(
    (e) =>
      callers.has(e.id) &&
      e.kind === "function" &&
      e.pointer.length === 2 &&
      e.pointer[0] === "functions",
  );
  const entities = new Map(index.entities.map((e) => [e.id, e]));
  const root = realpathSync(architecture.root);
  // The model is a buffer at a path nothing in the project holds (a file
  // or link there would be read instead), named record-model.pym in output.
  let file = join(root, modelFile);
  for (let n = 2; existsSync(file) || isLink(file); n++)
    file = join(root, `record-model-${n}.pym`);
  const page = functions.slice(
    offset,
    offset + Math.min(limit, contractsPageLimit),
  );
  const counts: Record<Agreement, number> = {
    agrees: 0,
    disagrees: 0,
    unresolved: 0,
  };
  const checked: FunctionContracts[] = [];
  for (const entity of page) {
    const model = await recordModel(architecture, index.id, entity.id);
    const ir = typecheck(
      loadProject(file, { buffers: { [file]: model.source }, root }),
    );
    const errors = ir.diagnostics.filter(
      (d) => d.severity === "error" && d.span.file === file,
    );
    // A message names the model's types by its file: named as the model
    // section names it, never by a machine path.
    const said = (d: (typeof errors)[number]) =>
      `${d.code}: ${d.message.replaceAll(file, modelFile)}`;
    const claimed = new Set<(typeof errors)[number]>();
    const rows: ContractRow[] = [];
    for (const step of model.steps) {
      if (step.unresolved) {
        rows.push({
          from: entity.id,
          to: step.to,
          step: step.step,
          parameter: "",
          agreement: "unresolved",
          reasons: [step.unresolved],
        });
        continue;
      }
      for (const arg of step.arguments) {
        const row: ContractRow = {
          from: entity.id,
          to: step.to,
          step: step.step,
          parameter: arg.parameter,
          ...(arg.bound !== null ? { bound: arg.bound } : {}),
          agreement: "unresolved",
          reasons: arg.reason ? [arg.reason] : [],
        };
        const span = arg.span;
        if (span) {
          const on = errors.filter(
            (d) => d.span.start < span.end && d.span.end > span.start,
          );
          on.forEach((d) => claimed.add(d));
          row.agreement = on.length ? "disagrees" : "agrees";
          row.reasons = on.map(said);
        }
        rows.push(row);
      }
    }
    const elsewhere = errors.filter((d) => !claimed.has(d)).map(said);
    for (const row of rows) counts[row.agreement]++;
    if (elsewhere.length) counts.disagrees++;
    const reasons = new Set(
      rows.flatMap((r) => (r.agreement === "unresolved" ? r.reasons : [])),
    );
    checked.push({
      id: entity.id,
      key: entity.key,
      document: entity.document,
      contentHash: entity.contentHash,
      callees: Object.fromEntries(
        model.steps.flatMap((s) => {
          const callee = entities.get(s.to);
          return callee ? [[callee.id, callee.contentHash]] : [];
        }),
      ),
      rows,
      errors: elsewhere,
      unresolved: model.unresolved.filter((u) => !reasons.has(u.what)),
    });
  }
  return {
    revision: index.id,
    totalFunctions: functions.length,
    offset,
    functions: checked,
    counts,
  };
}
