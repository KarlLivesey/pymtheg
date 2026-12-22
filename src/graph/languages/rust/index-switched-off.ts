// SPDX-License-Identifier: MIT
/**
 * D17 and D21 (amended 22 December 2026): when an answer for a name in code
 * the recorded configuration switches off stands. rust-analyzer does not
 * put such code into its module tree, so it reads the name from the nearest
 * module that is on. That is the right item only if it is there whenever
 * the code is, and nothing written in switched-off code could bind the name
 * first. Everything else is withheld: a call written for one platform must
 * not land on the other platform's twin.
 */
import type { AnalyzedFile, Json } from "../../types.js";
import {
  inScopeChain,
  lastSegment,
  type SelectionFacts,
} from "./index-selection-facts.js";
import { otherwiseSelected, type Entry } from "./index-selection.js";

type Result = AnalyzedFile["result"];
type Link = Result["links"][number];
type Range = readonly [start: number, end: number];

interface ScopedImport {
  scope: string;
  name: string;
  glob: boolean;
  path: string;
  range: Range;
}

/** What a file's switched-off code declares, and where. */
interface SwitchedOffFile {
  ranges: readonly Range[];
  /** The conditions of the module the file is. */
  module: readonly string[];
  items: {
    scope: string;
    name: string;
    range: Range;
    kind: string;
    /** A bare name can mean it: not an impl, a variant or a member. */
    binds: boolean;
  }[];
  imports: ScopedImport[];
  /** What the code around it binds by name, and its globs. */
  outside: { names: { scope: string; name: string }[]; globs: ScopedImport[] };
  /** Scopes where a macro may add items, unless the scope itself is on. */
  macroScopes: string[];
}

export type SwitchedOffCode = ReadonlyMap<string, SwitchedOffFile>;

const inside = (ranges: readonly Range[], { start, end }: Link["range"]) =>
  ranges.some(([from, to]) => from <= start && end <= to);
/** Whether a bare name can mean it: not an impl, a variant or a member. */
const bindsName = (kind: string, identity: string) =>
  !["impl", "variant", "method"].includes(kind) &&
  !/(^|::)impl\b/.test(identity);
const scopeOf = (data: unknown) => {
  const scope = (data as { scope?: unknown } | undefined)?.scope;
  return typeof scope === "string" ? scope : "";
};

export function switchedOffCode(
  switchedOff: Readonly<Record<string, readonly Range[]>> | undefined,
  byPath: ReadonlyMap<string, { result: Result }>,
  /** The module-chain conditions of the file at a path. */
  moduleOf: (path: string) => readonly string[],
): SwitchedOffCode {
  const files = new Map<string, SwitchedOffFile>();
  for (const [path, ranges] of Object.entries(switchedOff ?? {})) {
    const result = byPath.get(path)?.result;
    if (!result) continue;
    const file: SwitchedOffFile = {
      ranges,
      module: moduleOf(path),
      items: [],
      imports: [],
      outside: { names: [], globs: [] },
      macroScopes: [],
    };
    const on = new Set([""]);
    for (const { name, kind, identity, range, data } of result.symbols) {
      const scope = scopeOf(data);
      if (inside(ranges, range))
        file.items.push({
          scope,
          name,
          range: [range.start, range.end],
          kind,
          binds: bindsName(kind, identity),
        });
      else {
        on.add(scope ? `${scope}::${name}` : name);
        if (bindsName(kind, identity)) file.outside.names.push({ scope, name });
      }
    }
    for (const { kind, targetName, range, data } of result.links) {
      if (kind !== "imports") continue;
      const { alias, glob } = (data ?? {}) as Record<string, Json>;
      const use = {
        scope: scopeOf(data),
        name:
          typeof alias === "string" && alias ? alias : lastSegment(targetName),
        glob: !!glob || targetName.endsWith("*"),
        path: targetName,
        range: [range.start, range.end] as const,
      };
      if (inside(ranges, range)) file.imports.push(use);
      else if (use.glob) file.outside.globs.push(use);
      else file.outside.names.push(use);
    }
    const { opaqueItemScopes = [], standardMacroScopes = [] } = (result.data ??
      {}) as {
      opaqueItemScopes?: string[];
      standardMacroScopes?: { scope: string; start: number }[];
    };
    file.macroScopes = [
      ...opaqueItemScopes.filter((scope) => !on.has(scope)),
      ...standardMacroScopes
        .filter(({ start }) => inside(ranges, { start, end: start }))
        .map(({ scope }) => scope),
    ];
    files.set(path, file);
  }
  return files;
}

