// SPDX-License-Identifier: MIT
// What happens when a project's packages aren't downloaded (dependencies.ts
// finds them). One question per language, on a terminal:
//   yes        runs the project's own command in the project;
//   temp copy  downloads into the tool's shared cache, the project unchanged
//              (Rust: the index's own fetch, cargo-derived-lock.ts; Go: `go
//              mod download path@version` in an empty temporary folder);
//   no         downloads nothing.
// A capital letter remembers the answer in .pymtheg/settings.json
// (graph.dependencies). Without a terminal and with nothing remembered the
// temp copy is used where there is one, else no. A no is asked again only
// when a package it did not cover is missing. Every program runs only where
// this machine trusts the checkout (D22).
import { spawn } from "node:child_process";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";
import type { DependencyAnswer } from "../shared/config.js";
import { trustState } from "../shared/config.js";
import { cleanOutput } from "../graph/tool-message.js";
import { atomicWrite } from "../reporting/publish.js";
import { storagePath } from "../storage/local.js";
import { loadConfig } from "./config.js";
import {
  dependencyGaps,
  packageList,
  type DependencyGap,
  type DependencyLanguage,
} from "./dependencies.js";
import { readLocalTrust } from "./local-trust.js";
import {
  type Checkout,
  outsideTool,
  pathFolders,
  userEnvironment,
} from "./repository-programs.js";

export type DependencyAnswers = {
  [language in DependencyLanguage]?: DependencyAnswer | undefined;
};
/** A download that did not happen or failed; the index goes on. */
export interface DownloadFailure {
  language: DependencyLanguage;
  directory: string;
  error: string;
}

/** The question for one language's gaps (several install roots share it). */
export function dependencyQuestion(gaps: readonly DependencyGap[]): string {
  const first = gaps[0]!;
  const missing = [...new Set(gaps.flatMap((gap) => gap.missing))].sort();
  // Install roots sharing a command (or a missing tool) read as one choice.
  const groups = new Map<string, DependencyGap[]>();
  for (const gap of gaps) {
    const key = gap.notInstalled
      ? `missing ${gap.notInstalled}`
      : `${gap.command}\u0000${gap.writes}`;
    groups.set(key, [...(groups.get(key) ?? []), gap]);
  }
  const lines = [...groups.values()].map((same) => {
    const [gap] = same as [DependencyGap];
    // The project itself first, then the folders in path order.
    const ordered = [...same].sort(
      (a, b) => Number(b.directory === ".") - Number(a.directory === "."),
    );
    const folders = packageList(
      ordered.map((g) =>
        g.directory === "." ? "the project" : `${g.directory}/`,
      ),
    );
    return gap.notInstalled
      ? `not possible here, ${gap.notInstalled} is not installed (for ${folders})`
      : `run \`${gap.command}\` in ${folders} (writes ${gap.writes})`;
  });
  const yes =
    lines.length === 1
      ? [
          lines[0]!.startsWith("not possible")
            ? `  [y] yes: ${lines[0]}`
            : `  [y] yes, ${lines[0]}`,
        ]
      : ["  [y] yes:", ...lines.map((line) => `        ${line}`)];
  return [
    `These ${first.language} packages aren't downloaded: ${packageList(missing)}. Do you want me to download them?`,
    ...yes,
    first.tempCopy
      ? `  [t] temp copy, into ${first.tempCopy} only (your project isn't changed)`
      : "  [t] temp copy: not available for this language",
    "  [n] no, index without them (links into them stay unresolved)",
    "  Y, T or N: the same, and always for this project (kept in .pymtheg/settings.json)",
  ].join("\n");
}

/** Asks once; input that ends without an answer is undefined. Enter takes
 * what an index without a terminal does: the temp copy where there is one,
 * else no (both leave the project unchanged). */
export async function askDependencies(
  gaps: readonly DependencyGap[],
  input: Readable,
  output: Writable,
  signal?: AbortSignal,
): Promise<{ answer: DependencyAnswer; always: boolean } | undefined> {
  const temp = !!gaps[0]?.tempCopy;
  const enter: DependencyAnswer = temp ? "temp" : "no";
  const ask = `Download? [y/${temp ? "t/" : ""}n, Enter: ${temp ? "t" : "n"}] `;
  // Lines are read as they come, so typed-ahead or piped answers count.
  const prompt = createInterface({ input, terminal: false });
  const close = () => prompt.close();
  signal?.addEventListener("abort", close, { once: true });
  try {
    output.write(`${dependencyQuestion(gaps)}\n${ask}`);
    for await (const line of prompt) {
      const key = line.trim();
      if (!key) return { answer: enter, always: false };
      const answer = (
        { y: "yes", t: "temp", n: "no" } as Record<string, DependencyAnswer>
      )[key.toLowerCase()];
      if (answer && (answer !== "temp" || temp))
        return { answer, always: key !== key.toLowerCase() };
      output.write(
        `Answer y${temp ? ", t" : ""} or n (capital to always).\n${ask}`,
      );
    }
    signal?.throwIfAborted();
    return undefined;
  } finally {
    signal?.removeEventListener("abort", close);
    prompt.close();
  }
}

