// SPDX-License-Identifier: MIT
import { settledByStatus } from "./plan-progress.js";
import {
  comparesOwnLinks,
  factIssues,
  factKinds,
  factMessages,
  walkedForWork,
} from "./work-facts.js";
import type { WorkSummary } from "./plan-rows.js";
import { nativePlanDocuments } from "./plan-pages.js";
import {
  sourceRegistry,
  sourceRegistryPath,
  nativePlanPath,
} from "./import-merge.js";
import type { ArchitectureDocument } from "./schema.js";
import { linkComparisonBase } from "./schema.js";
import type { PlanListing } from "./plan-entity.js";
import type {
  ArchitectureEntity,
  FrozenEdge,
  FrozenEntity,
  FrozenIndex,
  workIssueSchema,
} from "./schema.js";
import type { z } from "zod";
import {
  workInIndexOrder,
  planningRecordsFor,
  type PlanningRecords,
  type WorkListing,
} from "./plan-entities.js";
import { asView, chunks, type ArchitectureView } from "./view.js";
export interface EvidenceSnapshot {
  id: string;
  entities: (Pick<ArchitectureEntity, "id" | "contentHash"> & {
    name?: string;
    document?: string;
    relationshipHash?: string;
    linkHash?: string;
    /** What the target's own relationships resolved to then. */
    resolution?: string;
  })[];
}
/** What a record's outgoing relationships resolve to, by kind and target:
 * a callee removed changes it while the record's own text stays the same.
 * Its place (an edge to the document holding it) is not a relationship: a
 * move is reported as moved, not as changed. */
const resolutionOf = (
  edges: readonly FrozenEdge[],
  document: string | undefined,
) =>
  JSON.stringify(
    edges
      .filter((e) => e.to !== "document:" + document)
      .map((e) => `${e.kind} ${e.to}`)
      .sort(),
  );
/** Whether a linked target changed since a retained snapshot of it: its own
 * text (by its relationship hash when both record one, which is what a record
 * says, else its content), or what its own relationships
 * resolve to, when the snapshot recorded that (a callee removed). The one
 * comparison a link review and evidence staleness read; only for evidence
 * is an answer a change of the question. */
function targetChanged(
  comparedFor: "link" | "evidence",
  was: EvidenceSnapshot["entities"][number],
  now: Pick<
    ArchitectureEntity,
    "contentHash" | "relationshipHash" | "linkHash" | "document"
  >,
  outgoingNow: readonly FrozenEdge[],
) {
  const [before, after] = [was, now].map(
    ({ linkHash, relationshipHash }) =>
      (comparedFor === "link" ? linkHash : undefined) ?? relationshipHash,
  );
  return (
    (before && after
      ? before !== after
      : was.contentHash !== now.contentHash) ||
    (was.resolution !== undefined &&
      was.resolution !== resolutionOf(outgoingNow, now.document))
  );
}
/** Extra retained targets needed to review links into a local import fork. */
export function forkReviewTargets(
  source: FrozenIndex | ArchitectureView,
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
  source: FrozenIndex | ArchitectureView,
  targets: ReadonlySet<string>,
): EvidenceSnapshot {
  const view = asView(source);
  const entities: EvidenceSnapshot["entities"] = [];
  // In index order, as the index lists them (only the targets made); the
  // edges from a chunk of them read together.
  for (const chunk of chunks(view.entitiesWithIds(targets))) {
    const from = view.edgesFromMany(chunk.map((e) => e.id));
    for (const one of chunk) {
      const { id, contentHash, name, document, relationshipHash, linkHash } =
        one;
      entities.push({
        id,
        contentHash,
        name,
        document,
        ...(relationshipHash ? { relationshipHash } : {}),
        ...(linkHash ? { linkHash } : {}),
        // What a record is connected with is its own affair.
        ...(one.planning
          ? {}
          : { resolution: resolutionOf(from.get(id)!, document) }),
      });
    }
  }
  return { id: view.id, entities };
}
/** A walk's record lookups: planning records from `records`, other
 * entities from the view (the last of an ID listed more than once), and
 * the edges from records. `records` and `edges` read a chunk's together
 * (`next` starts another chunk); an ID outside them is read alone. Only
 * the chunk read last is kept. */
