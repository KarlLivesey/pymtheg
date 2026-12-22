// SPDX-License-Identifier: MIT
import { architectureLimits } from "./limits.js";
import { z } from "zod";
import { hash, hashParts } from "../shared/identity.js";
import { remember, type IndexCache } from "./index-cache.js";
import { checkedHash } from "./stored-document.js";
import { documentPlanItems } from "./plan-text.js";
import { documentSchema, type ArchitectureDocument } from "./schema.js";
import {
  architectureHeadings,
  headingIdentifier,
  headingRegistryPath,
  type ArchitectureHeading,
} from "./headings.js";
export { headingRegistryPath };
const storedHeading = z.object({
  id: z.string(),
  line: z.number().int().nonnegative(),
  title: z.string(),
  key: z.string(),
  bodyHash: z.string(),
  hasBody: z.boolean(),
  anchor: z.string().optional(),
});
const registrySchema = z.object({
  schema: z.literal("pymtheg.heading-identities/v1"),
  moveWarnings: z.array(z.string()).optional(),
  moveCandidates: z
    .array(
      z.object({
        fromId: z.string(),
        title: z.string(),
        fromPath: z.string(),
        toPaths: z.array(z.string()),
        linked: z.boolean(),
      }),
    )
    .optional(),
  documents: z.array(
    z.object({
      path: documentSchema.shape.path,
      hash: z.string().nullable(),
      headings: z.array(storedHeading),
      reservedIds: z.array(z.string()).default([]),
    }),
  ),
});
type StoredHeading = z.infer<typeof storedHeading>;
/** A document's headings, parsed once for its text. Read only. */
const headingsOf = (
  cache: IndexCache | undefined,
  d: ArchitectureDocument,
  contentHash = checkedHash(cache, d),
) =>
  remember(
    cache,
    hashParts("headings", d.path, contentHash, cache?.headingState ?? ""),
    () => architectureHeadings(d.text, d.path),
  );
/** The heading registry among `documents`, parsed once for its text. Read
 * only. */
function readRegistry(
  documents: readonly ArchitectureDocument[],
  cache: IndexCache | undefined,
) {
  const doc = documents.find((d) => d.path === headingRegistryPath);
  return doc
    ? remember(
        cache,
        hashParts("heading registry", checkedHash(cache, doc)),
        () => registrySchema.parse(JSON.parse(doc.text)),
      )
    : null;
}
const legacyId = (path: string, heading: ArchitectureHeading) =>
  "heading:" + path + "#" + (heading.anchor ?? heading.slug);
/** Resolved only against the exact bytes recorded by the identity registry. */
export function identifiedHeadings(
  documents: readonly ArchitectureDocument[],
  cache?: IndexCache,
) {
  const result = new Map<string, (ArchitectureHeading & { id: string })[]>(),
    warnings: string[] = [];
  let registry: z.infer<typeof registrySchema> | null = null,
    invalid = false;
  try {
    registry = readRegistry(documents, cache);
    warnings.push(...(registry?.moveWarnings ?? []));
  } catch {
    invalid = true;
    warnings.push(
      "Heading identity metadata is invalid; legacy links were not rebound.",
    );
  }
  const byPath = new Map(registry?.documents.map((d) => [d.path, d]) ?? []);
  for (const document of documents.filter((d) => /\.(md|rst)$/i.test(d.path))) {
    // The first parse reads and verifies the stored text. Later revisions
    // with the same path and digest can reuse it until the database changes.
    const contentHash = checkedHash(cache, document),
      headings = headingsOf(cache, document, contentHash),
      stored = byPath.get(document.path),
      valid = stored?.hash === contentHash;
    const missingRstEntry = /\.rst$/i.test(document.path) && !stored;
    if (
      headings.length &&
      ((registry && !valid && !missingRstEntry) || invalid)
    )
      warnings.push(
        `${document.path}: heading identity metadata does not match these bytes; review affected links.`,
      );
    const byLine = new Map(
      valid ? stored.headings.map((h) => [h.line, h.id]) : [],
    );
    result.set(
      document.path,
      headings.map((heading) => ({
        ...heading,
        id:
          byLine.get(heading.line) ??
          (!registry && !invalid
            ? legacyId(document.path, heading)
            : "heading:" +
              hash(document.path + "\0" + contentHash + "\0" + heading.line)),
      })),
    );
  }
  return { headings: result, warnings };
}
/** How many of `before`'s non-blank section lines `after` still has. */
function sharedLines(before: ArchitectureHeading, after: ArchitectureHeading) {
  const kept = new Set(bodyLines(after));
  return new Set(bodyLines(before).filter((l) => kept.has(l))).size;
}
/** A section's non-blank lines below its heading: never the heading line,
 * its title or an RST adornment, which every same-title section shares. */
