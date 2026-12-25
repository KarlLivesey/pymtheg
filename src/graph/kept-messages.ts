// SPDX-License-Identifier: MIT
/**
 * What earlier releases kept of tools' messages, in a toolchain's cache
 * folder. Up to 0.9.11 an address in one could hold its login; the kept
 * runs themselves are still good, so only their messages are written anew,
 * once in each folder.
 */
import { existsSync } from "node:fs";
import {
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { withoutLogins } from "./tool-message.js";

const DONE = "messages-cleaned";

/** Go's kept records: one line for each error. */
export const cleanGoErrors = (records: string) =>
  records.replace(/^E\t.*$/gm, (line) => withoutLogins(line));

interface KeptRustRun {
  partial?: string[];
  withheld?: Record<string, string>;
  scriptGaps?: { reason?: string }[];
  expansions?: { unavailable?: string; failed?: { what: string }[] };
}
/** A kept Rust run with its messages, and nothing else of it, cleaned. */
function cleanRustRun(text: string): string {
  const run = JSON.parse(text) as KeptRustRun;
  if (run.partial) run.partial = run.partial.map(withoutLogins);
  for (const [file, why] of Object.entries(run.withheld ?? {}))
    run.withheld![file] = withoutLogins(why);
  for (const gap of run.scriptGaps ?? [])
    if (gap.reason) gap.reason = withoutLogins(gap.reason);
  const { expansions } = run;
  if (expansions?.unavailable)
    expansions.unavailable = withoutLogins(expansions.unavailable);
  for (const each of expansions?.failed ?? [])
    each.what = withoutLogins(each.what);
  return JSON.stringify(run);
}

export async function cleanKeptMessages(folder: string): Promise<void> {
  if (existsSync(join(folder, DONE))) return;
  for (const name of await readdir(folder)) {
    const path = join(folder, name);
    const clean = /^scip-.*\.json$/.test(name)
      ? cleanRustRun
      : /^facts-.*\.tsv$/.test(name)
        ? cleanGoErrors
        : undefined;
    // The copy of the user's Cargo configuration a run left behind: the
    // next run makes its own.
    if (/^warm-[0-9a-f]+$/.test(name))
      for (const file of ["config.toml", "config"])
        await rm(join(path, "cargo-home", file), { force: true });
    if (!clean) continue;
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      continue; // Gone meanwhile.
    }
    let cleaned: string;
    try {
      cleaned = clean(text);
    } catch {
      // It cannot be read, so no run takes it.
      await rm(path, { force: true });
      continue;
    }
    if (cleaned === text) continue;
    // The newest are kept, by their times.
    const { atime, mtime } = await stat(path);
    await writeFile(`${path}.cleaned`, cleaned, { mode: 0o600 });
    await utimes(`${path}.cleaned`, atime, mtime);
    await rename(`${path}.cleaned`, path);
  }
  await writeFile(join(folder, DONE), "");
}
