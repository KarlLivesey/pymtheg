// SPDX-License-Identifier: MIT
import { settledByStatus } from "./plan-progress.js";
import { codeKinds } from "./plan-status.js";
import { nativePlanDocuments } from "./plan-pages.js";
import {
  sourceRegistry,
  sourceRegistryPath,
  nativePlanPath,
} from "./import-merge.js";
import type { ArchitectureDocument } from "./schema.js";
import { linkComparisonBase } from "./schema.js";
import type {
  ArchitectureIndex,
  ArchitectureEntity,
  workIssueSchema,
} from "./schema.js";
import type { z } from "zod";
import {
  entitiesInIndexOrder,
  planningRecordsFor,
  type PlanningRecords,
} from "./plan-entities.js";
import { asView, type ArchitectureView } from "./view.js";
export interface EvidenceSnapshot {
  id: string;
  entities: (Pick<ArchitectureEntity, "id" | "contentHash"> & {
    name?: string;
    document?: string;
    relationshipHash?: string;
    /** What the target's own relationships resolved to then. */
    resolution?: string;
  })[];
}
/** What a record's outgoing relationships resolve to, by kind and target:
 * a callee removed changes it while the record's own text stays the same.
 * Its place (an edge to the document holding it) is not a relationship: a
 * move is reported as moved, not as changed. */
const resolutionOf = (
  edges: readonly ArchitectureIndex["edges"][number][],
  document: string | undefined,
) =>
  JSON.stringify(
    edges
      .filter((e) => e.to !== "document:" + document)
      .map((e) => `${e.kind} ${e.to}`)
      .sort(),
  );
/** Whether a linked target changed since a retained snapshot of it: its own
 * text (by its relationship hash when both record one, which leaves review
 * bookkeeping out, else its content), or what its own relationships
 * resolve to, when the snapshot recorded that (a callee removed). The one
 * comparison a link review and evidence staleness read. */
