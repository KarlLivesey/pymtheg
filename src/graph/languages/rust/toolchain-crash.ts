// SPDX-License-Identifier: MIT
/**
 * A crash of rust-analyzer itself is kept with the key of the run's inputs,
 * which has its version and Rust's: on the same ones it would crash again,
 * after minutes. Anything else that ends a run can go away without a change to
 * them (a missing tool, a full disk, memory), and is tried again.
 */
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const fileFor = (workDir: string, pass: string) =>
  join(workDir, `crash${pass}.json`);

/** An error of the system, as Rust writes one, or memory it did not give. */
const OF_THE_SYSTEM =
  /\bos error \d|\bOs \{ code: \d|\bmemory allocation of \d+ bytes failed|\bout of memory\b/i;

/** The first panic that says why: one that only passes on that another thread
 * has ended does not. */
export const panicIn = (stderr: string): string | undefined =>
  stderr
    .split(/(?=panicked at )/)
    .slice(1)
    .map((said) => said.replace(/^(?:note:|stack backtrace:|thread ').*/ms, ""))
    .find((said) => !said.includes("Any { .. }"));

/**
 * What a crash says, from the output of a run that ended with an error. If
 * anything there names an error of the system it is none, whatever ended last.
 * In doubt the run is made again: that costs time, the other way costs answers.
 */
export const crashIn = (
  code: number | null,
  stderr: string,
): string | undefined =>
  // Rust's code for a panic.
  code === 101 && !OF_THE_SYSTEM.test(stderr) ? panicIn(stderr) : undefined;

/** Why a run on these inputs is not made, if one crashed since then. */
export function keptCrash(
  workDir: string,
  /** Its features, as the kept index is named by them. */
  pass: string,
  key: string,
  since = 0,
): string | undefined {
  const file = fileFor(workDir, pass);
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as {
      key: string;
      reason: string;
    };
    return kept.key === key && statSync(file).mtimeMs >= since
      ? kept.reason
      : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps a crash, and gives what a person is told of it. */
export function keepCrash(
  workDir: string,
  /** Its features, as the kept index is named by them. */
  pass: string,
  key: string,
  version: string,
  said: string,
): string {
  const reason = `${version} crashed on this project. It is not started again until the Rust code or its tools change; "pymtheg graph index --full" tries it in any case. It said: ${said}`;
  try {
    writeFileSync(fileFor(workDir, pass), JSON.stringify({ key, reason }), {
      mode: 0o600,
    });
  } catch {
    // Then it is tried once more.
  }
  return reason;
}
