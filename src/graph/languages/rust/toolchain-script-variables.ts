// SPDX-License-Identifier: MIT
/**
 * The user's environment variables a build script asks for. A run starts
 * with a closed environment, so a script that is told by a variable where
 * something is does not find it. The scripts name them: finished ones
 * announce what they read, and a failed one says what it lacked. Those that
 * are set are passed on, as the user's own `cargo build` would.
 */
import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { userConfigDirectory } from "../../../project/local-trust.js";
import { hashParts } from "../../../shared/identity.js";
import { cargoArtifacts } from "./cargo-units.js";

export type Environment = Readonly<Record<string, string | undefined>>;

/** By name: a hash of the value a run was given, or null if it had none. */
export type ScriptVariables = Record<string, string | null>;

/**
 * Never passed on, whatever a script says: the closed environment is there
 * to keep these out. By what they do:
 */
const NEVER = [
  // Choose or wrap the toolchain, or are Cargo's and rustc's own settings.
  /^_*(?:CARGO|RUST)/,
  // Have the system's loader put other code into every program.
  /^_?(?:LD|DYLD)_|^GCONV_PATH$/,
  // Have a shell or an interpreter run or find other code when it starts.
  /^(?:BASH_ENV|BASH_FUNC_.*|ENV|SHELLOPTS|BASHOPTS|PROMPT_COMMAND|IFS|ZDOTDIR)$/,
  /^(?:PYTHON|PERL|RUBY|NODE_|LUA_)/,
  /^(?:JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS)$/,
  // Have Git run other programs or read another repository.
  /^GIT_/,
  // Pymtheg's own settings.
  /^PYMTHEG_/,
];

const announced = (text: string) =>
  [...text.matchAll(/^\s*cargo::?rerun-if-env-changed=(.+)$/gm)].map((match) =>
    match[1]!.trim(),
  );

/** Words that stand by themselves and are written like a variable. */
const mentioned = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^\s*cargo::?/.test(line))
    .flatMap(
      (line) =>
        line.match(/(?<![\w\-./\\:])[A-Z][A-Z0-9_]{2,}(?![\w\-/\\]|[.:]\w)/g) ??
        [],
    );

/**
 * The names a build's scripts gave, by their output and Cargo's errors. A
 * word that is in a value the build was given is not one: it would be kept.
 */
async function namesGiven(
  target: string,
  stderr: string,
  passed: Record<string, string>,
): Promise<string[]> {
  const values = Object.values(passed).map((value) => value.toUpperCase());
  const { outputs } = await cargoArtifacts(target);
  const names: string[] = [];
  for (const { output } of outputs)
    names.push(...announced(await readFile(output, "utf8").catch(() => "")));
  const [, ...failed] = stderr.split(
    /^error: failed to run custom build command for /m,
  );
  for (const text of failed)
    names.push(
      ...announced(text),
      ...mentioned(text).filter(
        (word) => !values.some((value) => value.includes(word)),
      ),
    );
  return names;
}

/**
 * Builds, and once more if the scripts name a variable that is set and was
 * not passed. `folder` keeps the names, so that a later run in it passes
 * them at once, also those that only the second build named.
 */
export async function withScriptVariables<T extends { stderr: string }>(
  place: { folder: string; target: string },
  /** What the run sets itself; never replaced. */
  own: Environment,
  user: Environment,
  build: (passed: Record<string, string>) => Promise<T>,
): Promise<{
  built: T;
  variables: ScriptVariables;
  passed: Record<string, string>;
}> {
  const file = join(place.folder, "script-variables.json");
  const names = new Set<string>();
  let salt: string | undefined;
  const take = (given: readonly unknown[]) => {
    for (const name of given)
      if (
        typeof name === "string" &&
        !(name in own) &&
        !NEVER.some((role) => role.test(name))
      )
        names.add(name);
  };
  const setNow = () => {
    const out: Record<string, string> = {};
    for (const name of [...names].sort())
      if (user[name] !== undefined) out[name] = user[name];
    if (Object.keys(out).length) salt ??= machineSalt();
    return salt ? out : {};
  };
  const kept: unknown = await readFile(file, "utf8")
    .then(JSON.parse)
    .catch(() => []);
  if (Array.isArray(kept)) take(kept);
  let passed = setNow();
  let built = await build(passed);
  take(await namesGiven(place.target, built.stderr, passed));
  const wanted = setNow();
  if (Object.keys(wanted).length > Object.keys(passed).length) {
    passed = wanted;
    built = await build(passed);
    take(await namesGiven(place.target, built.stderr, passed));
  }
  // Names only: a value is kept nowhere but in this process.
  await writeFile(file, JSON.stringify(Object.keys(setNow())), { mode: 0o600 });
  const variables: ScriptVariables = {};
  for (const name of [...names].sort())
    variables[name] = name in passed ? hashParts(salt!, passed[name]!) : null;
  return { built, passed, variables };
}

