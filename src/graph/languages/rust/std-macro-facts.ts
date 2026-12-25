// SPDX-License-Identifier: MIT
// Which standard macros (core, alloc, std) cannot bind a name where they are
// invoked, read from the installed toolchain itself. A `macro_rules!` macro is
// read from its definition in the toolchain's rust-src (parsed alone, so a
// file the grammar cannot read whole does not hide it); a compiler builtin,
// whose definition only says "compiler built-in", is asked of rustc by
// expanding it once at item position. The facts are kept per toolchain in the
// user's cache folder. Without a rustc outside the checkout, or without
// rust-src, there are no facts and no standard macro is assumed neutral.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runProcess } from "../../../backends/process.js";
import { contentHash } from "../../identity.js";
import { userCacheDirectory } from "../../../project/local-trust.js";
import {
  type Checkout,
  toolOnPath,
  userEnvironment,
} from "../../../project/repository-programs.js";
import { refusedToolchain } from "./rustup-choice.js";
import { parseRust } from "./parse.js";

/** The standard macros that cannot bind a name where they are invoked. */
export type StandardMacroFacts = { neutral: string[] };

/** Bumped when the classification below changes. */
const FACTS_FORMAT = "1";
const UNITS = ["core", "alloc", "std"] as const;

export type Definition = {
  name: string;
  unit: (typeof UNITS)[number];
  /** The attributes above the definition and the definition itself. */
  text: string;
  attributes: string;
  builtin: boolean;
  /** The first arm's matcher, without its delimiters. */
  matcher: string;
  /** Every arm's matcher, without delimiters, in order. */
  matchers: string[];
};

/** Per rustc, once per process: a toolchain does not change under a run. What
 * was ended before it was done is not among them. */
const memo = new Map<string, Promise<StandardMacroFacts | undefined>>();
/** Rustc did not answer: it was killed, as a job that is cancelled does with
 * all it started, or took more than a minute. */
class Ended extends Error {}

/** A rustc to ask and the environment it is started with. */
export interface Rustc {
  path: string;
  env: NodeJS.ProcessEnv;
}
/** The rustc that `root`'s index would use: on PATH, outside the checkout, as
 * is the toolchain it stands for. It is asked in the user's cache folder. */
export function projectRustc(checkout: Checkout): Rustc | undefined {
  const { root } = checkout;
  const path = toolOnPath("rustc", checkout);
  if (!path || refusedToolchain(root, userCacheDirectory(), process.env))
    return undefined;
  return { path, env: userEnvironment(checkout, [path]) };
}

/**
 * The facts of the rustc that `root`'s index would use: on PATH and outside
 * the checkout. Undefined without such a rustc or without its rust-src. Ends
 * with `signal`, which aborts with its own reason.
 */
export async function standardMacroFacts(
  checkout: Checkout,
  signal?: AbortSignal,
): Promise<StandardMacroFacts | undefined> {
  const rustc = projectRustc(checkout);
  if (!rustc) return undefined;
  for (;;) {
    signal?.throwIfAborted();
    const known = memo.get(rustc.path);
    const facts = known ?? askFacts(rustc, signal);
    if (!known) {
      memo.set(rustc.path, facts);
      facts.catch(() => memo.delete(rustc.path));
    }
    try {
      // The job that asked waits until its rustc is gone.
      return await (known ? untilAborted(known, signal) : facts);
    } catch (error) {
      signal?.throwIfAborted();
      // Another job asked, and what it asked ended with it: ask again.
      if (known) continue;
      if (error instanceof Ended) return undefined;
      throw error;
    }
  }
}
async function askFacts(rustc: Rustc, signal: AbortSignal | undefined) {
  const version = await run(rustc, ["-vV"], signal);
  return version === undefined
    ? undefined
    : cachedFacts(rustc, version, signal);
}
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    signal.addEventListener("abort", abort, { once: true });
    void work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

async function cachedFacts(
  rustc: Rustc,
  version: string,
  signal: AbortSignal | undefined,
): Promise<StandardMacroFacts | undefined> {
  const file = join(
    userCacheDirectory(),
    "rust-std-macros",
    `${contentHash(`${FACTS_FORMAT}\n${version}`).slice(0, 24)}.json`,
  );
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as StandardMacroFacts;
    if (Array.isArray(kept.neutral)) return kept;
  } catch {
    // Not kept yet.
  }
  const facts = await readFacts(rustc, signal);
  if (facts) {
    try {
      await mkdir(join(file, ".."), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(facts));
      await rename(temporary, file);
    } catch {
      // A cache that cannot be written is asked again next time.
    }
  }
  return facts;
}