function chunkLookups(view: ArchitectureView, records: PlanningRecords) {
  const other = (list: readonly FrozenEntity[]) =>
    list.filter((e) => !e.planning).at(-1);
  let entities = new Map<string, FrozenEntity | undefined>();
  let edges = new Map<string, readonly FrozenEdge[]>();
  return {
    next: () => {
      entities = new Map();
      edges = new Map();
    },
    records: (ids: readonly string[]) => {
      const wanted = [...new Set(ids)].filter((id) => !entities.has(id));
      for (const [id, entity] of records.getMany(
        wanted.filter((id) => id.startsWith("plan:")),
      ))
        entities.set(id, entity);
      for (const [id, list] of view.withIdMany(
        wanted.filter((id) => !id.startsWith("plan:")),
      ))
        entities.set(id, other(list));
    },
    edges: (ids: readonly string[]) => {
      for (const [id, list] of view.edgesFromMany(
        [...new Set(ids)].filter((id) => !edges.has(id)),
      ))
        edges.set(id, list);
    },
    record: (id: string) =>
      entities.has(id)
        ? entities.get(id)
        : id.startsWith("plan:")
          ? records.get(id)
          : other(view.withId(id)),
    edgesFrom: (id: string) => edges.get(id) ?? view.edgesFrom(id),
  };
}
export type WorkIssue = z.infer<typeof workIssueSchema>;
/** A plan document's gaps counted from its work summary (plan-rows.ts):
 * how many there are, each kind's count and message (null when they
 * differ) in the order the kinds first appear, and the gaps themselves,
 * walked when read. Read them before the walk goes on: the walk's lookups
 * are those of the chunk read last. */
export interface WorkBlock {
  block: true;
  count: number;
  kinds: { kind: WorkIssue["kind"]; count: number; message: string | null }[];
  issues: () => Iterable<WorkIssue>;
}
/** One gap, or a document's gaps counted together. */
export type WorkItem = WorkIssue | WorkBlock;
/** Every gap of `items`, a block's walked. */
export function* everyIssue(items: Iterable<WorkItem>): Generator<WorkIssue> {
  for (const item of items)
    if ("block" in item) yield* item.issues();
    else yield item;
}
/**
 * Findings about stored plans, one at a time; never upgrades a recorded
 * status into verification. Those of native (authored) documents come
 * first, then imported ones: native work cannot be buried by imported
 * volume. With `origin`, only that origin's, and only its documents are
 * walked. None is kept once given, so a caller may count or page them
 * without holding them all.
 */
