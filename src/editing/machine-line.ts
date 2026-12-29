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
    .filter((name) => !updates.some((one) => one.name === name));

function sourceOf(line: Exclude<MachineLine, { kind: "change" }>): string {
  const { kind, name } = line;
  if (kind === "event")
    return `event ${name} when ${open("When can this happen?")} {\n  }`;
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

const isRange = ({ min, max }: { min: string; max: string }) =>
  [min, max].every((end) => /^-?\d{1,15}$/.test(end)) &&
  BigInt(min) <= BigInt(max);

/** What comes after the last line of its kind, or of those before it. A note
 * at the end of that line stays there. */
function putAfter(
  text: string,
  { states, events, invariants, span }: Machine,
  kind: string,
  line: string,
) {
  const before: { span: Span }[] = [
    ...states,
    ...(kind === "state" ? [] : events),
    ...(kind === "invariant" ? invariants : []),
  ];
  const last = before.at(-1);
  if (!last) return { at: span.end - 1, put: `  ${line}\n` };
  const at = last.span.end,
    rest = /^[ \t]*(\/\/[^\n]*)?(?=\r?\n)/.exec(text.slice(at));
  return rest
    ? { at: at + rest[0].length, put: `\n  ${line}` }
    : { at, put: `\n  ${line}\n` };
}

/** The line put into the machine that stands at `at`; a change into the event
 * there. */
export function addLine(ir: ProjectIR, at: Span, line: MachineLine): StepEdit {
  const { name } = line,
    refuse = (refused: string, where = at) => ({ refused, at: where }),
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
  const put = (at: number, text: string): SourceChange => ({
    span: { file: source.file, start: at, end: at },
    before: "",
    text,
  });
  if (line.kind === "change") {
    const event = machine.events.find(({ span }) => span.start === at.start);
    if (!event || !leftToChange(machine, event).includes(name))
      return refuse(`${name} cannot be changed here.`);
    const question = open(`What does ${name} become?`);
    return {
      edits: [put(event.span.end - 1, `  ${name} = ${question};\n  `)],
    };
  }
  if (!isName(source.file, name)) return refuse(noName);
  const { params = [], states, events, invariants, liveness = [] } = machine,
    taken = [params, states, events, invariants, liveness]
      .flat()
      .find((one) => one.name === name);
  if (taken)
    return refuse(
      `${name} is taken here already (line ${lineOf(source.lines, taken.span.start)}).`,
      taken.span,
    );
  if (line.kind === "state" && !isRead(source.file, name))
    return refuse(`${name} is a word of the language.`);
  if (line.kind === "state" && line.range && !isRange(line.range))
    return refuse(
      "From and to are whole numbers, and the first is not the greater one.",
    );
  const place = putAfter(source.text, machine, line.kind, sourceOf(line)),
    edits = [put(place.at, place.put)],
    copy = copyWith(ir, source, edits);
  if (copy.unread)
    return refuse(`With ${name} it cannot be read: ${copy.unread.message}`);
  const [found] = newFindings(
    ir.diagnostics,
    copy.check().ir.diagnostics,
    copy.moved,
  ).filter(({ severity }) => severity === "error");
  return found
    ? refuse(`With ${name} the check finds: ${found.message}`)
    : { edits };
}