/** The exported and builtin macro definitions of the toolchain's rust-src. */
export async function readDefinitions(
  rustc: Rustc,
  signal?: AbortSignal,
): Promise<Map<string, Definition[]> | undefined> {
  const sysroot = await run(rustc, ["--print", "sysroot"], signal);
  if (!sysroot) return undefined;
  const library = join(sysroot, "lib/rustlib/src/rust/library");
  if (!existsSync(join(library, "core/src/lib.rs"))) return undefined;
  const definitions = new Map<string, Definition[]>();
  for (const unit of UNITS)
    for (const file of rustFiles(join(library, unit, "src"))) {
      const text = readFileSync(file, "utf8");
      if (!/\bmacro_export\b|\brustc_builtin_macro\b/.test(text)) continue;
      for (const d of macroDefinitions(text, unit))
        if (d.builtin || /\bmacro_export\b/.test(d.attributes))
          definitions.set(d.name, [...(definitions.get(d.name) ?? []), d]);
    }
  return definitions.size ? definitions : undefined;
}

async function readFacts(
  rustc: Rustc,
  signal: AbortSignal | undefined,
): Promise<StandardMacroFacts | undefined> {
  const definitions = await readDefinitions(rustc, signal);
  if (!definitions) return undefined;
  const builtins = await probeBuiltins(
    rustc,
    [...definitions.values()].flat().filter((d) => d.builtin),
    signal,
  );
  // A macro_rules! profile, read from its definition alone.
  const profiles = new Map<string, { neutral: boolean; nested: string[] }>();
  for (const d of [...definitions.values()].flat())
    if (!d.builtin) {
      const result = await parseRust({ path: "src/lib.rs", text: d.text });
      const symbol = result.symbols.find(
        (s) =>
          s.name === d.name &&
          !!(s.data as { macroProfile?: unknown } | undefined)?.macroProfile,
      );
      const profile = (
        symbol?.data as
          | { macroProfile?: { neutral?: boolean; nested?: string[] } }
          | undefined
      )?.macroProfile;
      const previous = profiles.get(d.name);
      profiles.set(d.name, {
        neutral:
          (previous?.neutral ?? true) &&
          result.status === "clean" &&
          profile?.neutral === true,
        nested: [...(previous?.nested ?? []), ...(profile?.nested ?? [])],
      });
    }
  // Neutral when every definition is, nested macros included.
  const decided = new Map<string, boolean>();
  const neutral = (name: string, seen: Set<string>): boolean => {
    const known = decided.get(name);
    if (known !== undefined) return known;
    if (seen.has(name) || !definitions.has(name)) return false;
    seen.add(name);
    const defs = definitions.get(name)!;
    const profile = profiles.get(name);
    const result =
      defs.every((d) => !d.builtin || builtins.get(d.name) === true) &&
      (!profile ||
        (profile.neutral &&
          profile.nested.every((n) => neutral(n.split("::").at(-1)!, seen))));
    decided.set(name, result);
    return result;
  };
  return {
    neutral: [...definitions.keys()]
      .filter((name) => neutral(name, new Set()))
      .sort(),
  };
}

function rustFiles(dir: string): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) =>
    e.isDirectory()
      ? rustFiles(join(dir, e.name))
      : e.name.endsWith(".rs")
        ? [join(dir, e.name)]
        : [],
  );
}

const CLOSE: Record<string, string> = { "{": "}", "(": ")", "[": "]" };

/** The end of the group opening at `open`, skipping strings and comments. */
function groupEnd(text: string, open: number): number | undefined {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++)
        if (text[i] === "\\") i++;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c in CLOSE) depth++;
    else if (")]}".includes(c) && --depth === 0) return i;
  }
  return undefined;
}

/**
 * Each `macro_rules! name` and `macro name` definition of a file, with the
 * attributes and doc comments directly above it.
 */
