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

/** The paths only private sources hold, and their import inventories. */
export function localPaths(
  registry: Registry,
  paths: Iterable<string>,
): Set<string> {
  const local = new Set<string>(),
    shared = new Set<string>();
  for (const source of registry.sources)
    for (const document of source.documents)
      (source.private ? local : shared).add(document.path);
  for (const path of shared) local.delete(path);
  const inventories = registry.sources
    .filter((s) => s.private)
    .map((s) => `.pymtheg-imports/${encodeURIComponent(s.id)}`);
  for (const path of paths)
    if (
      inventories.some(
        (base) =>
          path === base + ".json" ||
          (path.startsWith(base + "-") &&
            /^-\d+\.json$/.test(path.slice(base.length))),
      )
    )
      local.add(path);
  return local;
}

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
 * private sources' documents, inventories and registry entries.
 */
export function withLocalDesign(
  folder: readonly ArchitectureDocument[],
  held: readonly ArchitectureDocument[],
): ArchitectureDocument[] {
  const heldByPath = new Map(held.map((d) => [d.path, d.text]));
  const boundary = designBoundary((p) => heldByPath.get(p), heldByPath.keys());
  if (!boundary.local.size) return [...folder];
  const local = boundary.local;
  const heldRegistry = sourceRegistry(held);
  const out = new Map(folder.map((d) => [d.path, d.text]));
  for (const path of local) out.set(path, heldByPath.get(path)!);
  const registry = sourceRegistry(folder);
  out.set(
    sourceRegistryPath,
    registryDocument({
      ...registry,
      sources: [
        ...registry.sources.filter(
          (s) => !heldRegistry.sources.some((h) => h.private && h.id === s.id),
        ),
        ...heldRegistry.sources.filter((s) => s.private),
      ],
      nativeDocuments: [
        ...registry.nativeDocuments,
        ...heldRegistry.nativeDocuments.filter((p) => local.has(p)),
      ],
      divergedDocuments: [
        ...registry.divergedDocuments,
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
