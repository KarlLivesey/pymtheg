// SPDX-License-Identifier: MIT
// How the standard macros read their arguments, asked of rustc: each macro is
// expanded at expression position with a distinct call in every argument
// piece its matcher accepts, and the expansion shows which calls stay code.
//
//   args     every piece is an expression the expansion evaluates
//   first    only the first piece is; the later ones are patterns
//   consume  no call stays code and the macro emits no items
//
// `semi` marks a macro whose matcher separates pieces with `;` as well. A
// developer step writes these shapes for the pinned toolchain next to the
// standard library table (scripts/rust-std/macros.mjs); parsing reads them
// from there, since a parse result cannot depend on the user's toolchain.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { userCacheDirectory } from "../../../project/local-trust.js";
import type { Checkout } from "../../../project/repository-programs.js";
import {
  type Definition,
  readDefinitions,
  projectRustc,
  type Rustc,
  runWithError,
  SAMPLE,
  standardMacroFacts,
} from "./std-macro-facts.js";

export type MacroShape = {
  shape: "args" | "first" | "consume";
  semi?: true;
};

type Piece = { text: string; probes: string[]; expressionLike: boolean };
type Sample = { pieces: Piece[]; semi: boolean };

/** Fragments that stand for an expression (or a token run used as one). */
const EXPRESSION = new Set(["expr", "tt", "literal"]);

/** The shapes of the standard macros of the rustc `root`'s index would use. */
export async function standardMacroShapes(
  checkout: Checkout,
): Promise<Map<string, MacroShape> | undefined> {
  const rustc = projectRustc(checkout);
  const facts = await standardMacroFacts(checkout);
  const definitions = rustc && (await readDefinitions(rustc));
  if (!rustc || !facts || !definitions) return undefined;
  const neutral = new Set(facts.neutral);
  const shapes = new Map<string, MacroShape>();
  await mkdir(userCacheDirectory(), { recursive: true });
  const dir = await mkdtemp(join(userCacheDirectory(), "rust-std-shapes-"));
  try {
    await writeFile(join(dir, "probe"), "fn probe_item() {}\n");
    for (const [name, defs] of [...definitions].sort(([a], [b]) =>
      a < b ? -1 : 1,
    )) {
      const d = defs[0]!;
      const feature = /#\[\s*unstable\s*\([^)]*feature\s*=\s*"([^"]+)"/.exec(
        d.attributes,
      )?.[1];
      // Arms that take input first: they show how input is read.
      const arms = [...d.matchers].sort(
        (a, b) => Number(!a.trim()) - Number(!b.trim()),
      );
      let shape: MacroShape | undefined;
      let echoes = false;
      // Samples with a call first: only they can show what is evaluated.
      search: for (const withCalls of [true, false])
        for (const matcher of arms)
          for (const sample of samples(matcher)) {
            const calls = sample.pieces.some((p) => p.probes.length);
            if (calls !== withCalls) continue;
            const call = sample.pieces
              .map((p) => p.text)
              .join(sample.semi ? "; " : ", ");
            const result = await expand(rustc, dir, d, name, call, feature);
            echoes ||= result.echo;
            if (result.body === undefined) continue;
            shape = classify(sample, result.body, neutral.has(name));
            if (shape) break search;
          }
      // A macro whose every expansion is an error repeating its input
      // evaluates nothing.
      if (!shape && echoes && neutral.has(name)) shape = { shape: "consume" };
      if (shape) shapes.set(name, shape);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return shapes;
}

function classify(
  sample: Sample,
  body: string,
  neutral: boolean,
): MacroShape | undefined {
  const code = body.replace(/"(?:\\.|[^"\\])*"/g, '""');
  const survives = (probe: string) =>
    new RegExp(`\\b${probe}\\s*\\(`).test(code);
  const semi = sample.semi ? { semi: true as const } : {};
  const evaluated = (p: Piece) =>
    p.expressionLike && p.probes.every((probe) => survives(probe));
  const anyProbe = sample.pieces.some((p) => p.probes.some(survives));
  if (!anyProbe) return neutral ? { shape: "consume" } : undefined;
  if (sample.pieces.every(evaluated)) return { shape: "args", ...semi };
  const [first, ...rest] = sample.pieces;
  if (
    first &&
    first.probes.length &&
    evaluated(first) &&
    rest.some((p) => !p.expressionLike)
  )
    return { shape: "first", ...semi };
  return undefined;
}

/**
 * The expansion of `name!(call)` at expression position (undefined when it
 * failed), and whether its only errors repeat a literal of the input.
 */