/**
 * This machine's own, in the user's configuration: a value cannot be guessed
 * from a hash in a project or a cache folder that was copied elsewhere. Made
 * when the first value is to be hashed. Where the folder cannot be written
 * or read there is none; then no variable is passed on, and a run is made
 * and kept as if none were set.
 */
function machineSalt(): string | undefined {
  const folder = userConfigDirectory();
  const file = join(folder, "variables.salt");
  const read = () => {
    try {
      return /^[0-9a-f]{64}$/.exec(readFileSync(file, "utf8"))?.[0];
    } catch {
      return undefined;
    }
  };
  const known = read();
  if (known) return known;
  const made = `${file}.${randomUUID()}`;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(made, randomBytes(32).toString("hex"), {
      flag: "wx",
      mode: 0o600,
    });
    // Takes its name only when it is whole, and only if there is none: of
    // two processes that make one, both go on with the first's.
    linkSync(made, file);
  } catch {
    /* another process was first, or the folder cannot be used: read tells */
  }
  rmSync(made, { force: true });
  return read();
}

/**
 * The part of a run's key its variables make now. One that is not set where
 * this process was started counts as it was: a server and a terminal with
 * different environments would otherwise take turns undoing each other's run.
 * Where the salt cannot be read, a value set here cannot be compared with the
 * one the run had: that run is not current.
 */
export const variablesNow = (
  variables: ScriptVariables,
  user: Environment,
): string => {
  const isSet = Object.keys(variables).some((name) => user[name] !== undefined);
  const salt = isSet ? machineSalt() : undefined;
  if (isSet && !salt && Object.values(variables).some((hash) => hash !== null))
    return "not comparable";
  return JSON.stringify(
    Object.entries(variables).map(([name, hash]) => {
      const value = user[name];
      return [
        name,
        salt && value !== undefined ? hashParts(salt, value) : hash,
      ];
    }),
  );
};

/** Whether a run was given a variable that is not set here now. */
export const lacksVariables = (
  variables: ScriptVariables,
  user: Environment,
): boolean =>
  Object.entries(variables).some(
    ([name, hash]) => hash !== null && user[name] === undefined,
  );

/** As Rust's `{:?}` writes a text, but for signs it has no short form for. */
const debugForm = (value: string) =>
  value
    .replace(/[\\"]/g, "\\$&")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/\0/g, "\\0");

/**
 * What stays of a text however it was quoted, escaped, broken into lines or
 * put in capitals (first those, as some small letters are two of them).
 */
const bare = (text: string) =>
  text
    .replace(/[\s\p{Cc}\p{Cf}"'`\\]+/gu, "")
    .toUpperCase()
    .toLowerCase();
const PIECE = 8;
/** A value as short as `1` or `yes` tells nothing, and is in every text. */
const TELLS = 4;

/**
 * What a script said, with the names of the variables where their values
 * stood; undefined if some of a value is still in it. A script can write a
 * value in any form, so the last look asks for less than the whole: any
 * piece of it, whatever is between its signs. What it encoded is not found.
 * A path that is there on this machine is no secret, and shares its folders
 * with others: it is replaced, but not looked for in pieces.
 */
export function withoutValues(
  text: string,
  passed: Record<string, string>,
): string | undefined {
  if (!Object.keys(passed).length) return text;
  const forms = Object.entries(passed)
    .flatMap(([name, value]) =>
      [value, debugForm(value), ...value.split(/\r?\n/)].map(
        (form) => [name, form.trim()] as const,
      ),
    )
    .filter(([, form]) => form.length >= TELLS)
    .sort(([, a], [, b]) => b.length - a.length);
  // All at once, so that no value is looked for in the name of another.
  const names = new Map(forms.map(([name, form]) => [form, name]));
  const written = forms.length
    ? new RegExp(
        forms
          .map(([, form]) => form.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"))
          .join("|"),
        "g",
      )
    : undefined;
  const replaced = (by: (form: string) => string) =>
    written ? text.replace(written, by) : text;
  // Without the names: they are ours, not a piece of a value.
  const left = bare(replaced(() => "$"));
  const pieces = new Set<string>();
  for (let at = 0; at + PIECE <= left.length; at++)
    pieces.add(left.slice(at, at + PIECE));
  for (const whole of Object.values(passed)) {
    if (isAbsolute(whole) && existsSync(whole)) continue;
    const value = bare(whole);
    if (value.length < TELLS) continue;
    if (value.length < PIECE) {
      if (left.includes(value)) return undefined;
      continue;
    }
    for (let at = 0; at + PIECE <= value.length; at++)
      if (pieces.has(value.slice(at, at + PIECE))) return undefined;
  }
  return replaced((form) => `$${names.get(form)!}`);
}
