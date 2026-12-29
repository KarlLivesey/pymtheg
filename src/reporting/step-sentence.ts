// SPDX-License-Identifier: MIT
/** A statement of a flow as a sentence, in parts: whoever shows it sets the
 * names off, whoever answers with it joins them, and nobody has to read a
 * sentence again. It says what the statement says, and no more. */
import {
  nodeKey,
  wildcard,
  type Arg,
  type Callable,
  type Expr,
  type SelectArmHead,
  type Stmt,
  type TypeRef,
} from "../language/ast.js";
import { one } from "./explain-about.js";
import { formatDuration, lex } from "../language/lexer.js";
import { variants, type ProjectIR, type Type } from "../semantic/core.js";

export interface SentencePart {
  /** `name`: a name or a value; `code`: as it is written; `open`: what is
   * still to decide. */
  kind: "word" | "name" | "code" | "open";
  text: string;
}
export type Sentence = SentencePart[];
type Said = (string | SentencePart)[];
type OfKind<K, S = Stmt> = S extends { kind: infer J }
  ? K extends J
    ? S
    : never
  : never;
/** One for each kind of the language: a new one does not build without. */
type SaysEach = { [K in Stmt["kind"]]: (statement: OfKind<K>) => Said };

const name = (text: string): SentencePart => ({ kind: "name", text }),
  open = (reason: string): SentencePart => ({ kind: "open", text: reason });
/** Words that follow each other are one part. */
function sentence(said: Said): Sentence {
  const parts: Sentence = [];
  for (const one of said) {
    const part =
      typeof one === "string" ? { kind: "word" as const, text: one } : one;
    const last = parts.at(-1);
    if (part.kind === "word" && last?.kind === "word") last.text += part.text;
    else if (part.text) parts.push({ ...part });
  }
  return parts;
}
const isBool = (type: Type | undefined) =>
  type?.kind === "primitive" && type.name === "Bool";
const isUnit = (type: Type | undefined) =>
  type?.kind === "primitive" && type.name === "Unit";
const listed = (names: readonly string[], last: string): Said =>
  names.flatMap((one, i) => [
    !i ? "" : i === names.length - 1 ? last : ", ",
    name(one),
  ]);
export const sentenceText = (parts: Sentence) =>
  parts
    .map(({ kind, text }) =>
      kind === "open" ? `(still to decide: ${text})` : text,
    )
    .join("");

const comparisons: Partial<Record<string, string>> = {
  ">": "is more than",
  ">=": "is at least",
  "<": "is less than",
  "<=": "is at most",
  "==": "is",
  "!=": "is not",
};
/** With more, or with both kinds, one no longer hears what belongs together;
 * and what is longer than so many letters is no sentence either. */
const mostJoined = 3,
  mostLetters = 60;
const lettersOf = (said: Said) =>
  said.reduce(
    (n, one) => n + (typeof one === "string" ? one : one.text).length,
    0,
  );

const inShort: Partial<Record<string, string>> = {
  Nat: "a number",
  Int: "a number, also below zero",
  String: "a text",
  Bool: "yes or no",
  Duration: "a time",
};