const bodyLines = (h: ArchitectureHeading) =>
  h.text
    .split("\n")
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l && l !== h.title && !/^(\S)\1+$/.test(l));
/** Preserve an old identity only where matching is unambiguous; never use ordinal position. */
export function prepareHeadingIdentities(
  current: readonly ArchitectureDocument[],
  next: readonly ArchitectureDocument[],
  cache?: IndexCache,
  /** The heading IDs a planning record of the next design links to, when
   * found elsewhere (prepared-save.ts `linkedHeadings`); else read from the
   * plans among `next`. */
  linked?: ReadonlySet<string>,
): ArchitectureDocument[] {
  const previous = identifiedHeadings(current, cache);
  const oldRegistry = readRegistry(current, cache),
    oldRecords = new Map(oldRegistry?.documents.map((d) => [d.path, d]) ?? []),
    currentByPath = new Map(current.map((d) => [d.path, d])),
    nextPaths = new Set(next.map((d) => d.path));
  // Match content across the whole refresh before matching headings by path.
  // The vacated path may itself receive a new document in this same refresh.
  // Only unique exact content establishes a move; copies remain ambiguous.
  const beforeByHash = new Map<string, string[]>(),
    afterByHash = new Map<string, string[]>();
  for (const [documents, groups] of [
    [current, beforeByHash],
    [next, afterByHash],
  ] as const)
    for (const d of documents)
      if (/\.(md|rst)$/i.test(d.path)) {
        const key = checkedHash(cache, d),
          paths = groups.get(key) ?? [];
        paths.push(d.path);
        groups.set(key, paths);
      }
  const movedFrom = new Map<string, string>();
  for (const [key, paths] of beforeByHash) {
    const destinations = afterByHash.get(key);
    if (
      paths.length === 1 &&
      destinations?.length === 1 &&
      paths[0] !== destinations[0]
    )
      movedFrom.set(destinations[0]!, paths[0]!);
  }
  const movedAway = new Set(movedFrom.values());
  const nextHeadings = new Map(
    next
      .filter((d) => /\.(md|rst)$/i.test(d.path))
      .map((d) => [d.path, headingsOf(cache, d)]),
  );
  const candidates = new Map<string, Set<string>>();
  const namedCandidates = new Map<string, Set<string>>();
  const headingKey = (h: ArchitectureHeading) => h.title + "\0" + h.bodyHash;
  for (const [path, hs] of nextHeadings)
    if (!currentByPath.has(path))
      for (const h of hs)
        if (h.hasBody) {
          const paths = candidates.get(headingKey(h)) ?? new Set<string>();
          paths.add(path);
          candidates.set(headingKey(h), paths);
          const named = namedCandidates.get(h.title) ?? new Set<string>();
          named.add(path);
          namedCandidates.set(h.title, named);
        }
  const uncertainIds = new Set<string>(),
    moveWarnings: string[] = [];
  const linkedTargets = new Set<string>(linked);
  for (const document of linked ? [] : next) {
    // Read as the index reads a plan (invalid data it reports).
    for (const item of documentPlanItems(document.path, document.text))
      for (const link of item.links) linkedTargets.add(link.target);
  }
  // Whether `path` still holds a heading titled `title` in the refresh.
  const holds = (path: string, title: string) =>
    (nextHeadings.get(path) ?? []).some((h) => h.title === title);
  // A candidate from an earlier refresh stays only while a destination
  // still holds a heading of that title (and, when it was linked, while the
  // plan still links it); one whose identity a heading holds again is
  // resolved below.
  const moveCandidates = new Map(
    (oldRegistry?.moveCandidates ?? [])
      .filter(
        (candidate) => !candidate.linked || linkedTargets.has(candidate.fromId),
      )
      .map((candidate) => ({
        ...candidate,
        toPaths: candidate.toPaths.filter((path) =>
          holds(path, candidate.title),
        ),
      }))
      .filter((candidate) => candidate.toPaths.length > 0)
      .map((candidate) => [candidate.fromId, candidate]),
  );
  for (const [path, hs] of previous.headings) {
    if (movedAway.has(path)) continue;
    const after = nextHeadings.get(path) ?? [],
      here = new Set(after.map(headingKey));
    for (const h of hs) {
      if (h.anchor || here.has(headingKey(h))) continue;
      // A newly added document with the same heading may be an edited move.
      // This is a review candidate, never authority to transfer the identity.
      const paths =
        candidates.get(headingKey(h)) ??
        (h.hasBody ? namedCandidates.get(h.title) : undefined);
      // Still at its path under the anchor its title gives (the slug), with
      // some of the section it was, and no same-title heading elsewhere
      // keeps strictly more of it: edited in place, not moved.
      const inPlace = after.find((a) => a.slug === h.slug),
        keeps = inPlace ? sharedLines(h, inPlace) : 0;
      if (
        paths?.size &&
        keeps > 0 &&
        keeps >=
          Math.max(
            ...[...paths].flatMap((p) =>
              (nextHeadings.get(p) ?? [])
                .filter((o) => o.title === h.title)
                .map((o) => sharedLines(h, o)),
            ),
          )
      )
        continue;
      if (paths?.size) {
        uncertainIds.add(h.id);
        moveCandidates.set(h.id, {
          fromId: h.id,
          title: h.title.slice(0, 240),
          fromPath: path,
          toPaths: [...paths].slice(0, 8),
          linked: linkedTargets.has(h.id),
        });
      }
    }
  }
  const movedIds = new Set(
    [...movedAway].flatMap((path) =>
      (previous.headings.get(path) ?? []).map((h) => h.id),
    ),
  );
  const output: z.infer<typeof registrySchema> = {
    schema: "pymtheg.heading-identities/v1",
    documents: [],
  };
  for (const document of next.filter((d) => /\.(md|rst)$/i.test(d.path))) {
    const oldPath = movedFrom.get(document.path) ?? document.path;
    const headings = headingsOf(cache, document),
      old =
        !movedFrom.has(document.path) && movedAway.has(document.path)
          ? []
          : (previous.headings.get(oldPath) ?? []).filter(
              (h) => !uncertainIds.has(h.id),
            ),
      assigned = new Map<number, string>(),
      used = new Set<number>(),
      reserved = new Set([
        ...(oldRecords.get(document.path)?.reservedIds ?? []),
        ...(previous.headings.get(document.path) ?? []).map((h) => h.id),
        ...(oldRecords.get(oldPath)?.reservedIds ?? []),
        ...old.map((h) => h.id),
      ]),
      contentHash = checkedHash(cache, document);
    const before = currentByPath.get(oldPath);
    if (
      before &&
      checkedHash(cache, before) === contentHash &&
      old.length === headings.length
    ) {
      old.forEach((heading, i) => assigned.set(i, heading.id));
    } else {
      const match = (
        key: (h: ArchitectureHeading) => string | undefined,
        accepts: (
          before: ArchitectureHeading,
          after: ArchitectureHeading,
        ) => boolean = () => true,
      ) => {
        const left = new Map<string, number[]>(),
          right = new Map<string, number[]>();
        old.forEach((h, i) => {
          if (used.has(i)) return;
          const value = key(h);
          if (value !== undefined) {
            const group = left.get(value) ?? [];
            group.push(i);
            left.set(value, group);
          }
        });
        headings.forEach((h, i) => {
          if (assigned.has(i)) return;
          const value = key(h);
          if (value !== undefined) {
            const group = right.get(value) ?? [];
            group.push(i);
            right.set(value, group);
          }
        });
        for (const [value, group] of left) {
          const candidates = right.get(value);
          if (
            group.length === 1 &&
            candidates?.length === 1 &&
            accepts(old[group[0]!]!, headings[candidates[0]!]!)
          ) {
            assigned.set(candidates[0]!, old[group[0]!]!.id);
            used.add(group[0]!);
          }
        }
      };
      match((h) => (h.anchor ? "anchor:" + h.anchor : undefined));
      match(
        (h) => "add-anchor:" + h.title + "\0" + h.bodyHash,
        (before, after) => !before.anchor && !!after.anchor,
      );
      match((h) =>
        !h.anchor && headingIdentifier(h.key) === h.key
          ? "key:" + h.key.toUpperCase().replace(/\s+/g, "-")
          : undefined,
      );
      match((h) =>
        !h.anchor ? "exact:" + h.title + "\0" + h.bodyHash : undefined,
      );
      // Body equality alone does not establish identity: copied text can describe a different decision.
      match((h) => (!h.anchor ? "title:" + h.title : undefined));
    }
    const usedIds = new Set(assigned.values());
    const entries: StoredHeading[] = headings.map((heading, i) => {
      let id = assigned.get(i);
      if (!id) {
        const proposed = legacyId(document.path, heading);
        id =
          ((!reserved.has(proposed) && proposed.length <= 240) ||
            !!heading.anchor) &&
          (!usedIds.has(proposed) || !!heading.anchor) &&
          !movedIds.has(proposed)
            ? proposed
            : proposed.slice(0, 210) +
              "~" +
              hash(
                document.path +
                  "\0" +
                  contentHash +
                  "\0" +
                  heading.line +
                  "\0" +
                  heading.title,
              ).slice(0, 24);
      }
      usedIds.add(id);
      return {
        id,
        line: heading.line,
        title: heading.title,
        key: heading.key,
        bodyHash: heading.bodyHash,
        hasBody: heading.hasBody,
        ...(heading.anchor ? { anchor: heading.anchor } : {}),
      };
    });
    output.documents.push({
      path: document.path,
      hash: contentHash,
      headings: entries,
      reservedIds: [...new Set([...reserved, ...entries.map((h) => h.id)])],
    });
  }
  for (const [path, record] of oldRecords)
    if (!nextPaths.has(path))
      output.documents.push({
        path,
        hash: null,
        headings: [],
        reservedIds: [
          ...new Set([
            ...record.reservedIds,
            ...record.headings.map((h) => h.id),
          ]),
        ],
      });
  // A candidate whose identity a heading holds again is resolved.
  const held = new Set(
    output.documents.flatMap((d) => d.headings.map((h) => h.id)),
  );
  for (const candidate of moveCandidates.values()) {
    if (held.has(candidate.fromId)) {
      moveCandidates.delete(candidate.fromId);
      continue;
    }
    moveWarnings.push(
      `Possible move of “${candidate.title}” from ${candidate.fromPath} to ${candidate.toPaths.join(", ")}. The old link was left unresolved rather than attached to replacement content. Choose the intended target in the plan's links.`,
    );
  }
  if (moveWarnings.length) output.moveWarnings = moveWarnings;
  if (moveCandidates.size) output.moveCandidates = [...moveCandidates.values()];
  const documents = next.filter((d) => d.path !== headingRegistryPath);
  if (!output.documents.length) return [...documents];
  output.documents.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const text = JSON.stringify(output, null, 2);
  if (Buffer.byteLength(text) > architectureLimits.documentBytes)
    throw Error(
      "Heading identity history exceeds the 16 MiB metadata limit; previous architecture was preserved.",
    );
  return [...documents, { path: headingRegistryPath, text }];
}
