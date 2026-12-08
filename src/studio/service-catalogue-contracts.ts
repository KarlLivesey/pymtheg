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
import type { ArchitectureAccess } from "./service-architecture-access.js";
import { storeBranchOf } from "../architecture/store.js";
import {
  modelContext,
  recordModelIn,
  type ModelStep,
} from "./service-record-model.js";

export type Agreement = "agrees" | "disagrees" | "unresolved";

/** One role of one call edge: an argument, the call itself when no
 * argument can be checked (no callee, not a call), or the function's own
 * result (step 0). */
export interface ContractRow {
  /** The calling function's and the callee's record IDs (the callee's is
   * `unresolved:<name>` when no record defines it). */
  from: string;
  to: string;
  step: number;
  role: "argument" | "call" | "result";
  /** The edge's kind as the catalogue gives it (`call` unless it says). */
  kind: string;
  /** A call the catalogue does not name statically: an edge of another
   * kind, or a callee written as an expression. Always unresolved. */
  dynamic?: true;
  /** The callee's parameter, or a binding's name for no parameter. */
  parameter: string;
  /** The caller's value bound to it, if any. */
  bound?: string;
  /** The parameter's type, and the bound value's type and source (a
   * parameter of the caller or an earlier step's result), as the model
   * names them; for a result row, the result's type. */
  type?: string;
  value?: ModelStep["arguments"][number]["value"];
  agreement: Agreement;
  /** The checker's messages (disagrees) or why it is unresolved. */
  reasons: string[];
}

/** One catalogue function's call edges. */
export interface FunctionContracts {
  id: string;
  key: string;
  document: string;
  /** The caller's and each callee's content hashes, and the digest of the
   * caller's document, as checked. */
  contentHash: string;
  documentHash: string;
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
  /** The separate branch the revision is the tip of, or null on the
   * current version's line. */
  branch: { id: string; label: string; reviewed: boolean } | null;
  /** Catalogue functions with call edges, in index order. */
  totalFunctions: number;
  offset: number;
  functions: FunctionContracts[];
  /** Rows on this page by agreement; a function with errors counts as one
   * disagreement. */
  counts: Record<Agreement, number>;
  /** Dynamic rows on this page (counted as unresolved too). */
  dynamic: number;
}

/** A callee written as a name or path (`svc.load`, `crate::run`, `x.y-z`);
 * anything else is an expression the catalogue evaluates at run time. */
const namePath = /^[\p{L}\p{N}_$]+(?:(?:\.|::|-)[\p{L}\p{N}_$]+)*$/u;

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
  // One read of the revision for the page: every model shares it.
  const context = await modelContext(architecture, revision);
  const { index, entities } = context;
  // Only an imported catalogue's functions (`["functions", i]`), as the
  // model takes them.
  if (!context.callers) {
    context.callers = [];
    for (const e of index.entities())
      if (
        context.calls.has(e.id) &&
        e.kind === "function" &&
        e.pointer.length === 2 &&
        e.pointer[0] === "functions"
      )
        context.callers.push(e);
  }
  const functions = context.callers;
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
  let dynamic = 0;
  const checked: FunctionContracts[] = [];
  const documentHashes = new Map(index.documents.map((d) => [d.path, d.hash]));
  const branch = storeBranchOf(context.store, index.id);
  for (const entity of page) {
    const model = recordModelIn(context, entity.id);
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
      const edge = {
        from: entity.id,
        to: step.to,
        step: step.step,
        kind: step.kind,
      };
      // Decided before the callee is looked at: an expression callee is
      // dynamic even when a record happens to have that text as its ID.
      const dynamic = step.kind !== "call" || !namePath.test(step.callee);
      if (step.unresolved || dynamic) {
        rows.push({
          ...edge,
          role: "call",
          ...(dynamic ? { dynamic } : {}),
          parameter: "",
          agreement: "unresolved",
          reasons: [
            step.unresolved ??
              `${step.callee}: written as an expression, not a name; its callee is known only at run time`,
          ],
        });
        // The model's findings on its arguments are not this call's.
        for (const arg of step.arguments)
          for (const d of errors)
            if (
              arg.span &&
              d.span.start < arg.span.end &&
              d.span.end > arg.span.start
            )
              claimed.add(d);
        continue;
      }
      for (const arg of step.arguments) {
        const row: ContractRow = {
          ...edge,
          role: "argument",
          parameter: arg.parameter,
          ...(arg.bound !== null ? { bound: arg.bound } : {}),
          ...(arg.type ? { type: arg.type } : {}),
          ...(arg.value ? { value: arg.value } : {}),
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
    // The function's own result, when no step is known to produce it.
    if (model.returns.unresolved)
      rows.push({
        from: entity.id,
        to: entity.id,
        step: 0,
        role: "result",
        kind: "result",
        parameter: "",
        type: model.returns.type,
        agreement: "unresolved",
        reasons: [model.returns.unresolved],
      });
    const elsewhere = errors.filter((d) => !claimed.has(d)).map(said);
    for (const row of rows) {
      counts[row.agreement]++;
      if (row.dynamic) dynamic++;
    }
    if (elsewhere.length) counts.disagrees++;
    const reasons = new Set(
      rows.flatMap((r) => (r.agreement === "unresolved" ? r.reasons : [])),
    );
    checked.push({
      id: entity.id,
      key: entity.key,
      document: entity.document,
      contentHash: entity.contentHash,
      documentHash: documentHashes.get(entity.document) ?? "",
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
    branch: branch && {
      id: branch.id,
      label: branch.label,
      reviewed: branch.reviewed,
    },
    totalFunctions: functions.length,
    offset,
    functions: checked,
    counts,
    dynamic,
  };
}
