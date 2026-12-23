// SPDX-License-Identifier: MIT
// The resolver's index of a project kept from one run of a session to the
// next: which files, packages and declarations there are (`index`). It is
// made from what the implements key is made from (`implementsKeyParts`),
// which leaves out positions alone. Under the same key it is the same index
// but for them, and those are set again.
import { isDeepStrictEqual } from "node:util";
import type { GraphSymbol } from "../../types.js";
import { count } from "../../work.js";
import type { FileFact } from "./model.js";
import { checkKept } from "./resolve-implements.js";
import { index, indexEmbeds } from "./resolve-index.js";
import type { GoResolver } from "./resolve.js";

/** What `index` fills. Nothing else writes it. */
const INDEX = [
  "failedFiles",
  "files",
  "pkgs",
  "symbolsById",
  "localTypes",
  "lossyPackages",
  "failedOnly",
  "byFileKey",
  "decls",
  "members",
  "methodsByName",
  "memberMethodNames",
  "embedsBySource",
  "vendorRoots",
  "fileDirectories",
  "uncertainMethodSets",
] as const;
type GlobalIndex = Pick<GoResolver, (typeof INDEX)[number]>;
interface KeptIndex {
  index: GlobalIndex;
  /** The run's symbol that each of the index's own was made from. */
  madeFrom: Map<string, GraphSymbol>;
}

/**
 * An index is kept only where a program may be (`KeptState.programBytes`),
 * and up to a quarter of that bound. It takes about this many bytes for each
 * symbol, whose data it shares with the kept records (cli/cli: 14 MiB for
 * 26,900 symbols). A quarter is 130,000 symbols on a machine with 16 GiB.
 */
const SYMBOL_BYTES = 512;
const mayKeep = (r: GoResolver) =>
  r.context.kept?.programBytes !== undefined &&
  r.context.symbols.length * SYMBOL_BYTES <= r.context.kept.programBytes / 4;

const nameOf = (r: GoResolver) =>
  r.ignoreLossy ? "go:index-lossless" : "go:index";

/** Fills the resolver's index: with the one kept under `key`, or made anew. */
export function indexOrKept(r: GoResolver, key: string): void {
  if (!mayKeep(r)) return index(r);
  const kept = r.context.kept!;
  let found = kept.take(nameOf(r), key) as KeptIndex | undefined;
  if (found) {
    count("go.indexKept");
    moveSymbols(r, found);
    Object.assign(r, found.index);
    r.toolchainRoute.symbolsById = found.index.symbolsById;
    if (checkKept()) compareWithNew(r);
  } else {
    const madeFrom = new Map(r.context.symbols.map((one) => [one.id, one]));
    // Its own symbols: their positions are set in later runs.
    index(r, (symbol) => ({ ...symbol }));
    const own = Object.fromEntries(INDEX.map((name) => [name, r[name]]));
    found = { index: own as unknown as GlobalIndex, madeFrom };
  }
  kept.set(nameOf(r), key, found);
}

/** Gives the index's symbols the positions they have in this run, and the
 * embeds of their files theirs. */
function moveSymbols(r: GoResolver, { index, madeFrom }: KeptIndex): void {
  const moved: [own: GraphSymbol, now: GraphSymbol][] = [];
  for (const now of r.context.symbols)
    if (madeFrom.get(now.id) !== now) {
      madeFrom.set(now.id, now);
      // One of a file that the index left out has none there.
      const own = index.symbolsById.get(now.id);
      if (own) moved.push([own, now]);
    }
  const fileKey = ({ file, key }: GraphSymbol) => `${file}\u0000${key}`;
  for (const [own] of moved) index.byFileKey.delete(fileKey(own));
  for (const [own, now] of moved) {
    delete own.data;
    Object.assign(own, now);
    index.byFileKey.set(fileKey(own), own);
    index.embedsBySource.delete(own.id);
  }
  const files = new Set(moved.map(([, now]) => now.file));
  for (const file of r.context.files) {
    const info = files.has(file.path) && index.files.get(file.path);
    if (!info) continue;
    const { package: name, ...fact } = (
      file.result.data as unknown as { go: FileFact }
    ).go;
    // A file whose package cannot be trusted has none here (`index`).
    const trusted = info.fact.package !== undefined && name !== undefined;
    info.fact = trusted ? { ...fact, package: name } : fact;
    indexEmbeds(index, file);
  }
  count("go.indexSymbolsMoved", moved.length);
}

/** Under the tests a kept index must be the one that would be made now. */
function compareWithNew(r: GoResolver): void {
  const empty = Object.fromEntries(
    INDEX.map((name) => [name, r[name] instanceof Set ? new Set() : new Map()]),
  );
  const again: GoResolver = { ...r, ...empty, importMemo: new Map() };
  index(again);
  for (const name of INDEX)
    if (
      !isDeepStrictEqual(again[name], r[name]) ||
      (name === "symbolsById" &&
        !isDeepStrictEqual([...again[name].keys()], [...r[name].keys()]))
    )
      throw Error(`The kept Go index differs from a new one in ${name}`);
  count("go.indexChecked");
}
