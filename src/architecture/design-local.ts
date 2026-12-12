// SPDX-License-Identifier: MIT
/**
 * Private design sources: an import marked private keeps its documents on
 * this machine. They stay in the planning store (ignored by Git) and never
 * reach the committed design folder (`.pymtheg/design/`), nor do their
 * import inventory or their entries in the source and heading registries.
 *
 * `sharedDesign` gives the documents as the folder holds them; on loading
 * the folder (a pull, a branch switch) `withLocalDesign` adds back the
 * store's local part. A project with no private source is unchanged: every
 * document is shared, byte for byte.
 */
import { hash } from "../shared/identity.js";
import { headingRegistryPath } from "./headings.js";
import { reviewGateFolder } from "./review-gate.js";
import {
  registryDocument,
  sourceRegistry,
  sourceRegistryPath,
} from "./import-merge.js";
import type { ArchitectureDocument } from "./schema.js";

type Registry = ReturnType<typeof sourceRegistry>;
interface HeadingRegistry {
  documents: { path: string }[];
  moveWarnings?: string[];
  moveCandidates?: { fromPath: string; toPaths: string[] }[];
  [key: string]: unknown;
}

/** Paths the shared design holds: a shared source's documents and the
 * native ones. */
function sharedClaims(registry: Registry) {
  const shared = new Set(registry.nativeDocuments);
  for (const source of registry.sources)
    if (!source.private)
      for (const document of source.documents) shared.add(document.path);
  return shared;
}

/** The paths only private sources hold, and their import inventories. A
 * path the shared design also holds is shared: its text is the shared one. */
export function localPaths(
  registry: Registry,
  paths: Iterable<string>,
): Set<string> {
  const local = new Set<string>(),
    shared = sharedClaims(registry);
  for (const source of registry.sources)
    if (source.private)
      for (const document of source.documents)
        if (!shared.has(document.path)) local.add(document.path);
  const privateInventories = new Set<string>();
  const sharedInventories = new Set<string>();
  for (const source of registry.sources) {
    // An unpaired surrogate cannot name an encoded inventory.
    if (!source.private && /\p{Cs}/u.test(source.id)) continue;
    const path = `.pymtheg-imports/${encodeURIComponent(source.id)}.json`;
    if (source.private) privateInventories.add(path);
    else if (source.documents.some((d) => d.path === path))
      sharedInventories.add(path);
  }
  // An ID ending in a number can look like a private inventory's
  // collision suffix. Only an exact shared owner rules out that suffix.
  for (const path of paths)
    if (
      privateInventories.has(path) ||
      (!sharedInventories.has(path) &&
        privateInventories.has(path.replace(/-\d+\.json$/, ".json")))
    )
      local.add(path);
  return local;
}

/**
 * Paths a private source holds that the shared design holds too (a pulled
 * shared source or native document at the same path): the design keeps the
 * shared text there, and the private source's text stays in this machine's
 * history only. Each is a conflict for the user to resolve.
 */
