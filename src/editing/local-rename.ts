// SPDX-License-Identifier: MIT
/** Another name for what a flow is given or keeps, a first one, or none. */
import { blocks, nodeKey, type Stmt } from "../language/ast.js";
import { lex } from "../language/lexer.js";
import { parse } from "../language/parser.js";
import type { Source } from "../language/project.js";
import { callable, typecheck, type ProjectIR } from "../semantic/core.js";
import { samePlace, type LocalWord } from "../semantic/core-types.js";
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import { lineOf, lineStarts } from "../shared/lines.js";
import type { SourceChange } from "./source-edit.js";

export type LocalRename =
  /** In the order of the text. */
  | { edits: SourceChange[] }
  /** Why not, and where one sees it. */
  | { refused: string; at: Span };

/** Gives the local named at `at` another name, wherever it is used. */
export function renameLocal(ir: ProjectIR, at: Span, to: string): LocalRename {
  const all = [...ir.localWords.values()],
    of = all.find(
      ({ word }) =>
        word.file === at.file && word.start <= at.start && at.end <= word.end,
    )?.of;
  if (!of)
    return { refused: "No name of an input or a kept value stands here.", at };
  const words = all.filter((one) => samePlace(one.of, of));
  if (!words.some(({ own }) => own))
    return { refused: `${of.name} cannot be given another name here.`, at };
  if (to === of.name) return { edits: [] };
  return tried(
    ir,
    at,
    to,
    of.span,
    words.map(({ word }) => ({ span: word, before: of.name, text: to })),
  );
}

/** Keeps what the call at `at` gives back under a name, or under none. */
export function keepResult(ir: ProjectIR, at: Span, to: string): LocalRename {
  const refused = (why: string, where = at) => ({ refused: why, at: where });
  const find = (body: readonly Stmt[]): Stmt | undefined => {
    const s = body.find(
      ({ span }) => span.start <= at.start && at.end <= span.end,
    );
    return s && (blocks(s).map(find).find(Boolean) ?? s);
  };
  const step = ir.declarations
    .filter(callable)
    .filter(({ span }) => span.file === at.file)
    .flatMap(({ body, cancel }) => [body, cancel])
    .map((body) => body && find(body))
    .find(Boolean);
  if (step?.kind !== "invoke") return refused("No call stands here.");
  if (step.bindingSpan && to) return renameLocal(ir, step.bindingSpan, to);
  if (!step.bindingSpan)
    return to
      ? tried(ir, at, to, step.span, [
          {
            // Before the semicolon.
            span: { ...step.span, start: step.span.end - 1 },
            before: ";",
            text: ` as ${to};`,
          },
        ])
      : { edits: [] };
  const name = step.binding!,
    place = { name, span: step.span },
    used = [...ir.localWords.values()].find(
      (one) => !one.own && samePlace(one.of, place),
    );
  if (used)
    return refused(`${name} is still used${lineIn(ir, used.word)}.`, used.word);
  const before = ir.snapshot.sources
    .find(({ file }) => file === at.file)!
    .text.slice(step.span.start, step.bindingSpan.end);
  const kept = /\s*\bas\s+\w+$/.exec(before);
  if (!kept)
    return refused("A note stands beside the name. Change it in Text.");
  return tried(ir, at, "", step.span, [
    {
      span: { ...step.bindingSpan, start: step.span.start + kept.index },
      before: kept[0],
      text: "",
    },
  ]);
}

const lineIn = (ir: ProjectIR, { file, start }: Span) => {
  const source = ir.snapshot.sources.find((one) => one.file === file);
  return source ? ` (line ${lineOf(source.lines, start)})` : "";
};

/** The errors one design has more of than another, by their codes. */
function newErrors(before: readonly Finding[], after: readonly Finding[]) {
  const left = new Map<string, number>();
  for (const { code, severity } of before)
    if (severity === "error") left.set(code, (left.get(code) ?? 0) + 1);
  return after.filter(({ code, severity }) => {
    if (severity !== "error") return false;
    const n = left.get(code) ?? 0;
    left.set(code, n - 1);
    return n <= 0;
  });
}

