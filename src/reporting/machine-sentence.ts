// SPDX-License-Identifier: MIT
/** What a machine keeps, what can happen and what must hold, each as a
 * sentence in parts. It says what the text says, and no more: what cannot be
 * said without a detour stands as it is written. */
import {
  nodeKey,
  type Expr,
  type Machine,
  type MachineIndex,
} from "../language/ast.js";
import { formatDuration } from "../language/lexer.js";
import type { ProjectIR } from "../semantic/core.js";
import { stateEnds } from "../semantic/core-types.js";
import {
  comparisons,
  conditionsOf,
  joinedBy,
  lettersOf,
  name,
  sentence,
  type Said,
} from "./condition-sentence.js";
import { one } from "./explain-about.js";
import type { LineParts, SentencePart } from "./sentence.js";

/** What must hold is often in two halves, and longer than a step; and parts
 * that all have to be so are heard as a list. */
const mostLetters = 130,
  mostTogether = 4,
  mostEither = 3;
const literal = (text: string): SentencePart => ({ kind: "value", text });
const isLiteral = (e: Expr, value: unknown) =>
  e.kind === "literal" && e.value === value;

/** Something said of one thing: "open", " is", " no". */
interface Told {
  who: Said;
  /** " is" or " becomes"; of several " are" or " become". */
  one: string;
  many: string;
  what: Said;
  /** What has another word than yes or no stands by itself. */
  isAlone?: boolean;
  /** It says what the thing is, and so it can be one of several. */
  isOneOf?: boolean;
}
const wordsOf = (said: Said) =>
  said.map((part) => (typeof part === "string" ? part : part.text)).join("");
const listOf = (all: readonly Said[], last: string, others = ", "): Said =>
  all.flatMap((one, i) => [
    !i ? "" : i < all.length - 1 ? others : last,
    ...one,
  ]);
/** "phase is 3 or 4, …": what one thing may be is said of it once. "phase is
 * not 3 or 4" would be neither. And that a or b is no, is not that a and b
 * are no. */
const either = (all: readonly Told[]): Said =>
  all.flatMap((now, i) => {
    const last = all[i - 1],
      isSame =
        !!now.isOneOf &&
        last?.one === now.one &&
        wordsOf(last.who) === wordsOf(now.who);
    return [
      i ? " or " : "",
      ...(isSame ? now.what : [...now.who, now.one, ...now.what]),
    ];
  });
/** What is the same of several that follow each other is said once. */
function together(all: readonly Told[]): Said[] {
  const groups: Told[][] = [];
  for (const one of all) {
    const last = groups.at(-1);
    if (
      last &&
      !one.isAlone &&
      !last[0]!.isAlone &&
      last[0]!.one === one.one &&
      wordsOf(last[0]!.what) === wordsOf(one.what)
    )
      last.push(one);
    else groups.push([one]);
  }
  return groups.map((group) => {
    const { one, many, what } = group[0]!;
    return [
      ...listOf(
        group.map(({ who }) => who),
        " and ",
      ),
      group.length > 1 ? many : one,
      ...what,
    ];
  });
}

