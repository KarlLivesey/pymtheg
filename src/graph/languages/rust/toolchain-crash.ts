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

/** What a crash says, from the output of a run that ended with an error. */
export function crashIn(
  code: number | null,
  stderr: string,
): string | undefined {
  // Rust's code for a panic. One over an error of the system names its number.
  if (code !== 101) return undefined;
  const at = stderr.lastIndexOf("panicked at");
  const said = stderr.slice(at).replace(/^(?:note:|stack backtrace:).*/ms, "");
  return at < 0 || /\bos error \d|\bOs \{ code: \d/.test(said)
    ? undefined
    : said;
}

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