/**
 * No rule says which names will do: the edits are made on a copy, and there
 * every use has to lead to the same declaration, and every other name to its
 * own. `place` is where the one that is to be called `to` is declared.
 */
function tried(
  ir: ProjectIR,
  at: Span,
  to: string,
  place: Span,
  edits: SourceChange[],
): LocalRename {
  const { file } = at,
    refuse = (refused: string, where = at) => ({ refused, at: where }),
    source = ir.snapshot.sources.find((one) => one.file === file)!;
  if (source.recovered)
    return refuse(
      "A part of this design cannot be read yet, and the name may be used there. Mend that first.",
    );
  const [name, end] = lex(file, to).tokens;
  if (
    to &&
    (name?.kind !== "id" ||
      name.text !== to ||
      end?.kind !== "eof" ||
      to === "_")
  )
    return refuse(
      "A name begins with a letter or _, and has only letters, digits and _.",
    );

  const inOrder = [...edits].sort((a, b) => a.span.start - b.span.start);
  /** Where a place of the design is in the copy. */
  const moved = (span: Span): Span => {
    if (span.file !== file) return span;
    const by = (offset: number) =>
      inOrder
        .filter((edit) => edit.span.start < offset)
        .reduce(
          (n, { before, text }) => n + text.length - before.length,
          offset,
        );
    return { ...span, start: by(span.start), end: by(span.end) };
  };
  let text = source.text;
  for (const { span, text: put } of [...inOrder].reverse())
    text = text.slice(0, span.start) + put + text.slice(span.end);
  const parsed = parse(file, text),
    lines = lineStarts(text);
  // No line is added or taken away: one in the copy is the same in the design.
  const line = (span: Span) =>
    span.file === file ? ` (line ${lineOf(lines, span.start)})` : "";
  /** A place of the copy, as near as the design has it: its line. */
  const back = (span: Span): Span => {
    if (span.file !== file) return span;
    const start = source.lines[lineOf(lines, span.start) - 1]!;
    return { file, start, end: start };
  };
  const unread = parsed.diagnostics[0];
  if (unread)
    return refuse(
      `With ${to} the design cannot be read any more${line(unread.span)}.`,
      back(unread.span),
    );
  const copy: Source = { ...source, text, lines, parsed };
  const checked = typecheck({
    ...ir.snapshot,
    sources: ir.snapshot.sources.map((one) => (one === source ? copy : one)),
  });

  const taken = (span: Span) =>
    refuse(`${to} is taken here already${line(span)}.`, back(span));
  const ours = { name: to, span: moved(place) },
    isOurs = ({ of }: LocalWord) => samePlace(of, ours);
  const expected = new Set<string>();
  for (const { word, of } of ir.localWords.values()) {
    const key = nodeKey(moved(word)),
      span = moved(of.span),
      isRenamed = edits.some((edit) => nodeKey(edit.span) === nodeKey(word)),
      now = checked.localWords.get(key)?.of;
    // The one whose name is taken away: nothing uses it.
    if (!to && nodeKey(of.span) === nodeKey(place)) continue;
    expected.add(key);
    if (!now || !samePlace(now, { name: isRenamed ? to : of.name, span }))
      return taken(isRenamed && now ? now.span : span);
  }
  for (const [key, one] of checked.localWords)
    if (!expected.has(key) && !(one.own && isOurs(one)))
      return refuse(
        `${to} already means something else here${line(one.word)}.`,
        back(one.word),
      );
  const [error] = newErrors(
    typecheck(ir.snapshot).diagnostics,
    checked.diagnostics,
  );
  if (!error) return { edits: inOrder };
  const other = [...checked.localWords.values()].find(
    (one) =>
      one.own &&
      one.of.name === to &&
      !isOurs(one) &&
      [error.span, ...error.related].some((span) =>
        samePlace(one.of, { name: to, span }),
      ),
  );
  return other
    ? taken(other.word)
    : refuse(
        `${to ? `With ${to}` : "Then"} the check finds: ${error.message}${line(error.span)}`,
        back(error.span),
      );
}
