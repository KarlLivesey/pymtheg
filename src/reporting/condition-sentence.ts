// SPDX-License-Identifier: MIT
/** A value or a condition as a part of a sentence. */
import type { Expr } from "../language/ast.js";
import { lex } from "../language/lexer.js";
import type { ProjectIR } from "../semantic/core.js";
import type { Sentence, SentencePart } from "./sentence.js";

export type Said = (string | SentencePart)[];

export const name = (text: string): SentencePart => ({ kind: "name", text }),
  open = (reason: string): SentencePart => ({ kind: "open", text: reason });
/** Words that follow each other are one part. */
export function sentence(said: Said): Sentence {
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

export const comparisons: Partial<Record<string, string>> = {
  ">": "is more than",
  ">=": "is at least",
  "<": "is less than",
  "<=": "is at most",
  "==": "is",
  "!=": "is not",
};
/** With more, or with both kinds, one no longer hears what belongs together;
 * and what is longer than so many letters is no sentence either. */
export const mostJoined = 3,
  mostLetters = 60;
export const lettersOf = (said: Said) =>
  said.reduce(
    (n, one) => n + (typeof one === "string" ? one : one.text).length,
    0,
  );

/** The parts of `a && b && c`, in their order. */
export const joinedBy = (op: string, e: Expr): Expr[] =>
  e.kind === "binary" && e.op === op
    ? [...joinedBy(op, e.left), ...joinedBy(op, e.right)]
    : [e];

export function conditionsOf(ir: ProjectIR) {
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
  /** A value in a word or two; undefined where that would be a detour. */
  function value(e: Expr): SentencePart | undefined {
    if (e.kind === "unknown") return open(e.reason);
    if (e.kind === "name") return name(e.name);
    if (e.kind === "literal") return name(written(e));
    if (e.kind !== "field") return undefined;
    for (let at: Expr = e; at.kind !== "name"; at = at.base)
      if (at.kind !== "field") return undefined;
    return name(written(e));
  }
  /** One condition; undefined where it is made of several. */
  function single(e: Expr): Said | undefined {
    if (e.kind === "unary" && e.op === "!") {
      const of = value(e.expr);
      return of && ["not ", of];
    }
    if (e.kind !== "binary") {
      const of = value(e);
      return of && [of];
    }
    const word = comparisons[e.op],
      [left, right] = [value(e.left), value(e.right)];
    return word && left && right ? [left, ` ${word} `, right] : undefined;
  }
  /** Beside others each says for itself how it has to be: "n is a or b" and
   * "not a and b" would be heard as something else. */
  function among(e: Expr): Said | undefined {
    if (e.kind === "binary") return single(e);
    const isNot = e.kind === "unary" && e.op === "!",
      of = isNot ? e.expr : e;
    const said = of.kind === "literal" ? undefined : value(of);
    return said && [said, isNot ? " is no" : " is yes"];
  }
  function several(e: Expr): Said | undefined {
    if (e.kind !== "binary" || (e.op !== "&&" && e.op !== "||"))
      return undefined;
    const joined = joinedBy(e.op, e);
    if (joined.length > mostJoined) return undefined;
    const said = joined.map(among);
    if (said.some((part) => !part)) return undefined;
    return said.flatMap((part, i) => [
      ...(i ? [e.op === "&&" ? " and " : " or "] : []),
      ...part!,
    ]);
  }
  /** In words, or the whole of it as it is written; never half and half. */
  const inWords = (words: Said | undefined, e: Expr): Said =>
    words && lettersOf(words) <= mostLetters
      ? words
      : [{ kind: "code", text: written(e) }];
  /** What is given, kept or sent: two things and "and" would be two of them. */
  const expression = (e: Expr): Said => inWords(single(e), e);
  /** What has to be so. */
  const condition = (e: Expr): Said => inWords(single(e) ?? several(e), e);
  return { written, value, expression, condition };
}
