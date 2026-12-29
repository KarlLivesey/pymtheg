// SPDX-License-Identifier: MIT
/** One more line in a machine: something it keeps, that can happen or that
 * must hold, or one more change in what happens. What nobody has said yet
 * stays an open question in it. */
import { z } from "zod";
import type { Machine } from "../language/ast.js";
import { parse } from "../language/parser.js";
import type { ProjectIR } from "../semantic/core.js";
import type { Span } from "../shared/identity.js";
import { lineOf } from "../shared/lines.js";
import { copyWith, isName, newFindings, noName } from "./design-copy.js";
import type { StepEdit } from "./flow-step.js";
import type { SourceChange } from "./source-edit.js";

export const machineLineSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("event"), name: z.string() }),
  z.object({ kind: z.literal("invariant"), name: z.string() }),
  /** Yes or no; a number where it has a range. */
  z.object({
    kind: z.literal("state"),
    name: z.string(),
    range: z.object({ min: z.string(), max: z.string() }).optional(),
  }),
  /** What else changes in the event that stands there. */
  z.object({ kind: z.literal("change"), name: z.string() }),
]);
export type MachineLine = z.infer<typeof machineLineSchema>;

const open = (question: string) => `unknown ${JSON.stringify(question)}`;

/** What of the machine an event can still change. A list or one of several
 * is changed in its own way, and that is written in Text. */
export const leftToChange = (
  { states }: Machine,
  { updates }: Machine["events"][number],
): string[] =>
  states
    .filter(({ size, length }) => !size && !length)
    .map(({ name }) => name)
    .filter(
      (name) =>
        // Also where one of its fields is set: both at once cannot be.
        !updates.some(
          (one) => one.name === name || one.name.startsWith(`${name}.`),
        ),
    );

function sourceOf(
  line: Exclude<MachineLine, { kind: "change" }>,
  /** What stands in an event in which nothing changes yet. */
  nothing: string,
): string {
  const { kind, name } = line;
  if (kind === "event")
    return `event ${name} when ${open("When can this happen?")} {${nothing}}`;
  if (kind === "invariant")
    return `invariant ${name} = ${open("What must always hold?")};`;
  if (!line.range) return `state ${name}: Bool = false;`;
  const { min, max } = line.range;
  return `state ${name}: ${min.startsWith("-") ? "Int" : "Nat"} in ${min}..${max} = ${min};`;
}

/** What is kept is read in conditions, and there `true` is no name. */
const isRead = (file: string, name: string): boolean => {
  const { declarations, diagnostics } = parse(
      file,
      `rule read() -> Bool = ${name};`,
    ),
    [rule] = declarations;
  return (
    !diagnostics.length && rule?.kind === "rule" && rule.expr?.kind === "name"
  );
};

const isNumber = (end: string) => /^-?\d{1,15}$/.test(end);

/** Where one more line goes, and how lines are written there: nothing else of
 * the text is another one after it. */
function placesIn(text: string) {
  const newLine = text.includes("\r\n") ? "\r\n" : "\n";
  /** What stands before it in its line, if that is only space. */
  const indentAt = (at: number): string | undefined =>
    /(?:^|\n)([ \t]*)$/.exec(text.slice(0, at))?.[1];
  /** As the last thing before the bracket that ends at `end`. */
  const beforeEnd = (end: number, indent: string, line: string) => {
    const at = end - 1,
      own = indentAt(at);
    return own === undefined
      ? { at, put: `${/\s/.test(text[at - 1]!) ? "" : " "}${line} ` }
      : { at: at - own.length, put: indent + line + newLine };
  };
  /** After what ends at `end`. A note at the end of that line stays there. */
  const after = (end: number, indent: string, line: string) => {
    const rest = /^[ \t]*(\/\/[^\r\n]*)?(?=\r?\n)/.exec(text.slice(end));
    return rest
      ? { at: end + rest[0].length, put: newLine + indent + line }
      : { at: end, put: ` ${line}` };
  };
  return { newLine, indentAt, beforeEnd, after };
}
const step = "  ";

/** What was said of a new line that is not right. */
export type LinePart = "name" | "min" | "max";
/** The line put into the machine that stands at `at`; a change into the event
 * there. */
export function addLine(
  ir: ProjectIR,
  at: Span,
  line: MachineLine,
): StepEdit & { part?: LinePart } {
  const { name } = line,
    refuse = (refused: string, part?: LinePart, where = at) => ({
      refused,
      at: where,
      ...(part && { part }),
    }),
    source = ir.snapshot.sources.find(({ file }) => file === at.file);
  const machine = ir.declarations.find(
    (d): d is Machine =>
      d.kind === "machine" &&
      d.span.file === at.file &&
      d.span.start <= at.start &&
      at.end <= d.span.end,
  );
  if (!source || !machine) return refuse("No machine stands here.");
  if (source.recovered)
    return refuse("A part of this design cannot be read yet. Mend that first.");
  const { newLine, indentAt, beforeEnd, after } = placesIn(source.text),
    around = indentAt(machine.span.start) ?? "";
  const putIn = ({ at, put }: { at: number; put: string }): SourceChange => ({
    span: { file: source.file, start: at, end: at },
    before: "",
    text: put,
  });
  if (line.kind === "change") {
    const event = machine.events.find(({ span }) => span.start === at.start);
    if (!event || !leftToChange(machine, event).includes(name))
      return refuse(`${name} cannot be changed here.`);
    const last = event.updates.at(-1),
      own = indentAt(event.span.start) ?? around + step,
      indent =
        (last && indentAt(last.span.start)) ??
        own + (own.slice(around.length) || step);
    const change = `${name} = ${open(`What does ${name} become?`)};`;
    return { edits: [putIn(beforeEnd(event.span.end, indent, change))] };
  }
  if (!isName(source.file, name)) return refuse(noName, "name");
  const { params = [], states, events, invariants, liveness = [] } = machine,
    taken = [params, states, events, invariants, liveness]
      .flat()
      .find((one) => one.name === name);
  if (taken)
    return refuse(
      `${name} is taken here already (line ${lineOf(source.lines, taken.span.start)}).`,
      "name",
      taken.span,
    );
  if (line.kind === "state" && !isRead(source.file, name))
    return refuse(`${name} is a word of the language.`, "name");
  if (line.kind === "state" && line.range) {
    const { min, max } = line.range,
      why =
        "From and to are whole numbers, and the first is not the greater one.";
    if (!isNumber(min)) return refuse(why, "min");
    if (!isNumber(max) || BigInt(min) > BigInt(max)) return refuse(why, "max");
  }
  const before: { span: Span }[] = [
      ...states,
      ...(line.kind === "state" ? [] : events),
      ...(line.kind === "invariant" ? invariants : []),
    ],
    last = before.at(-1),
    beside = last ?? [...events, ...invariants, ...liveness][0],
    indent = (beside && indentAt(beside.span.start)) ?? around + step,
    end = (last ?? machine).span.end,
    isOnOneLine = !source.text
      .slice(machine.span.start, machine.span.end)
      .includes("\n");
  const more = sourceOf(line, isOnOneLine ? " " : newLine + indent),
    edits = [putIn((last ? after : beforeEnd)(end, indent, more))],
    copy = copyWith(ir, source, edits);
  if (copy.unread)
    return refuse(
      `With ${name} it cannot be read: ${copy.unread.message}`,
      "name",
    );
  const [found] = newFindings(
    ir.diagnostics,
    copy.check().ir.diagnostics,
    copy.moved,
  ).filter(({ severity }) => severity === "error");
  return found
    ? refuse(`With ${name} the check finds: ${found.message}`, "name")
    : { edits };
}
