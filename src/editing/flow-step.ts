// SPDX-License-Identifier: MIT
/** A step of a flow by its place, and what else it could call. */
import { analyseSnapshot } from "../analysis/index.js";
import { blocks, nodeKey, type Stmt } from "../language/ast.js";
import { callable, type ProjectIR } from "../semantic/core.js";
import { samePlace } from "../semantic/core-types.js";
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import { copyWith } from "./design-copy.js";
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
 * Lets the call at `at` call something else. What is given to an input of the
 * same name stays if it may stand there, and that the check says of a copy;
 * every other input becomes an open question.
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
    before = was && callable(was) ? was.params : [];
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
  const { binding } = step,
    isUsed =
      binding !== null &&
      [...ir.localWords.values()].some(
        ({ of, own }) =>
          !own && samePlace(of, { name: binding, span: step.span }),
      );
  const keeps = binding !== null && (isUsed || to.result.name !== "Unit");
  /** By the name of the input, what is given to it and stays. */
  const kept = new Map(
    before.flatMap((p, i) => {
      const arg = step.args[i];
      return arg && to.params.some((input) => input.name === p.name)
        ? [[p.name, arg.expr.span] as const]
        : [];
    }),
  );
  const old = kept.size ? analyseSnapshot(ir.snapshot).report.diagnostics : [];
  for (;;) {
    // Where in the copy each that stays then stands.
    const stands = new Map<string, number>();
    let text = `${name}(`;
    for (const [i, input] of to.params.entries()) {
      const given = kept.get(input.name);
      text += `${i ? ", " : ""}${input.mode === "value" ? "" : `${input.mode} `}`;
      if (given) stands.set(input.name, span.start + text.length);
      text += given
        ? written(given)
        : `unknown ${JSON.stringify(`Choose ${input.name}`)}`;
    }
    text += `)${keeps ? ` as ${binding}` : ""};`;
    const edit = { span, before: written(span), text };
    if (!kept.size) return { edits: [edit] };
    const now = copyWith(ir, source, [edit]).check().report.diagnostics;
    /** The errors in what is given, each by its place in there. */
    const within = (
      found: readonly Finding[],
      start: number,
      { start: from, end }: Span,
    ) =>
      found
        .filter(
          ({ severity, span: at }) =>
            severity === "error" &&
            at.file === span.file &&
            at.start >= start &&
            at.end <= start + end - from,
        )
        .map(({ code, span: at }) => `${code} ${at.start - start}`);
    const unfit = [...stands].filter(([input, start]) => {
      const given = kept.get(input)!,
        known = within(old, given.start, given);
      return within(now, start, given).some((one) => !known.includes(one));
    });
    if (!unfit.length) return { edits: [edit] };
    for (const [input] of unfit) kept.delete(input);
  }
}
