// SPDX-License-Identifier: MIT
import { hash } from "node:crypto";
import type {
  GraphFile,
  GraphLibrary,
  GraphLink,
  GraphSymbol,
  LibraryEvidence,
  LibraryTarget,
  LinkDraft,
  ParseResult,
  SourceRange,
} from "./types.js";
/** SHA-256 in hex. The one-shot form gives the same digest for less work. */
export const contentHash = (text: string | Uint8Array): string =>
  hash("sha256", text, "hex");
const digest = (parts: unknown[]): string => contentHash(JSON.stringify(parts));
export function fileFacts(
  projectId: string,
  file: Pick<GraphFile, "path" | "module" | "result">,
): { symbols: GraphSymbol[]; links: GraphLink[] } {
  const symbols = fileSymbols(projectId, file);
  const ids = new Map(symbols.map((symbol) => [symbol.key, symbol.id]));
  const { status, links } = file.result;
  const from = { path: file.path, module: file.module, status };
  return { symbols, links: undecidedLinks(projectId, from, links, ids) };
}
/** A file's parsed links before anything is decided for them, in its order.
 * `ids` gives the public id of its symbols by key, `first` the place of the
 * first one among the file's links. */
export function undecidedLinks(
  projectId: string,
  file: { path: string; module: string; status: ParseResult["status"] },
  links: readonly LinkDraft[],
  ids: ReadonlyMap<string, string>,
  first = 0,
): GraphLink[] {
  const linkId = parsedLinkIds(projectId, file.module, file.path);
  return links.map((link, index) => ({
    ...link,
    id: linkId(first + index),
    file: file.path,
    module: file.module,
    origin: "parse" as const,
    sourceStatus: file.status,
    targetStatus: null,
    candidates: [],
    sourceId: link.sourceKey === null ? null : ids.get(link.sourceKey)!,
    targetId: null,
    resolution: "unresolved",
  }));
}
/** A file's symbols as the store names them, without its links' ids. */
export function fileSymbols(
  projectId: string,
  file: Pick<GraphFile, "path" | "module" | "result">,
): GraphSymbol[] {
  const ordinals = new Map<string, number>();
  const ordered = [...file.result.symbols].sort(
    (a, b) =>
      a.range.start - b.range.start ||
      a.range.end - b.range.end ||
      compare(a.key, b.key),
  );
  const assigned = new Map<string, number>();
  for (const symbol of ordered) {
    const group = JSON.stringify([symbol.kind, symbol.identity]);
    const ordinal = ordinals.get(group) ?? 0;
    assigned.set(symbol.key, ordinal);
    ordinals.set(group, ordinal + 1);
  }
  return file.result.symbols.map((symbol) => ({
    ...symbol,
    id: `symbol:${digest(["v2", projectId, file.module, file.path, symbol.kind, symbol.identity, assigned.get(symbol.key)])}`,
    ordinal: assigned.get(symbol.key)!,
    file: file.path,
    module: file.module,
    status: file.result.status,
  }));
}
export const validSourceRange = (value: SourceRange, length: number): boolean =>
  Number.isInteger(value.start) &&
  Number.isInteger(value.end) &&
  value.start >= 0 &&
  value.end >= value.start &&
  value.end <= length;

/** Results found valid once their module had finished, each with the text it
 * was checked against. */
const checked = new WeakMap<import("./types.js").ParseResult, string>();
/**
 * `validateResult` for a result that is written next: the write leaves its
 * own check out for this very object, once (`takeChecked`). Only for a result
 * that nothing changes in between.
 */
