// SPDX-License-Identifier: MIT
// What the standard macros evaluate to, asked of rustc: each input a macro's
// arms accept (std-macro-shapes.ts) is expanded into a local whose call of a
// missing method makes rustc name the local's type. A macro has a result
// only when every input that compiles, with its calls returning one type and
// then another, gives the same type head; one whose result follows its input
// (`dbg!`) or that fits no input has none. A developer step writes the heads
// next to the shapes (scripts/rust-std/macros.mjs) as the standard library
// table's keys; the resolver reads them from there.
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
} from "./std-macro-facts.js";
import { sampleCalls } from "./std-macro-shapes.js";
import { stdPathItems } from "./std-table.js";

/** Return types for the samples' calls: a result that follows them differs. */
const RETURNS = [
  ["bool", "true"],
  ["char", "'c'"],
] as const;

/** The result type head of each standard macro of the rustc `root` uses. */
export async function standardMacroResults(
  checkout: Checkout,
): Promise<Map<string, string> | undefined> {
  const rustc = projectRustc(checkout);
  const definitions = rustc && (await readDefinitions(rustc));
  if (!rustc || !definitions) return undefined;
  const results = new Map<string, string>();
  await mkdir(userCacheDirectory(), { recursive: true });
  const dir = await mkdtemp(join(userCacheDirectory(), "rust-std-results-"));
  try {
    await writeFile(join(dir, "probe"), "fn probe_item() {}\n");
    for (const [name, defs] of definitions) {
      const d = defs[0]!;
      const heads = new Set<string | undefined>();
      for (const call of new Set(d.matchers.flatMap(sampleCalls)))
        for (const [type, value] of /\bprobe_\d/.test(call)
          ? RETURNS
          : RETURNS.slice(0, 1)) {
          const found = await resultType(rustc, dir, d, call, type, value);
          if (found !== undefined) heads.add(found && tableType(found));
        }
      const [head] = heads;
      if (heads.size === 1 && head) results.set(name, head);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return results;
}

/**
 * The type rustc names for `name!(call)` bound to a local: undefined when
 * the input does not compile, "" when the type has no head.
 */
async function resultType(
  rustc: Rustc,
  dir: string,
  d: Definition,
  call: string,
  type: string,
  value: string,
): Promise<string | undefined> {
  const feature = /#\[\s*unstable\s*\([^)]*feature\s*=\s*"([^"]+)"/.exec(
    d.attributes,
  )?.[1];
  const probes = new Set([...call.matchAll(/\bprobe_\d+/g)].map((m) => m[0]));
  await writeFile(
    join(dir, "p.rs"),
    `${feature ? `#![feature(${feature})]\n` : ""}#![allow(unused)]\nextern crate alloc;\n` +
      [...probes].map((p) => `fn ${p}() -> ${type} { ${value} }\n`).join("") +
      `fn host() { let value = ::${d.unit}::${d.name}!(${call}); value.probe_none(); }\n`,
  );
  const result = await runWithError(
    rustc,
    [
      "-Ztrim-diagnostic-paths=false",
      "--emit=metadata",
      "--edition",
      "2021",
      "--crate-type",
      "lib",
      "p.rs",
    ],
    dir,
  );
  const errors = result.stderr
    .split("\n")
    .filter((l) => l.startsWith("error") && !l.startsWith("error: aborting"));
  const named =
    errors.length === 1
      ? /^error\[E0599\]: no method named `probe_none` found for [^`]*`([^`]+)`/.exec(
          errors[0]!,
        )?.[1]
      : undefined;
  return named === undefined ? undefined : (typeHead(named) ?? "");
}

/**
 * A type's head: a primitive or a path, behind at most one reference, with
 * lifetimes and arguments dropped. Tuples, arrays, `()` and `!` have none.
 */
export function typeHead(text: string): string | undefined {
  const t = text.replace(/'\w+\s*/g, "").trim();
  const m = /^(&(?:mut )?)?((?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)(?:<.*>)?$/.exec(t);
  return m ? `${m[1] ?? ""}${m[2]}` : undefined;
}

/** A head's standard library table key ("" when the table has no one type). */
function tableType(head: string): string {
  const ref = /^&(?:mut )?/.exec(head)?.[0] ?? "";
  const path = head.slice(ref.length);
  if (!path.includes("::")) return head;
  const [unit, ...rest] = path.split("::");
  const types = stdPathItems(unit!, rest.join("::")).filter((i) =>
    ["s", "S", "e", "u"].includes(i.kind),
  );
  return types.length === 1 ? ref + types[0]!.key : "";
}