function targetChanged(
  was: EvidenceSnapshot["entities"][number],
  now: Pick<
    ArchitectureEntity,
    "contentHash" | "relationshipHash" | "document"
  >,
  outgoingNow: readonly ArchitectureIndex["edges"][number][],
) {
  return (
    (was.relationshipHash && now.relationshipHash
      ? was.relationshipHash !== now.relationshipHash
      : was.contentHash !== now.contentHash) ||
    (was.resolution !== undefined &&
      was.resolution !== resolutionOf(outgoingNow, now.document))
  );
}
/** Extra retained targets needed to review links into a local import fork. */
export function forkReviewTargets(
  source: ArchitectureIndex | ArchitectureView,
  documents: readonly ArchitectureDocument[],
) {
  const registry = sourceRegistry(documents);
  const sources = new Map(registry.sources.map((s) => [s.id, s]));
  const result = new Map<string, { source: string; target: string | null }[]>();
  for (const fork of registry.divergedDocuments) {
    const source = sources.get(fork.sourceId);
    const upstream = source?.documents.find(
      (d) => (d.sourcePath ?? d.path) === fork.sourcePath,
    );
    // A document still tracked at its original path is not a separate copy.
    if (upstream?.path === fork.path) continue;
    const group = result.get(fork.path) ?? [];
    group.push({
      source: source?.label || fork.sourceId,
      target:
        upstream?.path || fork.upstreamPath
          ? "document:" + (upstream?.path ?? fork.upstreamPath)
          : null,
    });
    result.set(fork.path, group);
  }
  const targets = new Map<
    string,
    { source: string; target: string | null }[]
  >();
  if (result.size)
    for (const e of asView(source).entities())
      if (result.has(e.document)) targets.set(e.id, result.get(e.document)!);
  return targets;
}
/** Retain only the old target identities/hashes required by the current evidence links. */
export function projectEvidenceSnapshot(
  source: ArchitectureIndex | ArchitectureView,
  targets: ReadonlySet<string>,
): EvidenceSnapshot {
  const view = asView(source);
  const entities: EvidenceSnapshot["entities"] = [];
  // In index order, as the index lists them.
  for (const e of view.entities())
    if (targets.has(e.id)) {
      const { id, contentHash, name, document, relationshipHash } = e;
      entities.push({
        id,
        contentHash,
        name,
        document,
        ...(relationshipHash ? { relationshipHash } : {}),
        resolution: resolutionOf(view.edgesFrom(id), document),
      });
    }
  return { id: view.id, entities };
}
/** Findings about stored plans; never upgrades a recorded status into verification. */
export function openArchitectureWork(
  source: ArchitectureIndex | ArchitectureView,
  history: ReadonlyMap<string, EvidenceSnapshot>,
  documents: readonly ArchitectureDocument[] = [],
  /** The revision's planning records (default: the index's own). */
  records: PlanningRecords = planningRecordsFor(null, source),
  /** Each question's answers by the plan's progress (`planQuestionAnswers`),
   * for the current revision. Without them (an older revision, where code
   * is not read) a satisfier counts by a settling status only. */
  answers?: ReadonlyMap<string, readonly string[]>,
) {
  const view = asView(source);
  const authored = authoredDocuments(view, documents, records);
  const forkTargets = forkReviewTargets(view, documents);
  const issues: z.infer<typeof workIssueSchema>[] = [];
  // Other entities from the view (the last of an ID listed more than
  // once); planning records from `records`.
  const other = (id: string) =>
    view
      .withId(id)
      .filter((e) => !e.planning)
      .at(-1);
  const current = {
    get: (id: string) => (id.startsWith("plan:") ? records.get(id) : other(id)),
  };
  const outgoing = { get: (id: string) => view.edgesFrom(id) },
    previousEntities = new Map(
      [...history].map(([id, prior]) => [
        id,
        new Map(prior.entities.map((e) => [e.id, e])),
      ]),
    );
  const answeredBy = new Set<string>();
  for (const e of view.edges())
    if (
      e.kind === "satisfies" &&
      // Here a record counts by its status only when its status settles
      // it (an accepted decision); built code is not read here.
      settledByStatus(current.get(e.from) ?? { kind: "", status: "" })
    )
      answeredBy.add(e.to);
  const answered = (id: string) =>
    answers ? !!answers.get(id)?.length : answeredBy.has(id);
  for (const entity of entitiesInIndexOrder(view, records)) {
    const plan = entity.planning;
    if (!plan) continue;
    const add = (
      kind: z.infer<typeof workIssueSchema>["kind"],
      message: string,
      target?: string,
    ) =>
      issues.push({
        id: entity.id,
        kind,
        origin: authored.has(entity.document) ? "authored" : "imported",
        message,
        ...(target ? { target } : {}),
      });
    if (["requirement", "test"].includes(entity.kind) && !plan.hasAcceptance)
      add("missing-criteria", "Describe an observable acceptance check.");
    if (
      ["implemented", "reviewed"].includes(entity.status) &&
      !plan.hasEvidence &&
      // A code item's progress is its code links, not a recorded claim.
      !codeKinds.has(entity.kind)
    )
      add(
        "missing-evidence",
        "This recorded status has no supporting evidence.",
      );
    if (
      ["decision", "risk"].includes(entity.kind) &&
      ["proposed", "in-progress"].includes(entity.status)
    )
      add("open-decision", "This decision or risk is still open.");
    // A question is answered by a settled record that satisfies it (a
    // decision, once accepted), as plan progress reads it.
    if (
      entity.kind === "question" &&
      entity.status !== "superseded" &&
      !answered(entity.id)
    )
      add(
        "open-question",
        "This question is still open: nothing that satisfies it is accepted or built yet.",
      );
    const links = outgoing.get(entity.id) ?? [];
    // A baseline records when a never-reviewed link was added; only an explicit review is a review.
    const referenceFor = (to: string) => {
      const { revision, state } = linkComparisonBase(plan, to);
      return revision
        ? {
            reviewed: previousEntities.get(revision),
            linkReview:
              state === "reviewed"
                ? ("reviewed" as const)
                : ("never-reviewed" as const),
          }
        : undefined;
    };
    const since = (linkReview: "reviewed" | "never-reviewed") =>
      linkReview === "reviewed"
        ? "since this plan reviewed it"
        : "since this link was added (never reviewed)";
    const addLink = (
      kind: z.infer<typeof workIssueSchema>["kind"],
      message: string,
      target: string,
      linkReview: "reviewed" | "never-reviewed",
    ) =>
      issues.push({
        id: entity.id,
        kind,
        origin: authored.has(entity.document) ? "authored" : "imported",
        message,
        target,
        linkReview,
      });
    const seenForks = new Set<string>();
    for (const link of links)
      for (const fork of forkTargets.get(link.to) ?? []) {
        const key = JSON.stringify(fork);
        if (seenForks.has(key)) continue;
        seenForks.add(key);
        const reference = referenceFor(link.to);
        const reviewed = reference?.reviewed;
        const linkReview = reference?.linkReview ?? "never-reviewed";
        const before = fork.target ? reviewed?.get(fork.target) : undefined;
        const after = fork.target ? current.get(fork.target) : undefined;
        if (!reviewed || before?.contentHash !== after?.contentHash)
          addLink(
            "diverged-target",
            `This plan links to the local copy ${current.get(link.to)?.document ?? link.to}. ` +
              (after
                ? `The separately tracked copy from ${fork.source} at ${after.document} is new or changed ${linkReview === "reviewed" ? "since this relationship was reviewed" : reference ? "since this link was added (never reviewed)" : "and this link was never reviewed"}. Compare it before reviewing the link or choosing a different target.`
                : `The separately tracked copy from ${fork.source} was removed. Review whether the local copy still represents the intended design.`),
            fork.target ?? link.to,
            linkReview,
          );
      }
    // A record is never stale with respect to itself. A target linked by
    // several connection kinds is compared once, not once per kind.
    const compared = new Set<string>();
    const documentLinks = links.filter(
      (link) =>
        !link.to.startsWith("source:") &&
        link.to !== entity.id &&
        !compared.has(link.to) &&
        !!compared.add(link.to),
    );
    const unknownReported = new Set<string>();
    for (const link of documentLinks) {
      const reference = referenceFor(link.to);
      if (!reference) continue;
      const { reviewed, linkReview } = reference;
      if (!reviewed) {
        if (!unknownReported.has(linkReview)) {
          unknownReported.add(linkReview);
          issues.push({
            id: entity.id,
            kind: "unknown-link-review",
            origin: authored.has(entity.document) ? "authored" : "imported",
            message:
              linkReview === "reviewed"
                ? "The revision used to review these links is unavailable; review their current targets."
                : "The revision recorded when these links were added is unavailable, and they were never reviewed; review their current targets.",
            linkReview,
          });
        }
        continue;
      }
      const before = reviewed.get(link.to),
        after = current.get(link.to);
      if (!before && after) {
        // Never skip silently: the reference revision cannot show this target.
        addLink(
          "unknown-link-review",
          `Comparison unavailable: linked target “${after.name.slice(0, 240)}” is not in the revision ${linkReview === "reviewed" ? "this plan reviewed" : "recorded when this link was added (never reviewed)"}. Review the current target.`,
          link.to,
          linkReview,
        );
        continue;
      }
      if (before?.document && after && before.document !== after.document)
        addLink(
          "moved-target",
          `Linked target “${after.name.slice(0, 240)}” moved from ${before.document} to ${after.document} ${since(linkReview)}. Review the retained target at its new location.`,
          link.to,
          linkReview,
        );
      if (before?.name && after && before.name !== after.name)
        addLink(
          "retitled-target",
          `Linked target was renamed from “${before.name.slice(0, 240)}” to “${after.name.slice(0, 240)}” ${since(linkReview)}. Review whether this record still points to the intended design.`,
          link.to,
          linkReview,
        );
      else if (
        !plan.hasEvidence &&
        before &&
        after &&
        targetChanged(before, after, outgoing.get(link.to) ?? [])
      )
        addLink(
          "changed-target",
          `Linked target “${after.name.slice(0, 240)}” has changed ${since(linkReview)}. Review whether the relationship still represents the intended design.`,
          link.to,
          linkReview,
        );
    }
    if (!plan.hasEvidence) continue;
    const previous = history.get(plan.evidenceRevision);
    if (!plan.evidenceRevision || !previous) {
      add("unknown-evidence", "Choose a retained revision for this evidence.");
      continue;
    }
    if (!links.length) {
      add(
        "unscoped-evidence",
        "Link the evidence to the contract or plan it reviewed.",
      );
      continue;
    }
    const before = previousEntities.get(previous.id)!;
    const changed = (target: string) => {
      const was = before.get(target),
        now = current.get(target);
      return !was || !now
        ? was !== now
        : targetChanged(was, now, outgoing.get(target) ?? []);
    };
    for (const target of new Set(links.map((link) => link.to)))
      if (changed(target))
        add(
          "stale-evidence",
          `Linked target “${current.get(target)?.name ?? target}” changed or disappeared since the evidence revision. Review its evidence again.`,
          target,
        );
  }
  for (const edge of view.edges())
    if (edge.unresolved)
      issues.push({
        id: edge.from,
        kind:
          edge.kind === "uses-type" && !edge.from.startsWith("plan:")
            ? "unresolved-type"
            : "broken-link",
        origin: authored.has(current.get(edge.from)?.document ?? "")
          ? "authored"
          : "imported",
        message: `The target ${edge.targetName} is missing or ambiguous.`,
        target: edge.to,
      });
  // Stable linear partition: native work cannot be buried by imported volume.
  return [
    ...issues.filter((i) => i.origin === "authored"),
    ...issues.filter((i) => i.origin === "imported"),
  ];
}

