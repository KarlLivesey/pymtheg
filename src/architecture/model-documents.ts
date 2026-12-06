// SPDX-License-Identifier: MIT
import { errorMessage } from "../shared/error-message.js";
import { sourceCatalogueSchema } from "../shared/source-contracts.js";
import {
  architectureMarkdown,
  relationshipText,
  type ArchitectureHeading,
} from "./headings.js";
import { hash } from "../shared/identity.js";
import { planSchema, type ArchitectureDocument } from "./schema.js";
import {
  addEntity,
  addTypeName,
  recordText,
  type ArchitectureBuild,
} from "./model-build.js";

/** Plan fields that record reviews or baselines, not what the record says. */
const reviewBookkeeping = new Set([
  "linkReviewRevision",
  "linkBaselines",
  "sourceRoots",
  "sourceExpectations",
  "sourceHashes",
  "sourceReviewSnapshot",
  "sourceSelectionSnapshot",
  "sourceSelections",
  "sourceReviewSelection",
]);

/** The retained document itself, plus Markdown headings and generic types. */
export function indexDocumentText(
  build: ArchitectureBuild,
  d: ArchitectureDocument,
  headings: readonly (ArchitectureHeading & { id: string })[],
): void {
  const { edges, visit } = build;
  visit();
  addEntity(build, {
    id: "document:" + d.path,
    key: d.path,
    name: d.path,
    kind: "document",
    owner: "documents",
    status: "retained-unverified",
    summary: "Complete retained document",
    contentHash: hash(d.text),
    document: d.path,
    pointer: [],
    identity: "name-derived",
  });
  if (!/\.(md|rst)$/i.test(d.path)) return;
  headings.forEach((heading, i) => {
    visit();
    const end = heading.end,
      text = heading.text,
      id = heading.id;
    addEntity(build, {
      id,
      key: heading.key,
      name: heading.title,
      kind: "heading",
      owner: "documents",
      status: "retained-unverified",
      summary: text.slice(0, 1000),
      searchText: text.toLowerCase(),
      contentHash: hash(text),
      relationshipHash: hash(relationshipText(text)),
      document: d.path,
      pointer: ["lines", heading.line, end],
      identity: "name-derived",
    });
    edges.push({
      from: id,
      to: "document:" + d.path,
      targetName: d.path,
      kind: "section-of",
      order: i + 1,
      document: d.path,
      pointer: ["lines", heading.line, end],
      binding: "not-applicable",
      unresolved: false,
    });
  });
  for (const generic of architectureMarkdown(d.text).generics) {
    visit();
    const entity = addEntity(build, {
      id: "type:generic:" + d.path + "#" + generic.name,
      key: generic.name,
      name: generic.name + "<" + generic.parameters.join(", ") + ">",
      kind: "type",
      owner: "documents",
      status: "declared-unverified",
      summary: generic.text,
      contentHash: hash(generic.text),
      document: d.path,
      pointer: ["lines", generic.line, generic.line + 1],
      identity: "declared",
    });
    addTypeName(build, generic.name, entity);
    edges.push({
      from: entity.id,
      to: "document:" + d.path,
      targetName: d.path,
      kind: "declared-in",
      order: 0,
      document: d.path,
      pointer: entity.pointer,
      binding: "not-applicable",
      unresolved: false,
    });
  }
}

/** A retained `pymtheg.source-contracts/v1` snapshot of project source. */
export function indexSourceCatalogue(
  build: ArchitectureBuild,
  path: string,
  raw: unknown,
): void {
  const checked = sourceCatalogueSchema.safeParse(raw);
  if (!checked.success) {
    build.warnings.push(
      `${path}: retained source catalogue has an unsupported schema.`,
    );
    return;
  }
  checked.data.entries.forEach((entry, i) => {
    build.visit();
    build.owners.add("project source");
    addEntity(build, {
      id: entry.id,
      key: entry.signature,
      name: entry.name,
      kind:
        entry.kind === "type" || entry.kind === "resource"
          ? "type"
          : entry.kind === "machine"
            ? "component"
            : "function",
      owner: "project source",
      status: "source-snapshot-" + entry.modelStatus,
      summary: entry.signature,
      contentHash: entry.declarationHash,
      searchText: recordText({ ...entry, declaration: undefined }, build.visit),
      document: path,
      pointer: ["entries", i],
      identity: "declared",
    });
  });
  checked.data.dependencies.forEach((edge, i) =>
    build.edges.push({
      from: edge.from,
      to: edge.to,
      targetName: edge.to,
      kind: edge.kind,
      order: i,
      document: path,
      pointer: ["dependencies", i],
      binding: "not-applicable",
      unresolved: false,
    }),
  );
}

/** Retained `pymtheg.plan/v1` planning records and their links. */
export function indexPlan(
  build: ArchitectureBuild,
  path: string,
  raw: unknown,
): void {
  const plan = planSchema.safeParse(raw);
  if (!plan.success) {
    build.warnings.push(
      `${path}: planning records are retained but have an unsupported schema. ${errorMessage(plan.error)}`,
    );
    return;
  }
  plan.data.items.forEach((item, i) => {
    build.visit();
    build.owners.add(item.owner);
    const entity = addEntity(build, {
      id: "plan:" + item.id,
      key: item.title,
      name: item.title,
      kind: item.kind,
      owner: item.owner,
      status: item.status,
      summary: item.detail,
      planning: {
        hasAcceptance: !!item.acceptance.trim(),
        hasEvidence: !!item.evidence.trim(),
        evidenceRevision: item.evidenceRevision,
        ...(item.originRevision ? { originRevision: item.originRevision } : {}),
        ...(item.linkReviewRevision
          ? { linkReviewRevision: item.linkReviewRevision }
          : {}),
        ...(item.linkBaselines && Object.keys(item.linkBaselines).length
          ? { linkBaselines: { ...item.linkBaselines } }
          : {}),
      },
      contentHash: hash(JSON.stringify(item)),
      // Link change detection ignores review and baseline bookkeeping.
      relationshipHash: hash(
        JSON.stringify(
          Object.fromEntries(
            Object.entries(item).filter(([key]) => !reviewBookkeeping.has(key)),
          ),
        ),
      ),
      searchText: recordText(item, build.visit),
      document: path,
      pointer: ["items", i],
      identity: "declared",
    });
    item.links.forEach((link, j) => {
      build.visit();
      build.pendingEdges.push({
        owner: entity,
        edge: {
          to: link.target,
          targetName: link.target,
          kind: link.kind,
          order: j + 1,
          document: path,
          pointer: ["items", i, "links", j],
          binding: "not-applicable",
          unresolved: false,
        },
      });
    });
    // The record it is part of, as an edge, so impact, dependents and the
    // missing-target check treat it like any other planned connection.
    if (item.parent)
      build.pendingEdges.push({
        owner: entity,
        edge: {
          to: item.parent,
          targetName: item.parent,
          kind: "part-of",
          order: item.links.length + 1,
          document: path,
          pointer: ["items", i, "parent"],
          binding: "not-applicable",
          unresolved: false,
        },
      });
  });
}