async function expand(
  rustc: Rustc,
  dir: string,
  d: Definition,
  name: string,
  call: string,
  feature: string | undefined,
): Promise<{ body: string | undefined; echo: boolean }> {
  const probes = [...call.matchAll(/\bprobe_\d+/g)].map((m) => m[0]);
  await writeFile(
    join(dir, "p.rs"),
    `${feature ? `#![feature(${feature})]\n` : ""}#![allow(unused)]\nextern crate alloc;\n` +
      [...new Set(probes)].map((p) => `fn ${p}() -> bool { true }\n`).join("") +
      `fn host() { let _ = ::${d.unit}::${name}!(${call}); }\n`,
  );
  const result = await runWithError(
    rustc,
    ["-Zunpretty=expanded", "--edition", "2021", "--crate-type", "lib", "p.rs"],
    dir,
  );
  const errors = result.stderr
    .split("\n")
    .filter((l) => l.startsWith("error") && !l.startsWith("error: aborting"))
    .map((l) => l.replace(/^error(?:\[\w+\])?:\s*/, "").trim());
  const literals = new Set(
    [...call.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => m[1]!),
  );
  const echo = errors.length > 0 && errors.every((e) => literals.has(e));
  const body = /fn host\(\) \{([\s\S]*)\}\s*$/.exec(result.stdout)?.[1];
  if (!body || body.includes("/*ERROR*/") || errors.length)
    return { body: undefined, echo };
  return { body, echo };
}

/** The inputs a matcher accepts, as written between the delimiters. */
export const sampleCalls = (matcher: string): string[] =>
  samples(matcher).map((s) =>
    s.pieces.map((p) => p.text).join(s.semi ? "; " : ", "),
  );

/**
 * Inputs a matcher accepts, as argument pieces. The first expression is
 * tried as a call (each further expression is a call), as the literal
 * `"probe"` (a file and an environment variable of that name exist) and as
 * `"{}"`; a trailing token run as a call, a literal followed by a call, an
 * identifier and a literal.
 */
function samples(matcher: string): Sample[] {
  const out: Sample[] = [];
  for (const first of ["call", '"probe"', '"{}"'])
    for (const tail of ["call", "literal-call", "ident", "literal"])
      out.push(sample(matcher, first, tail));
  return out;
}

function sample(matcher: string, first: string, tail: string): Sample {
  const parts = splitTop(matcher);
  const semi = parts.some((p) => p.separator === ";");
  let next = 0;
  let firstExpression = true;
  const probe = () => `probe_${next++}`;
  const pieces: Piece[] = [];
  for (const part of parts) {
    const piece = part.text.trim();
    if (!piece || /^\$\(\s*[,;]?\s*\)\s*[?*]$/.test(piece)) continue;
    // A whole-run repetition of token trees: the rest of the input.
    if (/^\$\(\s*\$\w+\s*:\s*tt\s*\)\s*[,;]?\s*[*+]$/.test(piece)) {
      if (tail === "ident")
        pieces.push({ text: "probe", probes: [], expressionLike: true });
      else if (tail === "literal")
        pieces.push({ text: '"probe"', probes: [], expressionLike: true });
      else {
        if (tail === "literal-call")
          pieces.push({ text: '"{}"', probes: [], expressionLike: true });
        const p = probe();
        pieces.push({ text: `${p}()`, probes: [p], expressionLike: true });
      }
      break;
    }
    const fragments = [...piece.matchAll(/\$\w+\s*:\s*(\w+)/g)].map(
      (m) => m[1]!,
    );
    let text = piece;
    for (let i = 0; i < 8 && /\$\([^()]*\)/.test(text); i++)
      text = text.replace(/\$\(([^()]*)\)\s*[^\s()*+?]?\s*[*+?]/, "$1");
    const probes: string[] = [];
    text = text.replace(/\$\w+\s*:\s*(\w+)/g, (_, f: string) => {
      if (f === "expr" || f === "tt") {
        if (firstExpression && first !== "call") {
          firstExpression = false;
          return first;
        }
        firstExpression = false;
        const p = probe();
        probes.push(p);
        return `${p}()`;
      }
      return f in SAMPLE ? SAMPLE[f]! : '"probe"';
    });
    pieces.push({
      text,
      probes,
      expressionLike: fragments.every((f) => EXPRESSION.has(f)),
    });
  }
  return { pieces, semi };
}

/** A matcher's top-level pieces and the separator after each. */
function splitTop(matcher: string): { text: string; separator: string }[] {
  const out: { text: string; separator: string }[] = [];
  let depth = 0,
    start = 0;
  for (let i = 0; i < matcher.length; i++) {
    const c = matcher[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    // A separator directly before `*`, `+` or `?` belongs to a repetition.
    else if (
      depth === 0 &&
      (c === "," || c === ";") &&
      !/^\s*[*+?]/.test(matcher.slice(i + 1))
    ) {
      out.push({ text: matcher.slice(start, i), separator: c });
      start = i + 1;
    }
  }
  out.push({ text: matcher.slice(start), separator: "" });
  return out;
}
