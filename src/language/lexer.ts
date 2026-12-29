// SPDX-License-Identifier: MIT
import { finding, type Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
export interface Token {
  text: string;
  kind: "id" | "int" | "duration" | "str" | "punct" | "eof";
  span: Span;
}
const unitMs: Record<string, bigint> = {
  ms: 1n,
  s: 1000n,
  min: 60_000n,
  h: 3_600_000n,
  d: 86_400_000n,
};
/** A duration in the largest unit that divides it, as written in source. */
export function formatDuration(ms: bigint): string {
  for (const [unit, size] of Object.entries(unitMs).reverse())
    if (ms !== 0n && size > 1n && ms % size === 0n)
      return `${ms / size}${unit}`;
  return `${ms}ms`;
}
/** Milliseconds of a duration token such as `30min`. */
export function durationMs(text: string): bigint {
  const [, digits, unit] = /^([0-9]+)([a-z]+)$/.exec(text)!;
  return BigInt(digits!) * unitMs[unit!]!;
}
export function lex(
  file: string,
  source: string,
): { tokens: Token[]; diagnostics: Finding[] } {
  const tokens: Token[] = [],
    diagnostics: Finding[] = [];
  let p = 0;
  const push = (kind: Token["kind"], start: number): void => {
    tokens.push({
      kind,
      text: source.slice(start, p),
      span: { file, start, end: p },
    });
  };
  while (p < source.length) {
    const c = source[p]!;
    if (/\s/.test(c)) {
      p++;
      continue;
    }
    if (source.startsWith("//", p)) {
      while (p < source.length && source[p] !== "\n") p++;
      continue;
    }
    const start = p;
    if (/[A-Za-z_]/.test(c)) {
      p++;
      while (p < source.length && /[A-Za-z_0-9]/.test(source[p]!)) p++;
      push("id", start);
    } else if (/[0-9]/.test(c)) {
      p++;
      while (p < source.length && /[0-9]/.test(source[p]!)) p++;
      // `30min`: a duration literal, digits directly followed by a unit.
      const unit = /^(ms|s|min|h|d)(?![A-Za-z_0-9])/.exec(source.slice(p));
      if (unit) p += unit[0].length;
      push(unit ? "duration" : "int", start);
    } else if (c === '"') {
      p++;
      let closed = false;
      while (p < source.length) {
        if (source[p] === "\\") {
          p += 2;
          continue;
        }
        if (source[p++] === '"') {
          closed = true;
          break;
        }
      }
      p = Math.min(p, source.length);
      push("str", start);
      try {
        if (!closed) throw Error();
        JSON.parse(source.slice(start, p));
      } catch {
        diagnostics.push(
          finding("P001", "Invalid or unterminated string", {
            file,
            start,
            end: p,
          }),
        );
      }
    } else {
      const two = source.slice(p, p + 2);
      if (["->", "=>", "<=", ">=", "==", "!=", "&&", "||", ".."].includes(two))
        p += 2;
      else p++;
      push("punct", start);
      if (!"{}()[]<>:;,=.+-*/%!|?".includes(c) && p === start + 1)
        diagnostics.push(
          finding("P001", `Unexpected character ${c}`, { file, start, end: p }),
        );
    }
  }
  tokens.push({ kind: "eof", text: "<eof>", span: { file, start: p, end: p } });
  return { tokens, diagnostics };
}
