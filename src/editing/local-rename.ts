// SPDX-License-Identifier: MIT
/** Another name for what a flow is given or keeps, a first one, or none. */
import { analyseSnapshot } from "../analysis/index.js";
import { nodeKey } from "../language/ast.js";
import { lex } from "../language/lexer.js";
import type { ProjectIR } from "../semantic/core.js";
import { samePlace, type LocalWord } from "../semantic/core-types.js";
import type { Span } from "../shared/identity.js";
import { lineOf } from "../shared/lines.js";
import { copyWith, newFindings } from "./design-copy.js";
import { stepAt, type StepEdit } from "./flow-step.js";
import type { SourceChange } from "./source-edit.js";

/** Gives the local named at `at` another name, wherever it is used. */
export function renameLocal(ir: ProjectIR, at: Span, to: string): StepEdit {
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
export function keepResult(ir: ProjectIR, at: Span, to: string): StepEdit {
  const refused = (why: string, where = at) => ({ refused: why, at: where });
  const step = stepAt(ir, at);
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

/**
 * No rule says which names will do: the edits are made on a copy, and there
 * every use has to lead to the same declaration, every other name to its own,
 * and the check may find nothing that it did not find before: a clean-up can
 * mean two of one name, and only one would be renamed. `place` is where the
 * one that is to be called `to` is declared.
 */
function tried(
  ir: ProjectIR,
  at: Span,
  to: string,
  place: Span,
  edits: SourceChange[],
): StepEdit {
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

  const copy = copyWith(ir, source, edits),
    { moved, inOrder, unread } = copy;
  // No line is added or taken away: one in the copy is the same in the design.
  const line = (span: Span) => {
    const at = copy.lineOf(span);
    return at === undefined ? "" : ` (line ${at})`;
  };
  /** A place of the copy, as near as the design has it: its line. */
  const back = (span: Span): Span => {
    const at = copy.lineOf(span),
      start = at === undefined ? 0 : source.lines[at - 1]!;
    return at === undefined ? span : { file, start, end: start };
  };
  // It could be read before, and only this word is another one.
  if (unread)
    return refuse(`${to} is a word of the language.`, back(unread.span));
  const { ir: checked, report } = copy.check();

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
  const before = analyseSnapshot(ir.snapshot).report.diagnostics;
  // A name that covers an outcome hides what else is wrong: that comes to
  // light with a right one, and was so before.
  const isMended = before.some(
    ({ about, span }) =>
      about?.kind === "covers-outcome" &&
      edits.some((edit) => nodeKey(edit.span) === nodeKey(span)),
  );
  const [found] = newFindings(before, report.diagnostics, moved).filter(
    ({ code }) => !isMended || code === "N001",
  );
  if (!found) return { edits: inOrder };
  const other = [...checked.localWords.values()].find(
    (one) =>
      one.own &&
      one.of.name === to &&
      !isOurs(one) &&
      [found.span, ...found.related].some((span) =>
        samePlace(one.of, { name: to, span }),
      ),
  );
  return other
    ? taken(other.word)
    : refuse(
        `${to ? `With ${to}` : "Then"} the check finds: ${found.message}${line(found.span)}`,
        back(found.span),
      );
}
