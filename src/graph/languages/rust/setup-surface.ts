// SPDX-License-Identifier: MIT
/**
 * A guard for the test suite and the order fuzzer (PYMTHEG_RUST_SETUP_CHECK):
 * the resolver's setup depends on surface facts only. Setup is replayed
 * twice, from every fact and from the surface facts alone (incremental.ts
 * leaves the file-local link kinds out of the surface, here also out of the
 * file records; each symbol as setupSurface gives it), each replay with its
 * own resolver, dependency reader and caches, so nothing is shared.
 * Everything setup leaves is then compared:
 * every field of the resolver but its context, the dependency reader, and
 * what any cache holds for an object they reach (the resolver's weak maps,
 * and the modules' caches, owned-caches.ts), and each module-level table
 * (owned-caches.ts), cleared before each replay so each builds its own. A
 * kept setup can then stand
 * for any edit that leaves the surface unchanged. Callbacks are not
 * compared: they report to the analysis, and are no-ops here.
 */
import type { GraphSymbol } from "../../types.js";
import { openDependencySources } from "./dependency-source.js";
import { FILE_LOCAL_LINKS } from "./incremental.js";
import { moduleTables, ownedCaches } from "./owned-caches.js";
import { setUpResolver, type resolveRust } from "./resolve.js";
import { RustResolver } from "./resolve-state.js";

type Args = Parameters<typeof resolveRust>;

/**
 * Symbol data setup never reads: the fields no setup step read on vector
 * or swc (a read census over every symbol's data), less any a setup
 * step's code names. A signature, a field list, a doc comment or a token
 * digest changes only these. A macro's data is read whole (its export copies
 * it), so a macro keeps all of it. The guard below replays setup without
 * them, so a setup step that starts reading one fails the test suite.
 */
const SETUP_UNREAD_DATA: ReadonlySet<string> = new Set([
  "arity",
  "arityMinimum",
  "async",
  "bodyConditions",
  "constructorForm",
  "doc",
  "docLines",
  "fieldVersions",
  "fields",
  "gatedFields",
  "genericDefaults",
  "implBounds",
  "implUnsized",
  "receiver",
  "receiverConditions",
  "receiverKind",
  "receiverMutable",
  "receiverSyntax",
  "receiverType",
  "returnType",
  "signatureGenerics",
  "sourceFunctionName",
  "staticMutable",
  "supertraits",
  "takes",
  "tokenHash",
  "traitGeneric",
  "typeGeneric",
  "typeGenerics",
  "universal",
  "valueType",
]);

/**
 * A symbol as setup reads it: its data without the fields setup never
 * reads (the same object when it has none of them).
 */
export function setupSurface<T extends { kind: string; data?: unknown }>(
  symbol: T,
): T {
  const data = symbol.data;
  if (
    symbol.kind === "macro" ||
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    !Object.keys(data).some((field) => SETUP_UNREAD_DATA.has(field))
  )
    return symbol;
  const read: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(data))
    if (!SETUP_UNREAD_DATA.has(field)) read[field] = value;
  return { ...symbol, data: read };
}

/**
 * The run's arguments for one replay: callbacks as no-ops, the decision
 * scope copied, a dependency reader and crates of its own (nothing a replay
 * caches is shared), and with `surface` no file-local link anywhere, neither in the
 * links nor in the file records, and each symbol as setupSurface gives it.
 */
function replay(args: Args, surface: boolean): Args {
  const ctx = { ...args[0] };
  delete ctx.crates;
  const keep = (link: { kind: string }) =>
    !surface || !FILE_LOCAL_LINKS.has(link.kind);
  return args.map((arg, i) =>
    i === 0
      ? {
          ...ctx,
          links: ctx.links.filter(keep),
          symbols: surface ? ctx.symbols.map(setupSurface) : ctx.symbols,
          // The records' type leaves their links out; they still carry them.
          files: ctx.files.map((file) => {
            const { links } = file.result as { links?: { kind: string }[] };
            return links
              ? {
                  ...file,
                  result: { ...file.result, links: links.filter(keep) },
                }
              : file;
          }),
          ...(ctx.dependencyReader
            ? {
                dependencyReader: openDependencySources(
                  ctx.dependencyReader.sources,
                ),
              }
            : {}),
        }
      : typeof arg === "function"
        ? () => undefined
        : // The decision scope records the run's cuts: a copy of its own.
          arg && typeof arg === "object" && !Array.isArray(arg)
          ? { ...arg }
          : arg,
  ) as unknown as Args;
}

/**
 * A value as text, every own field of every object (the run's own facts,
 * `facts`, by id), with what any of `weak` holds for an object it reaches.
 * Any other object with a fact's id (a copy setup made, a dependency's
 * symbol) is written by content: a copy holding a kept symbol's old data
 * differs from a fresh setup's. Each object is written once per comparison.
 */