export function machineSentencesOf(ir: ProjectIR) {
  const { written, value: plain } = conditionsOf(ir);
  const isBool = (e: Expr) => {
    const type = ir.info.get(nodeKey(e.span))?.type;
    return type?.kind === "primitive" && type.name === "Bool";
  };
  function value(e: Expr): Said | undefined {
    if (e.kind === "literal" && typeof e.value === "boolean")
      return [literal(e.value ? "yes" : "no")];
    // What another machine keeps.
    if (e.kind === "field" && e.base.kind === "name") {
      const of = ir.info.get(nodeKey(e.span))?.target;
      if (of) return [name(e.name), " of ", name(e.base.name)];
    }
    if (e.kind === "index")
      return value(e.base) && value(e.index) && [name(written(e))];
    const said = plain(e);
    return said && [e.kind === "literal" ? literal(said.text) : said];
  }
  /** Of `a` or `!a`, where that is a yes or a no; else of a comparison. */
  function atom(e: Expr, isSo = true): Told | undefined {
    if (e.kind === "unary" && e.op === "!") return atom(e.expr, !isSo);
    if (e.kind !== "binary") {
      const who = isBool(e) && e.kind !== "literal" ? value(e) : undefined;
      return (
        who && { who, one: " is", many: " are", what: [isSo ? " yes" : " no"] }
      );
    }
    const op = isSo ? e.op : (opposite[e.op] ?? ""),
      word = comparisons[op],
      left = value(e.left),
      right = value(e.right);
    if (!word || !left || !right) return undefined;
    // Two that are kept are not one, but alike.
    const isAlike =
      (e.op === "==" || e.op === "!=") && e.right.kind !== "literal";
    return {
      who: left,
      one: ` ${word}${isAlike ? " the same as" : ""} `,
      many: "",
      what: right,
      isAlone: true,
      isOneOf: op === "==",
    };
  }
  /** All of them, or one of them, are so, or are not. */
  function joined(parts: readonly Expr[], word: "and" | "or", isSo = true) {
    if (parts.length > (word === "and" ? mostTogether : mostEither))
      return undefined;
    const told = parts.map((part) => atom(part, isSo));
    if (!told.every((one) => one !== undefined)) return undefined;
    if (word === "or") return either(told);
    const said = together(told);
    return said.length < parts.length
      ? listOf(said, ", and ")
      : listOf(said, " and ", " and ");
  }
  function condition(e: Expr): Said | undefined {
    const parts = joinedBy("||", e);
    return parts.length > 1
      ? joined(parts, "or")
      : joined(joinedBy("&&", e), "and");
  }
  /** What a part denies, said as if it were so: of `!a`, that a is so. */
  function denied(e: Expr): Said | undefined {
    const parts = joinedBy("&&", e);
    if (!parts.every(isDenied)) return undefined;
    return joined(parts, "or", false);
  }
  function rule(e: Expr): Said | undefined {
    if (e.kind === "quantifier") {
      const body = rule(e.body);
      return (
        body && [
          e.op === "all" ? "for each " : "for at least one ",
          ...among(e.binder),
          ": ",
          ...body,
        ]
      );
    }
    if (e.kind === "unary" && e.op === "!") {
      const parts = joinedBy("&&", e.expr),
        said = parts.length > 1 && joined(parts, "and");
      if (said) return ["never at once: ", ...said];
    }
    // "not a, or b" is how one writes "where a, b".
    const parts = joinedBy("||", e),
      then = parts.find((part) => !denied(part)) ?? parts.at(-1)!,
      where = parts.filter((part) => part !== then),
      said = where.map(denied),
      holds = condition(then);
    if (where.length === 1 && said[0] && holds)
      return ["where ", ...said[0], ", ", ...holds];
    return condition(e);
  }
  const among = ({ name: index, size }: MachineIndex): Said => [
    name(index),
    size.kind === "literal" ? " below " : " of ",
    ...(value(size) ?? [code(size)]),
  ];
  const code = (e: Expr) => ({ kind: "code" as const, text: written(e) });
  const inWords = (words: Said | undefined, e: Expr): Said =>
    words && lettersOf(words) <= mostLetters ? words : [code(e)];
  /** What nobody has said yet is its question, and no word leads to it. */
  const asked = (e: Expr): Said | undefined =>
    e.kind === "unknown" ? value(e) : undefined;
  const holds = (e: Expr) => asked(e) ?? inWords(rule(e), e),
    when = (e: Expr) => inWords(condition(e), e);
  const exactly = (e: Expr): Said => value(e) ?? [code(e)];
  const begins = (e: Expr): Said =>
    e.kind === "list" && !e.items.length
      ? ["empty"]
      : e.kind === "literal"
        ? [typeof e.value === "boolean" ? "with " : "at ", ...exactly(e)]
        : ["as ", ...exactly(e)];

  const domain = (s: Machine["states"][number]): Said => {
    // It goes on after that, and then only says that it is more.
    if (s.timer)
      return [
        "a timer",
        ...(s.max === null
          ? []
          : [", exact up to ", literal(formatDuration(s.max))]),
      ];
    const isTime = [s.type, ...s.type.args].some(
        ({ name }) => name === "Duration",
      ),
      end = (value: bigint) => (isTime ? formatDuration(value) : String(value)),
      { min, max } = stateEnds(ir.types.get(nodeKey(s.type.span)), s),
      range = min !== null && max !== null ? `${end(min)} to ${end(max)}` : "";
    if (s.length)
      return [
        "a list of at most ",
        literal(String(s.length.max)),
        ...(range ? [", each ", literal(range)] : []),
      ];
    if (range) return [literal(range)];
    const { type } = s;
    return [
      { Bool: "yes or no", Nat: "a number", Int: "a number, also below zero" }[
        type.name
      ] ?? one(type.name),
    ];
  };
  const change = (u: Machine["events"][number]["updates"][number]): Told => {
    const on = u.index ? `${u.name}[${written(u.index)}]` : u.name,
      who = [name(on)],
      { expr } = u;
    const alone = (one: string, what: Said): Told => ({
      ...{ who, one, many: "", what },
      isAlone: true,
    });
    const question = asked(expr);
    if (question) return { ...alone("", question), who: [] };
    if (
      expr.kind === "binary" &&
      (expr.op === "+" || expr.op === "-") &&
      written(expr.left) === on &&
      expr.right.kind === "literal"
    )
      return alone(
        expr.op === "+" ? " goes up by " : " goes down by ",
        exactly(expr.right),
      );
    const other = expr.kind === "unary" && expr.op === "!" && value(expr.expr);
    if (other) return alone(" becomes the opposite of ", other);
    // Another thing that is kept, and not a word for a value.
    if (ir.info.get(nodeKey(expr.span))?.local)
      return alone(" becomes what ", [...exactly(expr), " is"]);
    return {
      who,
      one: " becomes ",
      many: " become ",
      what: exactly(expr),
      isAlone: expr.kind !== "literal",
    };
  };

  const line = (of: string, when: Said, what: Said): LineParts => ({
    name: sentence(of ? [name(of)] : []),
    when: sentence(when),
    what: sentence(what),
  });
  /** "for any i of workers, when busy[i] is no" */
  const under = (...conditions: readonly Said[]): Said =>
    listOf(
      conditions.filter((one) => one.length),
      ", ",
    );
  const forEach = (word: string, all: readonly MachineIndex[] = []) =>
    all.map((one): Said => [word, ...among(one)]);

  return {
    ofParameter: (p: NonNullable<Machine["params"]>[number]) =>
      line(p.name, [], [literal(String(p.value)), " in every check"]),
    ofState: (s: Machine["states"][number]) =>
      line(s.name, s.size ? ["one for each of ", ...exactly(s.size)] : [], [
        ...domain(s),
        // A timer at nothing is what one expects.
        ...(s.timer && isLiteral(s.init, 0n)
          ? []
          : [", begins ", ...begins(s.init)]),
      ]),
    ofClock: ({ step, guard }: NonNullable<Machine["clock"]>) =>
      line(
        "",
        [],
        [
          "Time passes in steps of ",
          literal(formatDuration(step)),
          ...(guard ? [", while ", ...when(guard)] : []),
        ],
      ),
    ofEvent: (e: Machine["events"][number]) =>
      line(
        e.name,
        under(
          ...forEach("for any ", e.params),
          isLiteral(e.guard, true)
            ? []
            : (asked(e.guard) ?? ["when ", ...when(e.guard)]),
        ),
        [
          ...(e.updates.length
            ? listOf(together(e.updates.map(change)), ", ")
            : ["nothing changes"]),
          ...(e.fair ? [". Sooner or later, if it stays possible"] : []),
        ],
      ),
    ofInvariant: (r: Machine["invariants"][number]) =>
      line(r.name, under(...forEach("for each ", r.params)), holds(r.expr)),
    ofLiveness: (r: NonNullable<Machine["liveness"]>[number]) =>
      line(
        r.name,
        under(
          ...forEach("for each ", r.params),
          r.after ? ["once ", ...when(r.after)] : [],
        ),
        ["sooner or later ", ...when(r.expr)],
      ),
  };
}

const opposite: Partial<Record<string, string>> = {
  "==": "!=",
  "!=": "==",
  "<": ">=",
  ">=": "<",
  ">": "<=",
  "<=": ">",
};
const isDenied = (e: Expr) =>
  (e.kind === "unary" && e.op === "!") ||
  (e.kind === "binary" && e.op === "!=");
