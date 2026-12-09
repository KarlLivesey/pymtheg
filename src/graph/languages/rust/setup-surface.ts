// SPDX-License-Identifier: MIT
/**
 * A guard for the test suite and the order fuzzer (PYMTHEG_RUST_SETUP_CHECK):
 * the resolver's setup depends on surface facts only. Setup is run twice,
 * from every link and from the surface links alone (incremental.ts leaves
 * the file-local kinds out of the surface), and every setup field is
 * compared. A kept setup can then stand for any edit that leaves the
 * surface unchanged. Callbacks are not compared: they report to the
 * analysis, and are no-ops here.
 */
import type { GraphLink, GraphSymbol } from "../../types.js";
import { FILE_LOCAL_LINKS } from "./incremental.js";
import { setUpResolver, type resolveRust } from "./resolve.js";
import { RustResolver } from "./resolve-state.js";

type Args = Parameters<typeof resolveRust>;

const quiet = (args: Args, links: readonly GraphLink[]): Args =>
  args.map((arg, i) =>
    i === 0
      ? { ...(arg as Args[0]), links }
      : typeof arg === "function"
        ? () => undefined
        : // The decision scope records the run's cuts: a copy of its own.
          arg && typeof arg === "object" && !Array.isArray(arg)
          ? { ...arg }
          : arg,
  ) as unknown as Args;

/** A value as text: facts by id, places by crate, file and scope. */
function canon(value: unknown, path: Set<object>): unknown {
  if (value === null || typeof value !== "object")
    return typeof value === "function" ? "fn" : value;
  const fact = value as Partial<GraphSymbol>;
  if (
    typeof fact.id === "string" &&
    (fact.id.startsWith("symbol:") || fact.id.startsWith("link:"))
  )
    return fact.id;
  const place = value as {
    crate?: { root?: string };
    file?: string;
    local?: string;
    scope?: string;
    conditions?: unknown;
  };
  if (place.crate && place.file !== undefined && place.scope !== undefined)
    return `place:${place.crate.root}|${place.file}|${place.local}|${place.scope}|${JSON.stringify(place.conditions ?? [])}`;
  if (path.has(value)) return "cycle";
  path.add(value);
  try {
    if (value instanceof Map)
      return [...value]
        .map(([k, v]) => [JSON.stringify(canon(k, path)), canon(v, path)])
        .sort((a, b) => ((a[0] as string) < (b[0] as string) ? -1 : 1));
    if (value instanceof Set)
      return [...value].map((v) => JSON.stringify(canon(v, path))).sort();
    if (Array.isArray(value)) return value.map((v) => canon(v, path));
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canon((value as Record<string, unknown>)[k], path)]),
    );
  } finally {
    path.delete(value);
  }
}

/**
 * The setup fields that differ between every link and the surface links,
 * each with where its text first differs (the full, then the surface one).
 */
export function setupSurfaceDifferences(args: Args): string[] {
  const all = args[0].links;
  const full = new RustResolver(...quiet(args, all));
  const surface = new RustResolver(
    ...quiet(
      args,
      all.filter((link) => !FILE_LOCAL_LINKS.has(link.kind)),
    ),
  );
  setUpResolver(full);
  setUpResolver(surface);
  const differing: string[] = [];
  for (const field of Object.keys(full)) {
    if (field === "ctx") continue;
    const a = (full as unknown as Record<string, unknown>)[field];
    const b = (surface as unknown as Record<string, unknown>)[field];
    if (typeof a === "function" || typeof b === "function") continue;
    const x = JSON.stringify(canon(a, new Set())) ?? "";
    const y = JSON.stringify(canon(b, new Set())) ?? "";
    if (x === y) continue;
    let at = 0;
    while (at < x.length && x[at] === y[at]) at++;
    const near = (text: string) => text.slice(Math.max(0, at - 80), at + 120);
    differing.push(`${field} (${near(x)} | ${near(y)})`);
  }
  return differing;
}
