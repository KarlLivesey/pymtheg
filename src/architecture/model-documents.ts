// SPDX-License-Identifier: MIT
import { errorMessage } from "../shared/error-message.js";
import { knownDocument } from "./stored-document.js";
import { sourceCatalogueSchema } from "../shared/source-contracts.js";
import {
  architectureMarkdown,
  relationshipText,
  type ArchitectureHeading,
} from "./headings.js";
import { hash } from "../shared/identity.js";
import {
  planSchema,
  type ArchitectureDocument,
  type ArchitectureEdge,
  type PlanItem,
} from "./schema.js";
import { planEntity } from "./plan-entity.js";
import {
  addEntity,
  addTypeName,
  recordText,
  type ArchitectureBuild,
} from "./model-build.js";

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
    contentHash: knownDocument(d)?.hash ?? hash(d.text),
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

/** Whether this is a valid plan. Index its records unless read elsewhere. */
export function indexPlan(
  build: ArchitectureBuild,
  path: string,
  raw: unknown,
  heldElsewhere: boolean,
): boolean {
  const plan = planSchema.safeParse(raw);
  if (!plan.success) {
    build.warnings.push(
      `${path}: planning records are retained but have an unsupported schema. ${errorMessage(plan.error)}`,
    );
    return false;
  }
  if (heldElsewhere) return true;
  plan.data.items.forEach((item, i) => {
    build.visit();
    build.owners.add(item.owner);
    const entity = addEntity(build, planEntity(item, path, i, build.visit));
    for (let j = 0; j < item.links.length; j++) build.visit();
    for (const edge of planEdges(item, path, i))
      build.pendingEdges.push({ owner: entity, edge });
  });
  return true;
}

/** The edges of the planning record at `items[position]` of `path`: its
 * links, then the record it is part of, as an edge, so impact, dependents
 * and the missing-target check treat it like any other planned connection.
 * Each resolves (`unresolved`) once every record is known. */
export function planEdges(
  item: PlanItem,
  path: string,
  position: number,
): Omit<ArchitectureEdge, "from">[] {
  const edges: Omit<ArchitectureEdge, "from">[] = item.links.map((link, j) => ({
    to: link.target,
    targetName: link.target,
    kind: link.kind,
    order: j + 1,
    document: path,
    pointer: ["items", position, "links", j],
    binding: "not-applicable",
    unresolved: false,
  }));
  if (item.parent)
    edges.push({
      to: item.parent,
      targetName: item.parent,
      kind: "part-of",
      order: item.links.length + 1,
      document: path,
      pointer: ["items", position, "parent"],
      binding: "not-applicable",
      unresolved: false,
    });
  return edges;
}

/** The index visits a planning record costs (`indexPlan`): itself, its text
 * (`recordText`, inside `planEntity`) and each link. */
export function planVisits(item: PlanItem): number {
  let visits = 1 + item.links.length;
  recordText(item, () => visits++);
  return visits;
}