export function* workIssues(
  source: FrozenIndex | ArchitectureView,
  history: ReadonlyMap<string, EvidenceSnapshot>,
  documents: readonly ArchitectureDocument[] = [],
  /** The revision's planning records (default: the index's own). */
  records: PlanningRecords = planningRecordsFor(null, source),
  /** Each question's answers by the plan's progress (`planQuestionAnswers`),
   * for the current revision. Without them (an older revision, where code
   * is not read) a satisfier counts by a settling status only. */
  answers?: ReadonlyMap<string, readonly string[]>,
  only?: WorkIssue["origin"],
  /** Only this record's, without walking the others. */
  record?: string,
  /** Those that the open version dropped: that decides them, whatever their
   * own status says. */
  dropped: readonly string[] = [],
): Generator<WorkItem> {
  if (!only) {
    for (const one of ["authored", "imported"] as const)
      yield* workIssues(
        source,
        history,
        documents,
        records,
        answers,
        one,
        record,
        dropped,
      );
    return;
  }
  const origin: WorkIssue["origin"] = only;
  const isDropped = new Set(dropped);
  const view = asView(source);
  const authored = authoredDocuments(view, documents, records);
  const originOf = (document: string) =>
    authored.has(document) ? "authored" : "imported";
  const forkTargets = forkReviewTargets(view, documents);
  // Records and the edges from them, a chunk of the walk read together.
  const read = chunkLookups(view, records);
  const current = { get: read.record },
    outgoing = { get: read.edgesFrom },
    previousEntities = new Map(
      [...history].map(([id, prior]) => [
        id,
        new Map(prior.entities.map((e) => [e.id, e])),
      ]),
    );
  // Without answers, a question is answered by a satisfier its status
  // settles (an accepted decision); built code is not read here. A
  // question's satisfiers are read when the walk meets it.
  const answered = (id: string) =>
    answers
      ? !!answers.get(id)?.length
      : settledByStatus(current.get(id) ?? { kind: "", status: "" }) ||
        view
          .edgesInto(id)
          .some(
            (e) =>
              e.kind === "satisfies" &&
              settledByStatus(current.get(e.from) ?? { kind: "", status: "" }),
          );
  // A record's links are compared only through a fork of their target, its
  // evidence, or a revision to compare them with: without any, the walk
  // finds nothing in them, and they are not read.
  const comparesLinks = (plan: NonNullable<PlanListing["planning"]>) =>
    forkTargets.size > 0 || comparesOwnLinks(plan);
  /** Reads a chunk of planning records' lookups together: the edges from
   * those whose links are compared, then the records their compared links
   * lead to and the edges from those. Each planning record's listing: the
   * walk reads its ID, kind, status, document and planning fields. */
  const prefetch = (chunk: readonly (WorkListing | FrozenEntity)[]) => {
    read.next();
    const comparing = chunk.filter((e) => comparesLinks(e.planning!));
    read.edges(comparing.map((e) => e.id));
    const targets = new Set<string>();
    for (const e of comparing)
      for (const link of read.edgesFrom(e.id)) {
        const forks = forkTargets.get(link.to) ?? [];
        if (
          !e.planning!.hasEvidence &&
          !linkComparisonBase(e.planning!, link.to).revision &&
          !forks.length
        )
          continue;
        targets.add(link.to);
        for (const fork of forks) if (fork.target) targets.add(fork.target);
      }
    read.records([...targets]);
    read.edges([...targets]);
  };
  /** Records a chunk at a time, read together (`prefetch`). */
  function* walked(listing: Iterable<WorkListing | FrozenEntity>) {
    for (const chunk of chunks(listing, (e) => !!e.planning)) {
      prefetch(chunk);
      yield* chunk;
    }
  }
  // A document with a work summary is counted from it, and only the records
  // it leaves to the walk are read; never with a forked import, which
  // compares every record's links.
  const summaryOf = (path: string) =>
    forkTargets.size ? undefined : records.workSummary?.(path);
  if (record !== undefined) {
    const entity = records.get(record) ?? view.entity(record);
    if (entity?.planning && originOf(entity.document) === origin)
      for (const one of walked([entity])) yield* issuesOf(one);
    return;
  }
  // Of how many of a document its summary says so all the same.
  const decidedIn = new Map<string, number>();
  for (const part of chunks(dropped))
    for (const record of records.getMany(part).values()) {
      if (!record?.planning) continue;
      const { kind, status, planning, document } = record,
        facts = { kind, status, planning };
      if (!walkedForWork(facts) && factIssues(facts).includes("open-decision"))
        decidedIn.set(document, (decidedIn.get(document) ?? 0) + 1);
    }
  let held: (WorkListing | FrozenEntity)[] = [];
  for (const item of workInIndexOrder(
    view,
    records,
    (path) => originOf(path) === origin,
    summaryOf,
  )) {
    if (!("summarized" in item)) {
      if (item.planning && held.push(item) === 256) {
        for (const entity of walked(held)) yield* issuesOf(entity);
        held = [];
      }
      continue;
    }
    for (const entity of walked(held)) yield* issuesOf(entity);
    held = [];
    yield blockOf(item.summarized, item.summary);
  }
  for (const entity of walked(held)) yield* issuesOf(entity);
  /** A summarized document's gaps: counted from its summary and the
   * records it lists, and walked whole only when they are read. */
  function blockOf(path: string, summary: WorkSummary): WorkBlock {
    // Each kind's count and message, and where it first appears (record
    // position, then its place among the record's issues).
    const kinds = new Map<
      WorkIssue["kind"],
      { at: [number, number]; count: number; message: string | null }
    >();
    for (const { kind, count, first } of summary.kinds) {
      const left =
        count - (kind === "open-decision" ? (decidedIn.get(path) ?? 0) : 0);
      if (left)
        kinds.set(kind, {
          at: [first, factKinds.indexOf(kind)],
          count: left,
          message: factMessages[kind],
        });
    }
    const listed = records.workAt!(path, summary.walk);
    for (const part of chunks(listed)) {
      prefetch(part.map(([, work]) => work));
      for (const [position, work] of part)
        issuesOf(work).forEach((issue, rank) => {
          const kind = kinds.get(issue.kind);
          if (!kind)
            kinds.set(issue.kind, {
              at: [position, rank],
              count: 1,
              message: issue.message,
            });
          else {
            kind.count++;
            if (
              position < kind.at[0] ||
              (position === kind.at[0] && rank < kind.at[1])
            )
              kind.at = [position, rank];
            if (kind.message !== issue.message) kind.message = null;
          }
        });
    }
    const ordered = [...kinds].sort(
      ([, a], [, b]) => a.at[0] - b.at[0] || a.at[1] - b.at[1],
    );
    return {
      block: true,
      count: ordered.reduce((sum, [, kind]) => sum + kind.count, 0),
      kinds: ordered.map(([kind, { count, message }]) => ({
        kind,
        count,
        message,
      })),
      issues: function* () {
        for (const entity of walked(records.workOfDocument(path)))
          yield* issuesOf(entity);
      },
    };
  }
  /** One planning record's gaps, in the order they are listed. */
  function issuesOf(entity: WorkListing | FrozenEntity): WorkIssue[] {
    const plan = entity.planning!;
    const issues: WorkIssue[] = [];
    const add = (
      kind: z.infer<typeof workIssueSchema>["kind"],
      message: string,
      target?: string,
      brief?: string,
    ) =>
      issues.push({
        id: entity.id,
        kind,
        origin,
        message,
        ...(brief && { brief }),
        ...(target ? { target } : {}),
      });
    // What the record's own facts decide (work-facts.ts, the rule a
    // document's work summary counts by).
    for (const kind of factIssues({
      kind: entity.kind,
      status: entity.status,
      planning: plan,
    }))
      if (kind !== "open-decision" || !isDropped.has(entity.id))
        add(kind, factMessages[kind]);
    // A question is answered by a settled record that satisfies it (a
    // decision, once accepted), as plan progress reads it.
    if (
      entity.kind === "question" &&
      entity.status !== "superseded" &&
      !isDropped.has(entity.id) &&
      !answered(entity.id)
    )
      add(
        "open-question",
        "This question is still open: nothing that satisfies it is accepted or built yet.",
      );
    const links = comparesLinks(plan) ? (outgoing.get(entity.id) ?? []) : [];
    // A baseline records when a never-reviewed link was added; only an explicit review is a review.
    const referenceFor = (to: string) => {
      const { revision, state } = linkComparisonBase(plan, to);
      return revision
        ? {
            revision,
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
      brief?: string,
    ) =>
      issues.push({
        id: entity.id,
        kind,
        origin,
        message,
        ...(brief && { brief }),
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
    // Evidence about a target as it is now was given with its change seen.
    const seenWithEvidence =
      plan.hasEvidence && plan.evidenceRevision
        ? previousEntities.get(plan.evidenceRevision)
        : undefined;
    const isSeenByEvidence = (to: string, now: FrozenEntity) => {
      const seen = seenWithEvidence?.get(to);
      return (
        !!seen && !targetChanged("link", seen, now, outgoing.get(to) ?? [])
      );
    };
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
    // Keep one issue per review state, even when several links need
    // different revisions. Retain the first issue's position in the list.
    const missing = new Map<
      string,
      { issue: WorkIssue; revisions: Set<string> }
    >();
    for (const link of documentLinks) {
      const reference = referenceFor(link.to);
      if (!reference) continue;
      const { reviewed, linkReview } = reference;
      if (!reviewed) {
        const known = missing.get(linkReview);
        if (known) known.revisions.add(reference.revision);
        else {
          const issue: WorkIssue = {
            id: entity.id,
            kind: "unknown-link-review",
            origin,
            message:
              (linkReview === "reviewed"
                ? "The revision used to review these links is missing."
                : "These links were never reviewed. Their original comparison history is missing.") +
              " Import a history archive containing the missing revisions to compare changes, or review the current targets.",
            linkReview,
            ...(linkReview === "reviewed" && {
              brief: "the plan its links were reviewed in is missing",
            }),
          };
          issues.push(issue);
          missing.set(linkReview, {
            issue,
            revisions: new Set([reference.revision]),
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
          linkReview === "reviewed"
            ? `“${after.name.slice(0, 240)}” was not there when its links were reviewed`
            : undefined,
        );
        continue;
      }
      if (before?.document && after && before.document !== after.document)
        addLink(
          "moved-target",
          `Linked target “${after.name.slice(0, 240)}” moved from ${before.document} to ${after.document} ${since(linkReview)}. Review the retained target at its new location.`,
          link.to,
          linkReview,
          `“${after.name.slice(0, 240)}” moved to ${after.document}`,
        );
      if (before?.name && after && before.name !== after.name)
        addLink(
          "retitled-target",
          `Linked target was renamed from “${before.name.slice(0, 240)}” to “${after.name.slice(0, 240)}” ${since(linkReview)}. Review whether this record still points to the intended design.`,
          link.to,
          linkReview,
          `“${before.name.slice(0, 240)}” is called “${after.name.slice(0, 240)}” now`,
        );
      else if (
        before &&
        after &&
        !isSeenByEvidence(link.to, after) &&
        targetChanged("link", before, after, outgoing.get(link.to) ?? [])
      )
        addLink(
          "changed-target",
          `Linked target “${after.name.slice(0, 240)}” has changed ${since(linkReview)}. Review whether the relationship still represents the intended design.`,
          link.to,
          linkReview,
          `“${after.name.slice(0, 240)}” changed`,
        );
    }
    for (const { issue, revisions } of missing.values())
      issue.missingRevisions = [...revisions];
    if (!plan.hasEvidence) return issues;
    const previous = history.get(plan.evidenceRevision);
    if (!plan.evidenceRevision || !previous) {
      add(
        "unknown-evidence",
        "This evidence does not say which version of the plan it is about, or that version is not kept. Choose one.",
      );
      return issues;
    }
    if (!links.length) {
      add(
        "unscoped-evidence",
        "Nothing says what this evidence is about. Connect the record with it, and you hear when it changes.",
      );
      return issues;
    }
    const before = previousEntities.get(previous.id)!;
    const changed = (target: string) => {
      const was = before.get(target),
        now = current.get(target);
      return !was || !now
        ? was !== now
        : targetChanged("evidence", was, now, outgoing.get(target) ?? []);
    };
    for (const target of new Set(links.map((link) => link.to))) {
      if (!changed(target)) continue;
      const name = current.get(target)?.name;
      add(
        "stale-evidence",
        `Linked target “${name ?? target}” changed or disappeared since the evidence revision. Review its evidence again.`,
        target,
        name === undefined
          ? `was tried with ${target.replace(/^plan:/, "")}, which is not there any more`
          : `was tried before “${name.slice(0, 240)}” changed`,
      );
    }
    return issues;
  }
  for (const chunk of chunks(
    view.unresolvedEdges?.() ?? view.edges(),
    (e) => e.unresolved,
  )) {
    read.next();
    read.records(chunk.map((e) => e.from));
    for (const edge of chunk)
      if (originOf(current.get(edge.from)?.document ?? "") === origin)
        yield {
          id: edge.from,
          kind:
            edge.kind === "uses-type" && !edge.from.startsWith("plan:")
              ? "unresolved-type"
              : "broken-link",
          origin,
          message: `The target ${edge.targetName} is missing or ambiguous.`,
          brief: `is linked to “${edge.targetName}”, which was not found or is there twice`,
          target: edge.to,
        };
  }
}

/** Findings about stored plans, every one in a list: `workIssues`. */
export function openArchitectureWork(
  ...args: Parameters<typeof workIssues>
): WorkIssue[] {
  return [...everyIssue(workIssues(...args))];
}

export function authoredDocuments(
  source: FrozenIndex | ArchitectureView,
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
  before: FrozenIndex | ArchitectureView | null | undefined,
  afterSource: FrozenIndex | ArchitectureView,
  documents: readonly ArchitectureDocument[],
) {
  const after = asView(afterSource);
  const authored = authoredDocuments(after, documents),
    key = (e: FrozenEdge) => JSON.stringify([e.from, e.kind, e.targetName]),
    alreadyBroken = new Set<string>();
  if (before) {
    const previous = asView(before);
    for (const e of previous.unresolvedEdges?.() ?? previous.edges())
      if (e.unresolved) alreadyBroken.add(key(e));
  }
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