/** Keeps an "always" answer in .pymtheg/settings.json; false when there is none. */
export async function rememberAnswer(
  root: string,
  language: DependencyLanguage,
  answer: DependencyAnswer,
): Promise<boolean> {
  const path = storagePath(root, "settings");
  let value: { graph?: { dependencies?: Record<string, string> } };
  try {
    value = JSON.parse(await readFile(path, "utf8")) as typeof value;
  } catch {
    return false;
  }
  value.graph = {
    ...value.graph,
    dependencies: { ...value.graph?.dependencies, [language]: answer },
  };
  await atomicWrite(path, JSON.stringify(value, null, 2) + "\n");
  return true;
}

/**
 * Packages the user said no to downloading, beside the graph in the
 * ignored rebuildable folder (not a store: it exists only after a no).
 */
const declinedFile = (graph: string) =>
  join(dirname(graph), "declined-dependencies.json");

async function declined(root: string): Promise<Record<string, string[]>> {
  try {
    return JSON.parse(
      await readFile(declinedFile(storagePath(root, "graph")), "utf8"),
    ) as Record<string, string[]>;
  } catch {
    return {};
  }
}
async function writeDeclined(root: string, value: Record<string, string[]>) {
  try {
    await atomicWrite(
      declinedFile(storagePath(root, "graph", true)),
      JSON.stringify(value) + "\n",
    );
  } catch {
    // Not remembered: the question comes again next time.
  }
}

/** Runs one program, its output to `write`; the failure in plain words. */
function run(
  tool: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  write: (text: string) => void,
  signal?: AbortSignal,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(tool, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      ...(signal ? { signal } : {}),
    });
    const outputs = [child.stdout, child.stderr].map((stream) => {
      const output = cleanOutput(write);
      stream.on("data", output.push);
      return output;
    });
    child.on("error", (error) => resolve(error.message));
    child.on("close", (code) => {
      for (const output of outputs) output.end();
      resolve(code === 0 ? undefined : `exited with code ${code}`);
    });
  });
}