function macroDefinitions(
  text: string,
  unit: Definition["unit"],
): Definition[] {
  const out: Definition[] = [];
  const pattern =
    /(?:\bmacro_rules!\s*|(?:^|\s)(?:pub(?:\([^)]*\))?\s+)?macro\s+)([A-Za-z_][A-Za-z0-9_]*)\s*([{([])/gm;
  for (const m of text.matchAll(pattern)) {
    const open = m.index + m[0].length - 1;
    const close = groupEnd(text, open);
    if (close === undefined) continue;
    let end = close + 1;
    // `macro name(matcher) { body }`: the body follows the matcher.
    const twoPart = !m[0].includes("macro_rules") && m[2] === "(";
    if (twoPart) {
      const body = text.indexOf("{", end);
      const bodyEnd = body < 0 ? undefined : groupEnd(text, body);
      if (bodyEnd === undefined) continue;
      end = bodyEnd + 1;
    } else if (m[2] !== "{" && text[end] === ";") end++;
    const start = attributesStart(text, m.index);
    const attributes = text.slice(start, m.index);
    const definition = text.slice(m.index, end).replace(/^\s+/, "");
    const matchers = twoPart
      ? [text.slice(open + 1, close)]
      : armMatchers(text, open + 1, close);
    const matcherText = matchers[0];
    out.push({
      name: m[1]!,
      unit,
      text: `${attributes}${definition}\n`,
      attributes,
      builtin: /#\[\s*rustc_builtin_macro\b/.test(attributes),
      matcher: matcherText ?? "",
      matchers,
    });
  }
  return out;
}

/** The matchers of the `matcher => transcriber` arms in `text[from, to)`. */
function armMatchers(text: string, from: number, to: number): string[] {
  const out: string[] = [];
  let i = from;
  const skip = () => {
    for (;;) {
      while (i < to && /[\s;,]/.test(text[i]!)) i++;
      if (text.startsWith("//", i)) i = text.indexOf("\n", i) + 1 || to;
      else if (text.startsWith("/*", i)) i = text.indexOf("*/", i) + 2 || to;
      else return;
    }
  };
  while (i < to) {
    skip();
    if (!(text[i]! in CLOSE)) break;
    const matcherEnd = groupEnd(text, i);
    if (matcherEnd === undefined) break;
    out.push(text.slice(i + 1, matcherEnd));
    i = matcherEnd + 1;
    skip();
    if (!text.startsWith("=>", i)) break;
    i += 2;
    skip();
    const bodyEnd = text[i]! in CLOSE ? groupEnd(text, i) : undefined;
    if (bodyEnd === undefined) break;
    i = bodyEnd + 1;
  }
  return out;
}

/**
 * Where the outer attributes and comments directly above `at` begin: each
 * `#[...]` group (spanning lines when it does) and each `//` line.
 */
function attributesStart(text: string, at: number): number {
  let start = at;
  for (;;) {
    let i = start - 1;
    while (i >= 0 && /\s/.test(text[i]!)) i--;
    if (text[i] === "]") {
      // Back to the `#[` that opens this group.
      let depth = 0;
      let j = i;
      for (; j >= 0; j--) {
        if (text[j] === "]") depth++;
        else if (text[j] === "[" && --depth === 0) break;
      }
      if (j > 0 && text[j - 1] === "#") {
        start = j - 1;
        continue;
      }
      return start;
    }
    const lineStart = text.lastIndexOf("\n", i) + 1;
    const line = text.slice(lineStart, i + 1);
    if (/^\s*\/\//.test(line)) {
      start = lineStart;
      continue;
    }
    // An attribute followed by a comment on its line.
    const code = /^(.*\])\s*\/\/[^"]*$/.exec(line)?.[1];
    if (code) {
      start = lineStart + code.length;
      continue;
    }
    return start;
  }
}

/** Sample tokens per fragment specifier, so a matcher can be satisfied. */
export const SAMPLE: Record<string, string> = {
  expr: '"probe"',
  literal: '"probe"',
  tt: "probe",
  ident: "probe",
  path: "probe",
  ty: "u8",
  pat: "_",
  pat_param: "_",
  block: "{}",
  stmt: '"probe"',
  lifetime: "'probe",
  meta: "probe",
  vis: "",
  item: "fn probe_item() {}",
};

/** Input that the matcher accepts: each repetition once, samples bound. */
function sampleInput(matcher: string): string {
  let s = matcher.replace(/\$\(\s*,\s*\)\s*[?*]/g, "");
  for (let i = 0; i < 16 && /\$\([^()]*\)/.test(s); i++)
    s = s.replace(/\$\(([^()]*)\)\s*[^\s()*+?]?\s*[*+?]/, "$1");
  return s.replace(/\$[A-Za-z_]\w*\s*:\s*(\w+)/g, (_, f: string) =>
    f in SAMPLE ? SAMPLE[f]! : '"probe"',
  );
}

/**
 * Whether each builtin bang macro is neutral, from rustc expanding it once
 * at item position: a builtin rustc refuses there as a non-item macro emits
 * an expression; one that expands there emits what the module then holds;
 * one whose only output is an error repeating its input reports errors. The
 * probe directory holds a file and an environment variable named like the
 * literal sample, so a builtin that reads either can expand.
 */
async function probeBuiltins(
  rustc: Rustc,
  definitions: readonly Definition[],
  signal: AbortSignal | undefined,
): Promise<Map<string, boolean>> {
  const answers = new Map<string, boolean>();
  await mkdir(userCacheDirectory(), { recursive: true });
  const dir = await mkdtemp(join(userCacheDirectory(), "rust-std-probe-"));
  try {
    await writeFile(join(dir, "probe"), "fn probe_item() {}\n");
    for (const d of definitions) {
      if (answers.get(d.name) === false) continue;
      const feature = /#\[\s*unstable\s*\([^)]*feature\s*=\s*"([^"]+)"/.exec(
        d.attributes,
      )?.[1];
      const input = sampleInput(d.matcher);
      await writeFile(
        join(dir, "p.rs"),
        `${feature ? `#![feature(${feature})]\n` : ""}#![allow(unused)]\nmod item { ::${d.unit}::${d.name}!(${input}); }\n`,
      );
      const result = await runWithError(
        rustc,
        [
          "-Zunpretty=expanded",
          "--edition",
          "2021",
          "--crate-type",
          "lib",
          "p.rs",
        ],
        dir,
        { signal },
      );
      const item = /mod item \{([\s\S]*?)\}\s*$/.exec(result.stdout)?.[1];
      const errors = result.stderr
        .split("\n")
        .filter(
          (l) => l.startsWith("error") && !l.startsWith("error: aborting"),
        );
      const neutral =
        errors.some((l) => l.includes("non-item macro in item position")) ||
        (result.ok && item !== undefined && item.trim() === "") ||
        (errors.length > 0 &&
          errors.every((l) => /^error: "?probe"?$/.test(l.trim())));
      answers.set(d.name, (answers.get(d.name) ?? true) && neutral);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return answers;
}

/**
 * Runs rustc in the user's cache folder: a toolchain file in the checkout
 * (`rust-toolchain.toml`) must not choose or install a toolchain (D22).
 */
async function run(
  rustc: Rustc,
  args: string[],
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const cwd = userCacheDirectory();
  try {
    await mkdir(cwd, { recursive: true });
  } catch {
    return undefined;
  }
  const { ok, stdout } = await runWithError(rustc, args, cwd, {
    probing: false,
    signal,
  });
  return ok ? stdout.trim() : undefined;
}

/**
 * Runs rustc as a child of the job, so that it ends with it. That throws, as
 * does a rustc that takes more than a minute: no answer is one.
 */
export async function runWithError(
  { path, env }: Rustc,
  args: string[],
  cwd: string,
  {
    probing = true,
    signal,
  }: { probing?: boolean; signal?: AbortSignal | undefined } = {},
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  signal?.throwIfAborted();
  const result = await runProcess(path, args, {
    cwd,
    timeoutMs: 60_000,
    maxBytes: 2 * 1024 * 1024,
    env: probing ? { ...env, RUSTC_BOOTSTRAP: "1", probe: "1" } : env,
    ...(signal ? { signal } : {}),
  });
  signal?.throwIfAborted();
  const { kind, code, stdout, stderr } = result;
  // The job's children are killed before its signal arrives here.
  if (
    kind === "timed_out" ||
    (kind === "exited" && result.signal === "SIGKILL")
  )
    throw new Ended("rustc was ended before it answered");
  return { ok: kind === "exited" && code === 0, stdout, stderr };
}