/** What says a statement of one design. */
export function sentencesOf(ir: ProjectIR) {
  /** What a value is, in a word or two; exactly it stands in the text. */
  const shapeOf = (type: Type | undefined): string => {
    switch (type?.kind) {
      case "primitive":
        return inShort[type.name] ?? type.name;
      case "nominal":
        return one(ir.symbols.get(type.id)?.name ?? "value");
      case "list":
        return "a list";
      case "map":
        return "a map";
      case "set":
        return "a set";
      case "param":
        return `of any kind (${type.name})`;
      default:
        return "a value";
    }
  };
  /** Letter for letter; only between two words a break of the line goes. */
  const written = ({ span }: Expr) => {
    const text = (
      ir.snapshot.sources.find(({ file }) => file === span.file)?.text ?? ""
    ).slice(span.start, span.end);
    if (!text.includes("\n")) return text;
    let end = 0;
    return lex(span.file, text)
      .tokens.filter(({ kind }) => kind !== "eof")
      .map(({ span: at }) => {
        const gap = text.slice(end, at.start);
        end = at.end;
        return (gap.includes("\n") ? " " : gap) + text.slice(at.start, at.end);
      })
      .join("");
  };
  /** Whether an expression is an outcome, as `Declined` or `Failed(n)`. */
  const isOutcome = (e: Expr): e is Expr & { kind: "name" | "call" } => {
    if (e.kind !== "name" && e.kind !== "call") return false;
    const info = ir.info.get(nodeKey(e.span));
    return !!info && !info.local && variants(ir, info.type).has(e.name);
  };
  /** A number says how often; what holds several is gone through. */
  const kindOf = (e: Expr) => ir.info.get(nodeKey(e.span))?.type.kind;

  /** A value in a word or two; undefined where that would be a detour. */
  function value(e: Expr): SentencePart | undefined {
    if (e.kind === "unknown") return open(e.reason);
    if (e.kind === "name") return name(e.name);
    if (e.kind === "literal")
      return name(
        e.duration && typeof e.value === "bigint"
          ? formatDuration(e.value)
          : written(e),
      );
    if (e.kind !== "field") return undefined;
    for (let at: Expr = e; at.kind !== "name"; at = at.base)
      if (at.kind !== "field") return undefined;
    return name(written(e));
  }
  function condition(e: Expr, isPart = false): Said | undefined {
    if (e.kind === "unary" && e.op === "!") {
      const of = value(e.expr);
      return of && ["not ", of];
    }
    if (e.kind !== "binary") {
      const of = value(e);
      return of && [of];
    }
    const word = comparisons[e.op];
    if (word) {
      const [left, right] = [value(e.left), value(e.right)];
      return left && right && [left, ` ${word} `, right];
    }
    if (isPart || (e.op !== "&&" && e.op !== "||")) return undefined;
    const joined: Expr[] = [];
    const visit = (part: Expr): void => {
      if (part.kind === "binary" && part.op === e.op) {
        visit(part.left);
        visit(part.right);
      } else joined.push(part);
    };
    visit(e);
    if (joined.length > mostJoined) return undefined;
    const said = joined.map((part) => condition(part, true));
    if (said.some((part) => !part)) return undefined;
    return said.flatMap((part, i) => [
      ...(i ? [e.op === "&&" ? " and " : " or "] : []),
      ...part!,
    ]);
  }
  /** In words, or the whole of it as it is written; never half and half. */
  const expression = (e: Expr): Said => {
    const words = condition(e);
    return words && lettersOf(words) <= mostLetters
      ? words
      : [{ kind: "code", text: written(e) }];
  };
  const given = (args: readonly Arg[]): Said => {
    const words = inWords(args);
    return lettersOf(words) <= mostLetters
      ? words
      : [
          " with ",
          {
            kind: "code",
            text: args
              .map(
                ({ expr, mode }) =>
                  `${mode === "value" ? "" : `${mode} `}${written(expr)}`,
              )
              .join(", "),
          },
        ];
  };
  const inWords = (args: readonly Arg[]): Said =>
    args.flatMap(({ expr, mode }, i) => [
      i ? ", " : " with ",
      ...expression(expr),
      {
        value: "",
        take: " (handed over)",
        borrow: " (lent)",
        "borrow mut": " (lent, may be changed)",
      }[mode],
    ]);

  function result(e: Expr): Said {
    if (e.kind === "literal" && e.value === null) return ["End here"];
    if (!isOutcome(e)) return ["Give back ", ...expression(e)];
    const [payload] = e.kind === "call" ? e.args : [];
    // The Ok of a Result says only that it went well; another type may have
    // one that means something.
    if (e.name === "Ok" && kindOf(e) === "result")
      return payload ? result(payload.expr) : ["End here"];
    return [
      "Say ",
      name(e.name),
      ...(payload ? [" with ", ...expression(payload.expr)] : []),
    ];
  }
  const each = (variable: string, of: Expr): Said =>
    kindOf(of) === "primitive"
      ? [...expression(of), " times, counted as ", name(variable)]
      : [
          "For each ",
          name(variable),
          kindOf(of) === "channel" ? " that comes from " : " of ",
          ...expression(of),
        ];

  const says: SaysEach = {
    let: (s) => [
      "Keep ",
      ...expression(s.expr),
      " as ",
      name(s.name),
      s.mutable ? ", which can change" : "",
    ],
    assign: (s) => [name(s.name), " becomes ", ...expression(s.expr)],
    try: (s) => [
      "Keep what ",
      ...expression(s.expr),
      " holds as ",
      name(s.name),
      "; if it is an error, give that back and end",
    ],
    invoke: (s) => [
      "Call ",
      name(s.name),
      ...given(s.args),
      ...(s.binding
        ? [
            s.args.length ? ", and keep" : " and keep",
            " what comes back as ",
            name(s.binding),
          ]
        : []),
    ],
    if: (s) => ["If ", ...expression(s.test)],
    match: (s) => ["Depending on ", ...expression(s.expr), ":"],
    for: (s) => each(s.name, s.count),
    while: (s) => [
      "As long as ",
      ...expression(s.test),
      ...(s.bound ? [", at most ", ...expression(s.bound), " times"] : []),
    ],
    retry: ({ count, outcome, backoff, within }) => [
      "Try up to ",
      ...expression(count),
      " times, again after ",
      name(outcome),
      ...(backoff ? [", with ", ...expression(backoff.base)] : []),
      ...(backoff?.cap ? [" to ", ...expression(backoff.cap)] : []),
      ...(backoff ? [" between"] : []),
      ...(within
        ? [", and none begins after ", ...expression(within.expr)]
        : []),
    ],
    return: (s) => result(s.expr),
    propagate: (s) => ["Give back ", ...expression(s.expr), " as it came"],
    assert: (s) => ["Here it must hold: ", ...expression(s.expr)],
    branch: () => ["Branch"],
    parallel: (s) =>
      s.each
        ? [...each(s.each.name, s.each.count), ", all at the same time"]
        : ["At the same time:"],
    send: (s) => ["Send ", ...expression(s.value), " on ", name(s.channel)],
    recv: (s) => ["Take the next from ", name(s.channel), " as ", name(s.name)],
    close: (s) => ["Close ", name(s.channel)],
    select: () => ["Wait for the first that can go on:"],
    own: (s) => ["Create a ", name(s.resource), " as ", name(s.name)],
    move: (s) => ["Give ", name(s.name), " away"],
    transition: (s) => [name(s.name), " becomes ", name(s.state)],
    unknown: (s) => [open(s.reason)],
  };

  return {
    /** The kinds that have a sentence. */
    kinds: Object.keys(says),
    ofStatement: (s: Stmt) =>
      sentence((says[s.kind] as (one: Stmt) => Said)(s)),
    ofExpression: (e: Expr) => sentence(expression(e)),
    ofSelectArm: (arm: SelectArmHead) =>
      sentence(
        arm.op === "send"
          ? ["Send ", ...expression(arm.value), " on ", name(arm.channel)]
          : ["Take the next from ", name(arm.channel), " as ", name(arm.name)],
      ),
    /** What a flow, an operation or a rule is given and gives back. */
    ofCallable: (d: Callable) => {
      const typeOf = (ref: TypeRef) => ir.types.get(nodeKey(ref.span));
      const said: Said = d.params.flatMap((p, i) => [
        i ? "; " : "Is given ",
        name(p.name),
        `, ${shapeOf(typeOf(p.type))}`,
      ]);
      if (said.length) said.push(". ");
      const back = typeOf(d.result);
      if (d.kind === "rule" && d.expr)
        said.push(
          isBool(back) ? "Says yes or no: " : "Gives back ",
          ...expression(d.expr),
          ".",
        );
      else {
        const value = back?.kind === "result" ? back.ok : back,
          ends = back ? [...variants(ir, back).keys()] : [];
        const outcomes = ends.filter((tag) => value === back || tag !== "Ok");
        if (value !== back || !ends.length)
          said.push(
            isUnit(value)
              ? "Gives nothing back"
              : `Gives back ${shapeOf(value)}`,
          );
        if (outcomes.length)
          said.push(
            value === back ? "Says " : ", or says ",
            ...listed(outcomes, " or "),
          );
        said.push(".");
      }
      if (d.kind === "op" && d.meta.effects.length)
        said.push(" Uses ", ...listed(d.meta.effects, " and "), ".");
      return sentence(said);
    },
    /** "Ok, as receipt" */
    ofOutcome: ({ tag, binding }: { tag: string; binding: string | null }) =>
      sentence(
        tag === wildcard
          ? ["Anything else"]
          : [name(tag), ...(binding ? [", as ", name(binding)] : [])],
      ),
  };
}