function canon(
  value: unknown,
  weak: readonly WeakMap<object, unknown>[],
  facts: ReadonlySet<object>,
  done: Map<object, string>,
  path: Set<object>,
): string {
  if (value === null || typeof value !== "object")
    return typeof value === "function"
      ? '"fn"'
      : (JSON.stringify(value) ?? '"undefined"');
  if (facts.has(value)) return JSON.stringify((value as GraphSymbol).id);
  const known = done.get(value);
  if (known !== undefined) return known;
  if (path.has(value)) return '"cycle"';
  path.add(value);
  const inner = (v: unknown) => canon(v, weak, facts, done, path);
  let text: string;
  if (value instanceof Map)
    text = `{"map":[${[...value]
      .map(([k, v]) => `[${inner(k)},${inner(v)}]`)
      .sort()
      .join(",")}]}`;
  else if (value instanceof Set)
    text = `{"set":[${[...value].map(inner).sort().join(",")}]}`;
  else if (value instanceof WeakMap) text = '"weak"';
  else if (Array.isArray(value)) text = `[${value.map(inner).join(",")}]`;
  else
    text = `{${Object.keys(value)
      .sort()
      .map(
        (k) =>
          `${JSON.stringify(k)}:${inner((value as Record<string, unknown>)[k])}`,
      )
      .join(",")}}`;
  const held = weak
    .map((map, i) => (map.has(value) ? `${i}:${inner(map.get(value))}` : ""))
    .filter(Boolean);
  if (held.length) text = `{"value":${text},"weak":[${held.join(",")}]}`;
  path.delete(value);
  done.set(value, text);
  return text;
}

/**
 * The setup fields that differ between every link and the surface links,
 * each with where its text first differs (the full, then the surface one).
 */
export function setupSurfaceDifferences(args: Args): string[] {
  // Module-level tables are cleared before each replay and read after it,
  // then cleared again: the run's own setup builds them anew.
  const run = (surface: boolean) => {
    for (const table of moduleTables()) table.clear();
    const st = new RustResolver(...replay(args, surface));
    setUpResolver(st);
    return { st, tables: moduleTables().map((table) => table.read()) };
  };
  const fullRun = run(false);
  const surfaceRun = run(true);
  for (const table of moduleTables()) table.clear();
  const full = fullRun.st,
    surface = surfaceRun.st;
  const a = stateFields(full, true, fullRun.tables),
    b = stateFields(surface, true, surfaceRun.tables);
  return differences(a, b);
}

/** The run's own inputs: not setup's state. */
const RUN_INPUTS = new Set(["ctx", "decide", "libraryAudit", "scopeAudit"]);

/**
 * A resolver's state as text, field by field, with every cache keyed by an
 * object it reaches (the resolver's own weak maps and the modules' ones);
 * with `run`, also its dependency reader, the caches keyed by the resolver
 * itself, and the module-level tables `held` (as read after its setup).
 */
function stateFields(
  st: RustResolver,
  run: boolean,
  held: readonly unknown[] = [],
): Map<string, string> {
  const own = st as unknown as Record<string, unknown>;
  const weak = [
    ...Object.values(own).filter((v) => v instanceof WeakMap),
    ...ownedCaches(),
  ] as WeakMap<object, unknown>[];
  const facts = new Set<object>([...st.ctx.symbols, ...st.ctx.links]);
  const done = new Map<object, string>();
  const text = (v: unknown) => canon(v, weak, facts, done, new Set());
  return new Map<string, string>([
    ...Object.keys(own)
      .filter(
        (field) => !RUN_INPUTS.has(field) && typeof own[field] !== "function",
      )
      .map((field): [string, string] => [field, text(own[field])]),
    ...(run
      ? [
          ["(dependency reader)", text(st.ctx.dependencyReader)] as [
            string,
            string,
          ],
          // Caches keyed by the resolver itself (its own fields are above).
          ...[...ownedCaches()].map((cache, i): [string, string] => [
            `(cache ${i})`,
            cache.has(st) ? text(cache.get(st)) : "",
          ]),
          ...moduleTables().map((table, i): [string, string] => [
            `(module ${table.name})`,
            text(held[i]),
          ]),
        ]
      : []),
  ]);
}

/** The fields whose text differs, each with where it first differs. */
function differences(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>,
): string[] {
  const differing: string[] = [];
  for (const [field, x] of a) {
    const y = b.get(field) ?? "";
    if (x === y) continue;
    let at = 0;
    while (at < x.length && x[at] === y[at]) at++;
    const near = (text: string) => text.slice(Math.max(0, at - 80), at + 120);
    differing.push(`${field} (${near(x)} | ${near(y)})`);
  }
  return differing;
}

/**
 * The test suite's and the fuzzer's check of a kept setup (analyze-and-resolve.ts):
 * the restored state, with what it reported again, against a fresh setup
 * from the same arguments. The run's inputs, its dependency reader and the
 * caches built lazily from the resolver are not setup's kept state.
 */
export function keptSetupDifferences(st: RustResolver, args: Args): string[] {
  const fresh = new RustResolver(...replay(args, false));
  setUpResolver(fresh);
  return differences(stateFields(st, false), stateFields(fresh, false));
}