export function checkForWrite(
  text: string,
  result: import("./types.js").ParseResult,
): void {
  validateResult(text, result);
  checked.set(result, text);
}
/** Whether `checkForWrite` passed this object with this text; true once. */
export function takeChecked(
  text: string,
  result: import("./types.js").ParseResult,
): boolean {
  const known = checked.has(result) && checked.get(result) === text;
  checked.delete(result);
  return known;
}
export function validateResult(
  text: string,
  result: import("./types.js").ParseResult,
): void {
  if (!["clean", "partial", "failed"].includes(result.status))
    throw Error("Invalid parse status");
  if (
    result.failureKind !== undefined &&
    !["content", "transient"].includes(result.failureKind)
  )
    throw Error("Invalid parse failure kind");
  if (result.status !== "clean" && !result.diagnostics.length)
    throw Error("Incomplete parse needs a diagnostic");
  const range = (value: SourceRange) => {
    if (!validSourceRange(value, text.length))
      throw Error("Invalid UTF-16 range");
  };
  const keys = new Set<string>();

  for (const symbol of result.symbols) {
    range(symbol.range);
    if (
      !symbol.key ||
      !symbol.name ||
      !symbol.kind ||
      !symbol.identity ||
      keys.has(symbol.key)
    )
      throw Error("Duplicate or empty symbol identity/key");
    keys.add(symbol.key);
  }
  for (const link of result.links) {
    range(link.range);
    // Library targets are decisions (resolve or analysis), never parse facts.
    if (Object.hasOwn(link, "libraries"))
      throw Error("Parse links cannot carry library targets");
    if (
      !link.kind ||
      !link.targetName ||
      (link.sourceKey !== null && !keys.has(link.sourceKey))
    )
      throw Error("Invalid link source/kind/target name");
  }
  for (const diagnostic of result.diagnostics) {
    if (!diagnostic.message) throw Error("Empty diagnostic");
    if (diagnostic.range) range(diagnostic.range);
  }
  // Facts must survive persistence without lossy JSON conversions. Only a
  // cycle, or nesting JSON.stringify refuses too, runs out of stack here.
  try {
    checkJson(result);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw Error("Non-JSON parse facts", { cause: error });
  }
}
function checkJson(value: unknown): void {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object") throw Error("Non-JSON parse facts");
  // An array's holes are skipped and its named properties checked.
  if (Array.isArray(value)) {
    for (const item of Object.values(value)) checkJson(item);
    return;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype)
    throw Error("Non-JSON parse facts");
  for (const key in value)
    if (Object.hasOwn(value, key))
      checkJson((value as Record<string, unknown>)[key]);
}

/** The ids of a file's parsed links, by their place in its parse result. */
export function parsedLinkIds(
  project: string,
  module: string,
  file: string,
): (position: number) => string {
  const parts = JSON.stringify(["v1", project, module, file]).slice(0, -1);
  return (position) => `link:${contentHash(`${parts},${position}]`)}`;
}
/** A file's result as text, its own fields in one order: equal results have
 * equal texts, whichever module or store gave them. */
export function resultText(result: ParseResult): string {
  const { status, failureKind, diagnostics, symbols, links, data } = result;
  const place = ({ start, end }: SourceRange) => ({ start, end });
  return JSON.stringify({
    status,
    failureKind,
    diagnostics,
    symbols: symbols.map(({ key, name, kind, identity, range, data }) => ({
      key,
      name,
      kind,
      identity,
      range: place(range),
      data,
    })),
    links: links.map(({ sourceKey, kind, targetName, range, data }) => ({
      sourceKey,
      kind,
      targetName,
      range: place(range),
      data,
    })),
    data,
  });
}
/** Locale-independent UTF-16 lexicographic order. */
export const compare = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;
export const addedLinkId = (
  project: string,
  module: string,
  file: string,
  key: string,
): string => `link:${digest(["v2", project, module, file, "analysis", key])}`;

/**
 * What each evidence kind can prove. `symbol: false`: it names the unit only;
 * `"required"`: it proves a member, so the symbol must be given.
 * `definite: false`: it only makes the target possible, so it is never a
 * link target (a link is resolved only to targets the source proves).
 */
export const libraryEvidence: Readonly<
  Record<LibraryEvidence, { symbol: boolean | "required"; definite: boolean }>