/** Whether the recorded configuration switches the link's code off. */
export const isSwitchedOff = (
  code: SwitchedOffCode,
  file: string,
  link: Link,
  /** Another pass answered, with the code on. */
  trace: Json | undefined,
) =>
  (trace as { configuration?: string } | undefined)?.configuration ===
    undefined && inside(code.get(file)?.ranges ?? [], link.range);

/** A name the parser knows a local or generic parameter may bind. */
const LEXICAL = [
  "blocked",
  "stdFallbackBlocked",
  "stdFallbackConditional",
  "conditionalBinding",
  "localBinding",
  "typeParameter",
];

/** Whether the answer would be the same with the code switched on. */
export function standsSwitchedOff(
  selection: SelectionFacts,
  code: SwitchedOffCode,
  file: string,
  link: Link,
  rest: Record<string, Json>,
  tcTrace: Json | undefined,
  /** The checkout item it names; undefined for a library answer. */
  target: string | undefined,
  candidates: readonly string[],
  /** The parser proved the same local binding (C-77). */
  local: boolean,
): boolean {
  const off = code.get(file)!;
  const trace = (tcTrace ?? {}) as { receiver?: boolean; entries?: Entry[] };
  // A receiver's type is not worked out in code that is not analysed.
  if (trace.receiver || !trace.entries) return false;
  const site = [
    ...((rest.conditions ?? []) as Json[]).map(String),
    ...off.module,
  ];
  if (
    otherwiseSelected(
      { ...selection, opaqueSelects: false },
      file,
      link,
      rest,
      site,
      trace.entries,
      target,
      candidates,
    )
  )
    return false;
  if (local) return true;
  if (LEXICAL.some((key) => rest[key])) return false;
  const written =
    typeof rest.pathSyntax === "string" ? rest.pathSyntax : link.targetName;
  if (/^\s*</.test(written)) return false;
  const first = /^\s*(?:::\s*)?(?:r#)?([\w$]+)/.exec(written)?.[1];
  if (!first) return false;
  if (first === "crate") return true;
  const { start, end } = link.range;
  const around = off.items.filter(
    ({ range }) => range[0] <= start && end <= range[1],
  );
  // Read from the written place, which rust-analyzer does not know.
  if (first === "self" || first === "super")
    return !around.some(({ kind }) => kind === "module");
  if (first === "Self")
    return !around.some(({ kind }) => kind !== "function" && kind !== "method");
  const scope = scopeOf(rest);
  const visible = (place: string) => inScopeChain(place, scope);
  // The same glob is written around the code too and nothing there comes
  // before it: whatever it binds the name to is what was found.
  const repeats = ({ path }: ScopedImport) =>
    !/^(self|super)\b/.test(path) &&
    off.outside.globs.some((use) => use.path === path && visible(use.scope)) &&
    !off.outside.names.some(
      (item) => item.name === first && visible(item.scope),
    );
  return !(
    off.items.some(
      (item) =>
        item.binds &&
        item.name === first &&
        // `macro_rules!` is in scope by where it is written, not by module.
        (item.kind === "macro" || visible(item.scope)),
    ) ||
    off.imports.some(
      (use) =>
        (use.glob ? !repeats(use) : use.name === first) &&
        visible(use.scope) &&
        !(use.range[0] === start && use.range[1] === end),
    ) ||
    off.macroScopes.some(visible)
  );
}
