// SPDX-License-Identifier: MIT
/** Why build scripts did not finish, in their own words as Cargo shows them. */
import { sep } from "node:path";
import type { Metadata } from "./toolchain-cargo.js";

export interface ScriptFailure {
  /** Its own message, cut and on one line; absent if it said nothing. */
  reason?: string;
  /** Packages whose own script never started because of it. */
  waiting: string[];
}

/** In place of a message that is not shown. */
export const HOLDS_VALUE =
  "Its message holds a value that was passed to it; `cargo build` shows it.";

const LINE = 240;
const oneLine = (text: string) => {
  // Control and direction characters could change how the line is shown.
  const clean = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  return clean.length > LINE ? `${clean.slice(0, LINE)}…` : clean;
};

/**
 * What a script said: the first and the last line it wrote as errors. A
 * command it ran says first what went wrong; the script itself speaks last.
 */
function reasonIn(
  block: readonly string[],
  clean: (text: string) => string | undefined,
): string | undefined {
  const at = block.findIndex((line) => line.trim() === "--- stderr");
  if (at < 0) return undefined;
  // As the script wrote it: Cargo puts two spaces before every line.
  const own = clean(
    block
      .slice(at + 1)
      .map((line) => line.replace(/^ {2}/, ""))
      .join("\n"),
  );
  if (own === undefined) return HOLDS_VALUE;
  const said = own
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  // Rust's own frame around a panic's message.
  const trace = said.indexOf("stack backtrace:");
  const lines = (trace < 0 ? said : said.slice(0, trace)).filter(
    (line) =>
      !/^thread '.*' (?:\(\d+\) )?panicked at \S.*:\d+:\d+:$/.test(line) &&
      !/^note: .*RUST_BACKTRACE/.test(line),
  );
  const shown = [...new Set([lines[0], lines.at(-1)])]
    .filter((line) => line !== undefined)
    .map(oneLine);
  return shown.join(" … ") || undefined;
}

/**
 * The scripts among `missing` that failed, by package, from what Cargo wrote
 * as errors; one of the others that needs a failed package waits for it.
 */
export function scriptFailures(
  stderr: string,
  missing: readonly string[],
  { packages, resolve }: Pick<Metadata, "packages" | "resolve">,
  /** A script's own words as they may be shown; undefined if they may not. */
  clean: (text: string) => string | undefined,
): Map<string, ScriptFailure> {
  const failed = new Map<string, ScriptFailure>();
  const parts = stderr.split(
    /^error: failed to run custom build command for `/m,
  );
  for (const part of parts.slice(1)) {
    const [head, ...rest] = part.split("\n");
    const name = head!.split(/[ `]/)[0]!;
    if (!missing.includes(name) || failed.has(name)) continue;
    // A script's lines are indented; Cargo's next message is not.
    const end = rest.findIndex(
      (line) => /^\S/.test(line) && line !== "Caused by:",
    );
    const reason = reasonIn(end < 0 ? rest : rest.slice(0, end), clean);
    failed.set(name, { ...(reason ? { reason } : {}), waiting: [] });
  }
  const names = new Map(packages.map(({ id, name }) => [id, name]));
  const users = new Map<string, string[]>();
  for (const { id, deps } of resolve?.nodes ?? [])
    for (const { pkg } of deps) users.set(pkg, [...(users.get(pkg) ?? []), id]);
  for (const [name, failure] of failed) {
    const reached = new Set(
      packages.filter((each) => each.name === name).map(({ id }) => id),
    );
    for (const id of reached)
      for (const user of users.get(id) ?? []) reached.add(user);
    const behind = new Set([...reached].map((id) => names.get(id)!));
    failure.waiting = missing.filter(
      (each) => behind.has(each) && !failed.has(each),
    );
  }
  return failed;
}

/** What a package's gap says of its script (`ScriptGap`). */
export function whyUnfinished(
  name: string,
  failures: ReadonlyMap<string, ScriptFailure> | undefined,
): { reason?: string; waiting?: number; waits?: true } {
  const failure = failures?.get(name);
  if (failure)
    return {
      ...(failure.reason ? { reason: failure.reason } : {}),
      ...(failure.waiting.length ? { waiting: failure.waiting.length } : {}),
    };
  return [...(failures?.values() ?? [])].some(({ waiting }) =>
    waiting.includes(name),
  )
    ? { waits: true }
    : {};
}

/** Paths in the run's copy as the project writes them, and home as `~`. */
export const shortened = (run: string, home = "") => {
  const folder = home.replace(/[/\\]+$/, "");
  // The folder itself: not one whose name goes on, nor the end of a longer path.
  const own =
    folder &&
    new RegExp(
      `(?<![\\p{L}\\p{N}_.\\-/\\\\])${folder.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")}(?![\\p{L}\\p{N}_\\-]|\\.[\\p{L}\\p{N}_])`,
      "gu",
    );
  return (text: string) => {
    const short = text
      .replaceAll(`${run}${sep}project${sep}`, "")
      .replaceAll(`${run}${sep}`, "");
    return own ? short.replace(own, "~") : short;
  };
};
