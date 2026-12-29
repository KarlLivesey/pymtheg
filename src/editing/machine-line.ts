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
import { placesIn, type Place } from "./places.js";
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

function sourceOf(line: Exclude<MachineLine, { kind: "change" }>): string {
  const { kind, name } = line;
  if (kind === "event")
    return `event ${name} when ${open("When can this happen?")} {\n}`;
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
  const { lineIndent, indentAt } = placesIn(source.text),
    around = lineIndent(machine.span.start),
    // One of its own lines shows how it is set in.
    shown = [...machine.states, ...machine.events, ...machine.invariants]
      .map(({ span }) => indentAt(span.start))
      .find((one) => one !== undefined && one.length > around.length),
    step = shown?.slice(around.length) ?? "  ",
    places = placesIn(source.text, step);
  const putIn = ({ start, end, put }: Place): SourceChange => ({
    span: { file: source.file, start, end },
    before: source.text.slice(start, end),
    text: put,
  });
  if (line.kind === "change") {
    const event = machine.events.find(({ span }) => span.start === at.start);
    if (!event || !leftToChange(machine, event).includes(name))
      return refuse(`${name} cannot be changed here.`);
    const last = event.updates.at(-1),
      indent =
        (last && indentAt(last.span.start)) ??
        lineIndent(event.span.start) + step;
    const change = `${name} = ${open(`What does ${name} become?`)};`;
    return { edits: [putIn(places.beforeEnd(event.span.end, indent, change))] };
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
    put = last ? places.after : places.beforeEnd,
    edits = [putIn(put(end, indent, sourceOf(line)))],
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