export function authoredDocuments(
  source: ArchitectureIndex | ArchitectureView,
  documents: readonly ArchitectureDocument[],
  records: PlanningRecords = planningRecordsFor(null, source),
) {
  if (documents.some((d) => d.path === sourceRegistryPath))
    return new Set([
      ...sourceRegistry(documents).nativeDocuments,
      nativePlanPath,
      // A plan kept in pages (plan-pages.ts) is authored as its one document is.
      // The revision's paths come from the index: a caller may pass only
      // the registry document.
      ...nativePlanDocuments(
        [...new Set([...source.documents, ...documents].map((d) => d.path))],
        () => documents.find((d) => d.path === sourceRegistryPath)?.text,
      ),
    ]);
  // Legacy workspaces without provenance: don't demote their plans to imported gaps.
  return new Set(records.documents());
}
export function newlyBrokenAuthoredLinks(
  before: ArchitectureIndex | ArchitectureView | null | undefined,
  afterSource: ArchitectureIndex | ArchitectureView,
  documents: readonly ArchitectureDocument[],
) {
  const after = asView(afterSource);
  const authored = authoredDocuments(after, documents),
    key = (e: ArchitectureIndex["edges"][number]) =>
      JSON.stringify([e.from, e.kind, e.targetName]),
    alreadyBroken = new Set<string>();
  if (before)
    for (const e of asView(before).edges())
      if (e.unresolved) alreadyBroken.add(key(e));
  const broken: { id: string; name: string; target: string }[] = [];
  for (const e of after.edges())
    if (
      e.unresolved &&
      authored.has(after.withId(e.from).at(-1)?.document ?? "") &&
      !alreadyBroken.has(key(e))
    )
      broken.push({
        id: e.from,
        name: after.withId(e.from).at(-1)?.name ?? e.from,
        target: e.targetName,
      });
  return broken;
}
