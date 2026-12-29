// SPDX-License-Identifier: MIT
/** A step of a flow by its place, and what else it could call. */
import { blocks, nodeKey, type Param, type Stmt } from "../language/ast.js";
import { callable, typeKey, type ProjectIR } from "../semantic/core.js";
import { samePlace } from "../semantic/core-types.js";
import type { Span } from "../shared/identity.js";
import type { SourceChange } from "./source-edit.js";

export type StepEdit =
  /** In the order of the text. */
  | { edits: SourceChange[] }
  /** Why not, and where one sees it. */
  | { refused: string; at: Span };

/** The innermost step that stands at `at`. */
export function stepAt(ir: ProjectIR, at: Span): Stmt | undefined {
  const find = (body: readonly Stmt[]): Stmt | undefined => {
    const s = body.find(
      ({ span }) => span.start <= at.start && at.end <= span.end,
    );
    return s && (blocks(s).map(find).find(Boolean) ?? s);
  };
  return ir.declarations
    .filter(callable)
    .filter(({ span }) => span.file === at.file)
    .flatMap(({ body, cancel }) => [body, cancel])
    .map((body) => (body ? find(body) : undefined))
    .find(Boolean);
}

/** What something visible in a file is, if a flow can call it by that name. */
export function calledBy(ir: ProjectIR, file: string, name: string) {
  const ids = ir.visibleSymbols.get(file)?.get(name) ?? [],
    d = ids.length === 1 ? ir.symbols.get(ids[0]!) : undefined;
  return d && callable(d) && d.kind !== "rule" ? d : undefined;
}

/**
 * Lets the call at `at` call something else. An input of the same name and
 * type stays as it is written; every other one becomes an open question.
 */
export function callInstead(ir: ProjectIR, at: Span, name: string): StepEdit {
  const refused = (why: string) => ({ refused: why, at }),
    step = stepAt(ir, at),
    source = ir.snapshot.sources.find(({ file }) => file === at.file);
  if (step?.kind !== "invoke" || !step.nameSpan || !source)
    return refused("No call stands here.");
  if (step.name === name) return { edits: [] };
  const to = calledBy(ir, at.file, name);
  if (!to) return refused(`${name} is not there to be called.`);
  const id = ir.info.get(nodeKey(step.span))?.target,
    was = id ? ir.symbols.get(id) : undefined,
    before = was && callable(was) ? was : undefined;
  const written = ({ start, end }: Span) => source.text.slice(start, end);
  const span = { ...step.span, start: step.nameSpan.start };
  // What is written again loses a note that stands between its parts.
  const between = step.args.reduceRight(
    (text, { expr: { span: arg } }) =>
      text.slice(0, arg.start - span.start) + text.slice(arg.end - span.start),
    written(span),
  );
  if (between.includes("//"))
    return refused("A note stands inside this call. Change it in Text.");
  const typeOf = ({ type }: Param) => {
    const t = ir.types.get(nodeKey(type.span));
    return t && t.kind !== "error" ? typeKey(t) : undefined;
  };
  // `T` of one is not `T` of another.
  const isComparable =
    before && !before.typeParams?.length && !to.typeParams?.length;
  const args = to.params.map((input) => {
    const index = isComparable
        ? before.params.findIndex(
            (p) =>
              p.name === input.name &&
              typeOf(p) !== undefined &&
              typeOf(p) === typeOf(input),
          )
        : -1,
      kept = index < 0 ? undefined : step.args[index];
    return (
      (input.mode === "value" ? "" : `${input.mode} `) +
      (kept
        ? written(kept.expr.span)
        : `unknown ${JSON.stringify(`Choose ${input.name}`)}`)
    );
  });
  const { binding } = step,
    isUsed =
      binding !== null &&
      [...ir.localWords.values()].some(
        ({ of, own }) =>
          !own && samePlace(of, { name: binding, span: step.span }),
      );
  const keeps = binding !== null && (isUsed || to.result.name !== "Unit");
  return {
    edits: [
      {
        span,
        before: written(span),
        text: `${name}(${args.join(", ")})${keeps ? ` as ${binding}` : ""};`,
      },
    ],
  };
}