export function privateConflicts(
  documents: readonly ArchitectureDocument[],
): { path: string; source: string }[] {
  const registry = sourceRegistry(documents),
    shared = sharedClaims(registry);
  return registry.sources
    .filter((s) => s.private)
    .flatMap((s) =>
      s.documents
        .filter((d) => shared.has(d.path))
        .map((d) => ({ path: d.path, source: s.label })),
    )
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** How a conflict reads in a reply. */
export const privateConflictText = (c: { path: string; source: string }) =>
  `${c.path}: the shared design and the private source ${JSON.stringify(c.source)} both hold it; the shared text is kept and the private text stays in this machine's history. To resolve it, rename the document in the private source and import that source again.`;

const touches = (local: Set<string>, text: string) =>
  [...local].some((path) => text.includes(path));

/** The registries as the folder holds them: the private sources' entries out. */
function sharedRegistry(registry: Registry, local: Set<string>) {
  return registryDocument({
    ...registry,
    sources: registry.sources.filter((s) => !s.private),
    nativeDocuments: registry.nativeDocuments.filter((p) => !local.has(p)),
    divergedDocuments: registry.divergedDocuments.filter(
      (d) => !local.has(d.path),
    ),
  }).text;
}
function sharedHeadings(text: string, local: Set<string>) {
  const registry = JSON.parse(text) as HeadingRegistry;
  return JSON.stringify(
    {
      ...registry,
      ...(registry.moveWarnings
        ? {
            moveWarnings: registry.moveWarnings.filter(
              (w) => !touches(local, w),
            ),
          }
        : {}),
      ...(registry.moveCandidates
        ? {
            moveCandidates: registry.moveCandidates.filter(
              (c) =>
                !local.has(c.fromPath) && !c.toPaths.some((p) => local.has(p)),
            ),
          }
        : {}),
      documents: registry.documents.filter((d) => !local.has(d.path)),
    },
    null,
    2,
  );
}

const isGate = (path: string) =>
  path.startsWith(reviewGateFolder) && path.endsWith(".json");
/** A review gate as the folder holds it: an input only private sources hold
 * is named by a fixed label, never by its path; undefined when it names
 * none. The store keeps the gate as it is, so it still works locally. */
function sharedGate(text: string, local: Set<string>): string | undefined {
  let gate: { inputs?: unknown } | null;
  try {
    gate = JSON.parse(text) as { inputs?: unknown } | null;
  } catch {
    return undefined;
  }
  const inputs = gate?.inputs;
  if (
    !Array.isArray(inputs) ||
    !inputs.some((p) => typeof p === "string" && local.has(p))
  )
    return undefined;
  let n = 0;
  return (
    JSON.stringify(
      {
        ...gate,
        inputs: inputs.map((p: unknown) =>
          typeof p === "string" && local.has(p) ? `private input ${++n}` : p,
        ),
      },
      null,
      2,
    ) + "\n"
  );
}

/**
 * How the folder holds the head's documents: `local` paths are left out and
 * a registry document's text is given in its shared form by `shared`
 * (undefined when the document is written as stored).
 */
export function designBoundary(
  read: (path: string) => string | undefined,
  paths: Iterable<string>,
) {
  const registryText = read(sourceRegistryPath);
  const registry = sourceRegistry(
    registryText === undefined
      ? []
      : [{ path: sourceRegistryPath, text: registryText }],
  );
  if (!registry.sources.some((s) => s.private))
    return { local: new Set<string>(), shared: () => undefined };
  const local = localPaths(registry, paths);
  return {
    local,
    shared: (path: string): string | undefined => {
      if (path === sourceRegistryPath) return sharedRegistry(registry, local);
      if (path === headingRegistryPath) {
        const text = read(path);
        return text === undefined ? undefined : sharedHeadings(text, local);
      }
      if (isGate(path)) {
        const text = read(path);
        return text === undefined ? undefined : sharedGate(text, local);
      }
      return undefined;
    },
  };
}

/** The documents as the folder holds them. */
export function sharedDesign(
  documents: readonly ArchitectureDocument[],
): ArchitectureDocument[] {
  const byPath = new Map(documents.map((d) => [d.path, d.text]));
  const boundary = designBoundary((p) => byPath.get(p), byPath.keys());
  return documents
    .filter((d) => !boundary.local.has(d.path))
    .map((d) => {
      const text = boundary.shared(d.path);
      return text === undefined ? d : { path: d.path, text };
    });
}

/**
 * The folder's documents with the store's local part added back: the
 * private sources' documents, inventories and registry entries. The two
 * registries are merged first: a path the folder holds, or a shared source
 * or native document claims, keeps the folder's text and is never replaced
 * by a private one (`privateConflicts` names it).
 */
export function withLocalDesign(
  folder: readonly ArchitectureDocument[],
  held: readonly ArchitectureDocument[],
): ArchitectureDocument[] {
  const heldByPath = new Map(held.map((d) => [d.path, d.text]));
  const heldRegistry = sourceRegistry(held);
  const privateSources = heldRegistry.sources.filter((s) => s.private);
  if (!privateSources.length) return [...folder];
  const out = new Map(folder.map((d) => [d.path, d.text]));
  const registry = sourceRegistry(folder);
  const claimed = sharedClaims(registry);
  // A folder document no folder entry claims is the folder's own: recorded
  // as native, so a later write keeps it in the folder.
  const unclaimed = privateSources
    .flatMap((s) => s.documents.map((d) => d.path))
    .filter((path) => out.has(path) && !claimed.has(path));
  const merged = {
    ...registry,
    sources: [
      ...registry.sources.filter(
        (s) => !privateSources.some((h) => h.id === s.id),
      ),
      ...privateSources,
    ],
    nativeDocuments: [...registry.nativeDocuments, ...unclaimed],
    divergedDocuments: registry.divergedDocuments,
  };
  // A gate the folder holds in the shared form of this store's own keeps
  // the store's text, with its private inputs named.
  const heldLocal = localPaths(heldRegistry, heldByPath.keys());
  for (const [path, text] of out) {
    const mine = isGate(path) ? heldByPath.get(path) : undefined;
    if (mine !== undefined && sharedGate(mine, heldLocal) === text)
      out.set(path, mine);
  }
  const local = localPaths(merged, heldByPath.keys());
  for (const path of out.keys()) local.delete(path);
  for (const path of local) out.set(path, heldByPath.get(path)!);
  out.set(
    sourceRegistryPath,
    registryDocument({
      ...merged,
      nativeDocuments: [
        ...merged.nativeDocuments,
        ...heldRegistry.nativeDocuments.filter((p) => local.has(p)),
      ],
      divergedDocuments: [
        ...merged.divergedDocuments,
        ...heldRegistry.divergedDocuments.filter((d) => local.has(d.path)),
      ],
    }).text,
  );
  const heldHeadings = heldByPath.get(headingRegistryPath);
  if (heldHeadings !== undefined) {
    const mine = JSON.parse(heldHeadings) as HeadingRegistry;
    const theirs = out.has(headingRegistryPath)
      ? (JSON.parse(out.get(headingRegistryPath)!) as HeadingRegistry)
      : { ...mine, documents: [], moveWarnings: [], moveCandidates: [] };
    const documents = [
      ...theirs.documents,
      ...mine.documents.filter((d) => local.has(d.path)),
    ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const warnings = [
      ...(theirs.moveWarnings ?? []),
      ...(mine.moveWarnings ?? []).filter((w) => touches(local, w)),
    ];
    const candidates = [
      ...(theirs.moveCandidates ?? []),
      ...(mine.moveCandidates ?? []).filter(
        (c) => local.has(c.fromPath) || c.toPaths.some((p) => local.has(p)),
      ),
    ];
    out.set(
      headingRegistryPath,
      JSON.stringify(
        {
          ...theirs,
          ...(warnings.length || theirs.moveWarnings
            ? { moveWarnings: warnings }
            : {}),
          ...(candidates.length || theirs.moveCandidates
            ? { moveCandidates: candidates }
            : {}),
          documents,
        },
        null,
        2,
      ),
    );
  }
  return [...out].map(([path, text]) => ({ path, text }));
}

/**
 * A snapshot's document identities as the folder would hold them, for an
 * export: local paths left out and each registry given its shared text
 * (listed in `texts`, by hash). `text` gives a stored text by its hash; only
 * the registries' texts are read.
 */
export function sharedSnapshot(
  documents: readonly { path: string; hash: string }[],
  text: (hash: string) => string | undefined,
) {
  const byPath = new Map(documents.map((d) => [d.path, d.hash]));
  const boundary = designBoundary((path) => {
    const at = byPath.get(path);
    return at === undefined ? undefined : text(at);
  }, byPath.keys());
  const texts: { hash: string; text: string }[] = [];
  const kept = documents
    .filter((d) => !boundary.local.has(d.path))
    .map((d) => {
      const shared = boundary.shared(d.path);
      if (shared === undefined) return d;
      const at = hash(shared);
      texts.push({ hash: at, text: shared });
      return { path: d.path, hash: at };
    });
  return { documents: kept, texts, local: boundary.local };
}