> = {
  "import-path": { symbol: false, definite: true },
  "import-binding": { symbol: true, definite: true },
  "qualified-path": { symbol: true, definite: true },
  "explicit-trait": { symbol: true, definite: true },
  "declared-builtin": { symbol: true, definite: true },
  "reference-directive": { symbol: false, definite: true },
  "glob-import": { symbol: true, definite: false },
  "declaring-owner": { symbol: "required", definite: true },
  "toolchain-declaring-path": { symbol: "required", definite: true },
};
/**
 * The manifests and lockfiles that can state a library version, by file name,
 * per ecosystem. A version's source must be one of its ecosystem's files (a
 * `go.mod` never states an npm version); an ecosystem not listed takes no
 * version. The single list both the indexer's and the store's checks use.
 */
export const versionFiles: Readonly<Record<string, readonly string[]>> = {
  npm: [
    "package.json",
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "deno.json",
    "deno.lock",
  ],
  node: ["package.json"],
  go: ["go.mod", "go.sum", "go.work", "go.work.sum"],
  "go-std": ["go.mod", "go.work"],
  cargo: ["Cargo.toml", "Cargo.lock"],
};
/** Whether the text has a C0 control character or DEL. */
const hasControlCharacter = (value: string) => {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  value.trim() === value &&
  !hasControlCharacter(value);
/**
 * Checks a module's library target and returns its stored form with a
 * deterministic, project-independent id. The evidence kind is required.
 */
export function libraryTarget(
  value: LibraryTarget,
  definite: boolean,
  /** Whether a path is a clean manifest/lockfile context file in the snapshot. */
  versionSource: (path: string) => boolean = () => false,
): GraphLibrary {
  const known = [
    "ecosystem",
    "unit",
    "symbol",
    "version",
    "versionSource",
    "evidence",
  ];
  const evidence =
    value &&
    typeof value === "object" &&
    Object.hasOwn(libraryEvidence, value.evidence)
      ? libraryEvidence[value.evidence]
      : undefined;
  if (
    !evidence ||
    Object.keys(value).some((key) => !known.includes(key)) ||
    typeof value.ecosystem !== "string" ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(value.ecosystem) ||
    !text(value.unit, 1024) ||
    (value.symbol !== undefined && !text(value.symbol, 1024)) ||
    (value.version !== undefined && !text(value.version, 256))
  )
    throw Error(
      "Invalid library target: ecosystem, unit and a known evidence kind are required",
    );
  if (value.symbol !== undefined && !evidence.symbol)
    throw Error(
      `Library evidence ${value.evidence} names a unit, not a symbol`,
    );
  // A version is a fact about the checkout: it must name the manifest or
  // lockfile in the snapshot that states it.
  if ((value.version === undefined) !== (value.versionSource === undefined))
    throw Error(
      "A library version needs the manifest or lockfile that states it, and only with a version",
    );
  if (
    value.versionSource !== undefined &&
    (!text(value.versionSource, 4096) ||
      !versionFiles[value.ecosystem]?.includes(
        value.versionSource.split("/").at(-1)!,
      ))
  )
    throw Error(
      `A library version's source must be one of the ${value.ecosystem} manifests or lockfiles (${(versionFiles[value.ecosystem] ?? []).join(", ") || "none for this ecosystem"})`,
    );
  if (value.versionSource !== undefined && !versionSource(value.versionSource))
    throw Error(
      "A library version's source must be a clean manifest or lockfile in the snapshot",
    );
  if (value.symbol === undefined && evidence.symbol === "required")
    throw Error(`Library evidence ${value.evidence} needs the member's symbol`);
  if (definite && !evidence.definite)
    throw Error(
      `Library evidence ${value.evidence} only makes a target possible`,
    );
  return {
    id: `library:${digest(["v1", value.ecosystem, value.unit, value.version ?? null, value.symbol ?? null])}`,
    ecosystem: value.ecosystem,
    unit: value.unit,
    ...(value.symbol === undefined ? {} : { symbol: value.symbol }),
    ...(value.version === undefined
      ? {}
      : { version: value.version, versionSource: value.versionSource! }),
    evidence: value.evidence,
  };
}