/** Carries out an answer for one install root; the failure, if any. */
async function carryOut(
  checkout: Checkout,
  gap: DependencyGap,
  answer: DependencyAnswer,
  write: (text: string) => void,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const { root } = checkout;
  if (answer === "no" || (answer === "temp" && gap.language === "rust"))
    return undefined; // Rust's temp copy is the index's own fetch.
  if (answer === "temp" && gap.language !== "go")
    return "no temp copy for this language";
  const [name, ...args] = gap.command.split(" ");
  const found = outsideTool(name!, pathFolders(), checkout);
  // The project's own tool only: no other package manager stands in.
  if (!("path" in found))
    return `${found.refused ?? `${name} is not installed`}, so \`${gap.command}\` did not run; no other package manager is used instead`;
  const tool = found.path;
  const env = userEnvironment(checkout, [tool]);
  if (answer === "yes") {
    const folder = join(root, gap.directory);
    if (gap.language === "rust") {
      const { refusedToolchain } = await import(
        "../graph/languages/rust/rustup-choice.js"
      );
      const refused = refusedToolchain(root, folder, env);
      if (refused) return `${refused}, so \`${gap.command}\` did not run`;
    }
    return run(tool, args, folder, env, write, signal);
  }
  // Go's temp copy: the missing modules by version, from an empty folder,
  // so nothing of the project (go.mod, go.work, toolchain lines) applies.
  const { missingModules } = await import(
    "../graph/languages/go/dependency-check.js"
  );
  const { goModCache } = await import(
    "../graph/languages/go/dependency-names.js"
  );
  const text = await readFile(join(root, gap.directory, "go.mod"), "utf8");
  const targets = missingModules(text, goModCache(process.env)).absent.map(
    (m) => m.target,
  );
  const folder = await mkdtemp(join(tmpdir(), "pymtheg-go-"));
  try {
    return await run(
      tool,
      ["mod", "download", ...targets],
      folder,
      env,
      write,
      signal,
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Finds what isn't downloaded and settles each language's answer: the
 * remembered one, the user's (when `ask` is given and the checkout is
 * trusted), else the temp copy where there is one, else no. Carries it out
 * and returns the answers for the index run, and whether it `waited`: asked
 * a question or ran a program, so that the project may have changed.
 */
export async function settleDependencies(
  root: string,
  options: {
    ask?: (
      gaps: readonly DependencyGap[],
    ) => Promise<{ answer: DependencyAnswer; always: boolean } | undefined>;
    /** The gaps a graph command already found (no walk of its own). */
    gaps?: readonly DependencyGap[] | undefined;
    /** Answers chosen already (MCP), which win over remembered ones. */
    given?: DependencyAnswers | undefined;
    /** Keep the given answers in .pymtheg/settings.json. */
    remember?: boolean | undefined;
    write: (text: string) => void;
    signal?: AbortSignal | undefined;
  },
): Promise<{
  answers: DependencyAnswers;
  failures: DownloadFailure[];
  waited: boolean;
}> {
  const failures: DownloadFailure[] = [];
  let waited = false;
  const { write, signal } = options;
  let remembered: DependencyAnswers = {};
  let trusted = false;
  try {
    const { config } = await loadConfig(root);
    remembered = config.graph?.dependencies ?? {};
    trusted = trustState(config, await readLocalTrust(root)) === "trusted";
  } catch {
    // Unreadable settings: nothing remembered, nothing trusted.
  }
  const gaps = options.gaps ?? (await dependencyGaps({ root, trusted }));
  if (!gaps.length) return { answers: {}, failures, waited };
  const said = await declined(root);
  const answers: DependencyAnswers = {};
  for (const language of ["rust", "go", "typescript"] as const) {
    const own = gaps.filter((gap) => gap.language === language);
    if (!own.length) continue;
    const missing = [...new Set(own.flatMap((gap) => gap.missing))].sort();
    const fallback: DependencyAnswer = own[0]!.tempCopy ? "temp" : "no";
    const given = options.given?.[language];
    if (given && options.remember)
      write(
        (await rememberAnswer(root, language, given))
          ? `Kept "${given}" for ${language} in .pymtheg/settings.json (graph.dependencies).\n`
          : "Not kept: this project has no .pymtheg/settings.json (run pymtheg init).\n",
      );
    let answer = given ?? remembered[language];
    let asked = false;
    if (answer === undefined && options.ask && trusted) {
      if (missing.every((name) => said[language]?.includes(name)))
        answer = "no";
      else {
        waited = true;
        const given = await options.ask(own);
        asked = true;
        answer = given?.answer;
        if (given?.always)
          write(
            (await rememberAnswer(root, language, given.answer))
              ? `Kept "${given.answer}" for ${language} in .pymtheg/settings.json (graph.dependencies).\n`
              : "Not kept: this project has no .pymtheg/settings.json (run pymtheg init).\n",
          );
        if (answer === "no") {
          said[language] = missing;
          await writeDeclined(root, said);
        }
      }
    }
    answer ??= fallback;
    // A program runs only where this machine trusts the checkout.
    if (
      !trusted &&
      given &&
      given !== "no" &&
      !(given === "temp" && language === "rust")
    )
      failures.push({
        language,
        directory: own[0]!.directory,
        error: `"${given}" not run: this checkout is not trusted on this machine`,
      });
    if (!trusted && answer === "yes") answer = fallback;
    if (!trusted && answer === "temp" && language !== "rust") answer = "no";
    answers[language] = answer;
    const failedMissing: string[] = [];
    for (const gap of own) {
      if (answer !== "no" && !(answer === "temp" && language === "rust")) {
        waited = true;
        write(
          answer === "yes"
            ? `Running \`${gap.command}\` in ${gap.directory === "." ? "the project" : gap.directory + "/"}\n`
            : `Downloading ${packageList(gap.missing)} into ${gap.tempCopy}\n`,
        );
      }
      const failed = await carryOut(
        { root, trusted },
        gap,
        answer,
        write,
        signal,
      );
      if (failed) {
        failures.push({ language, directory: gap.directory, error: failed });
        failedMissing.push(...gap.missing);
        write(`Download failed (${failed}); indexing with what's there.\n`);
      }
    }
    // What the user chose to download and could not be is asked about
    // again, as after a no, only once another package is missing.
    if (asked && failedMissing.length) {
      said[language] = [
        ...new Set([...(said[language] ?? []), ...failedMissing]),
      ].sort();
      await writeDeclined(root, said);
      write(
        `Not asked again about these ${language} packages until another one is missing.\n`,
      );
    }
  }
  return { answers, failures, waited };
}
