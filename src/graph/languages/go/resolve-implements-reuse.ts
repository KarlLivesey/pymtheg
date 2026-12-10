// SPDX-License-Identifier: MIT
// C-56c: the implements decisions made again only where an edit can change
// them. A type/interface pair's decision reads the method sets and
// signatures of the type and the interface, which come from declarations
// in their packages and in the packages those import, transitively (Go
// names another package's types only through an import); dependency and
// standard-library facts change only with the contexts, which are in the
// key's global part. The one project-wide fact a pair reads is whether an
// unexported interface method can be carried out of the project
// (`hiddenCarrier`), decided again per key below.
import type { GraphSymbol } from "../../types.js";
import { TYPE_KINDS } from "./model.js";
import type { ImplementsDecisions } from "./resolve-implements.js";
import { hiddenCarrier, reachSet } from "./resolve-reach.js";
import { memoSet } from "./resolve-memo.js";
import { pkgOf } from "./resolve-scope.js";
import type { GoResolver } from "./resolve.js";

/** What a build keeps so that the next can make its decisions again. */
export interface ImplementsReuse {
  /** The key's facts other than the Go files (contexts, directories). */
  global: string;
  /** Each Go file's key part and package key. */
  files: [path: string, part: string, pkg: string][];
  /** Each hidden-method key asked (package, name): its carrier, or null. */
  hidden: [key: string, carrier: string | null][];
}

/** The previous decisions, as far as they still stand for this build. */
export interface Previous {
  possible: Set<string>;
  implementers: Map<string, ImplementsDecisions["implementers"][number]>;
  hidden: Map<string, string | null>;
  /** A symbol whose package may read an edited declaration. */
  dirty: (symbol: GraphSymbol) => boolean;
  /** The type symbols that are dirty: the only new carriers possible. */
  dirtyTypes: GraphSymbol[];
}

export const pairKey = (type: string, iface: string) => `${type}\u0000${iface}`;
export const hiddenKey = (pkgKey: string, name: string) =>
  `${pkgKey}\u0000${name}`;

/**
 * What the previous decisions say for this build, or undefined when they
 * cannot be used: no previous, a fact outside the Go files changed, or an
 * edited file in no package. A package is dirty when a file of it changed
 * (added, removed, or its part: its imports, declarations, build
 * constraints or status), or when its import closure (`reachSet`, which
 * takes a lossy package to reach every package) holds such a package.
 */
export function previousFor(
  r: GoResolver,
  decisions: ImplementsDecisions,
  reuse: ImplementsReuse,
  global: string,
  files: readonly (readonly [string, string])[],
): Previous | undefined {
  if (reuse.global !== global) return undefined;
  const before = new Map(
    reuse.files.map(([path, part, pkg]) => [path, { part, pkg }] as const),
  );
  const edited = new Set<string>();
  const now = new Set<string>();
  for (const [path, part] of files) {
    now.add(path);
    const old = before.get(path);
    if (old?.part === part) continue;
    const pkg = r.files.get(path)?.pkg?.key;
    if (pkg === undefined) return undefined;
    edited.add(pkg);
    if (old) edited.add(old.pkg);
  }
  for (const [path, { pkg }] of before) if (!now.has(path)) edited.add(pkg);
  const dirtyPackages = new Set<string>();
  for (const key of [...r.pkgs.keys(), ...r.failedOnly.keys()])
    for (const reached of reachSet(r, key))
      if (edited.has(reached)) {
        dirtyPackages.add(key);
        break;
      }
  const dirty = (symbol: GraphSymbol) => {
    const pkg = pkgOf(r, symbol);
    return !pkg || dirtyPackages.has(pkg.key);
  };
  const dirtyTypes = [...r.symbolsById.values()].filter(
    (symbol) => TYPE_KINDS.has(symbol.kind) && dirty(symbol),
  );
  return {
    possible: new Set(
      decisions.possible.map(([type, iface]) => pairKey(type, iface)),
    ),
    implementers: new Map(
      decisions.implementers.map((entry) => [
        pairKey(entry[0], entry[1]),
        entry,
      ]),
    ),
    hidden: new Map(reuse.hidden),
    dirty,
    dirtyTypes,
  };
}

/**
 * The carriers of hidden methods, asked once per key: from the previous
 * answer where it stands (a carrier still in a clean package; no carrier,
 * and none among the dirty types), else from every type.
 */
export function hiddenAnswers(r: GoResolver, previous: Previous | undefined) {
  const answers = new Map<string, string | null>();
  const carrier = (name: string, pkgKey: string): string | null => {
    const key = hiddenKey(pkgKey, name);
    const known = answers.get(key);
    if (known !== undefined) return known;
    const before = previous?.hidden.get(key);
    const cutoffs = r.cutoffs;
    let found: string | null | undefined;
    if (before !== undefined) {
      if (before === null)
        found =
          hiddenCarrier(r, name, pkgKey, previous!.dirtyTypes)?.id ?? null;
      else {
        const type = r.symbolsById.get(before);
        if (type && !previous!.dirty(type)) found = before;
      }
    }
    found ??= hiddenCarrier(r, name, pkgKey)?.id ?? null;
    // Kept, as `hiddenReachable` keeps its answer, only when no lookup was
    // cut on the way.
    if (r.cutoffs === cutoffs) {
      answers.set(key, found);
      memoSet(r.hiddenMemo, key, found !== null);
    }
    return found;
  };
  /** Whether a key the previous decisions read now answers otherwise. */
  const changed = (name: string, pkgKey: string) => {
    const before = previous?.hidden.get(hiddenKey(pkgKey, name));
    return (
      before !== undefined &&
      (before === null) !== (carrier(name, pkgKey) === null)
    );
  };
  return { answers, carrier, changed };
}
