// SPDX-License-Identifier: MIT
/**
 * Design review gates: whether a set of planning records (the gate's
 * targets) has been accepted by independent review of a frozen design. A
 * gate is a design document (`architecture/reviews/<id>.json`), so it is
 * kept, shared, exported and restored with the rest of the design.
 *
 * A gate names its criteria, each with the most points it can give; the
 * threshold a target's total must reach; how many independent reviewers
 * each target needs; and the input documents under review. Reviews happen
 * in rounds: a round freezes the inputs' content hash, and every score
 * records that hash. A target is accepted in the current round when the
 * required number of reviewers (none of them the record's owner) scored it
 * at or above its threshold, or a reconciliation settled their
 * disagreement. A changed document invalidates the whole round. A changed
 * target invalidates only that target. Earlier rounds keep their scores.
 *
 * Acceptance is a review decision, separate from built (code links) and
 * from finishing a plan version.
 */
import { z } from "zod";
import type { OriginalState } from "./review-sources.js";
import { PlanVersionError } from "./plan-versions.js";

export const reviewGateSchema = "pymtheg.review-gate/v1" as const;
export const reviewGateFolder = "architecture/reviews/";
export const reviewGatePath = (id: string) => `${reviewGateFolder}${id}.json`;

const text = z.string().max(10000);
const criterionSchema = z
  .object({
    id: z.string().min(1).max(60),
    title: z.string().min(1).max(240),
    /** The most points this criterion gives (the cap). */
    max: z.number().int().min(1).max(1000),
  })
  .strict();
const scoreSchema = z
  .object({
    target: z.string().min(1).max(120),
    reviewer: z.string().min(1).max(120),
    /** Points per criterion ID, each at most the criterion's max. */
    points: z.record(z.string(), z.number().int().min(0)),
    evidence: text,
    /** The revision the reviewer reviewed (the design at the time). */
    revision: z.string().max(120),
  })
  .strict();
const reconciliationSchema = z
  .object({
    target: z.string().min(1).max(120),
    /** The agreed total. */
    total: z.number().int().min(0),
    reason: text,
    by: z.string().min(1).max(120),
  })
  .strict();
const roundSchema = z
  .object({
    /** Content hash of the input documents when the round was frozen. */
    input: z.string().length(64),
    /** In target order. Older rounds froze only documents. A missing
     * record at freeze has no hash and cannot be scored if it reappears. */
    targetHashes: z
      .array(z.string().length(64).nullable())
      .max(10000)
      .optional(),
    /** The design revision the round was frozen at. */
    frozenAt: z.string().max(120),
    scores: z.array(scoreSchema),
    reconciliations: z.array(reconciliationSchema),
  })
  .strict();
export const gateSchema = z
  .object({
    schema: z.literal(reviewGateSchema),
    id: z.string().min(1).max(60),
    title: z.string().max(240),
    /** Planning record IDs under review. */
    targets: z.array(z.string().min(1).max(120)).min(1).max(10000),
    criteria: z.array(criterionSchema).min(1).max(50),
    /** The total a target needs, unless `targetThresholds` names it. */
    threshold: z.number().int().min(0),
    targetThresholds: z.record(z.string(), z.number().int().min(0)).optional(),
    /** Independent reviewers each target needs. */
    reviewers: z.number().int().min(1).max(20),
    /** The documents under review; their content is frozen per round. */
    inputs: z.array(z.string().min(1).max(4096)).min(1).max(4096),
    rounds: z.array(roundSchema).min(1),
  })
  .strict();
export type ReviewGate = z.infer<typeof gateSchema>;
export type GateRound = ReviewGate["rounds"][number];

export function parseGate(path: string, text: string): ReviewGate {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new PlanVersionError(
      "invalid-input",
      `${path} is not valid JSON; restore it or define the gate again.`,
    );
  }
  const parsed = gateSchema.safeParse(raw);
  if (!parsed.success)
    throw new PlanVersionError(
      "invalid-input",
      `${path} is not a valid review gate: ${parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}.`,
    );
  const gate = parsed.data;
  const problem = definitionProblem(gate);
  if (problem)
    throw new PlanVersionError("invalid-input", `${path}: ${problem}`);
  return gate;
}

/** Why a gate's definition does not hold together, or null. */
function definitionProblem(gate: ReviewGate): string | null {
  const ids = gate.criteria.map((c) => c.id);
  if (new Set(ids).size !== ids.length) return "criterion IDs repeat";
  const targets = new Set(gate.targets);
  if (targets.size !== gate.targets.length) return "targets repeat";
  const hashes = current(gate).targetHashes;
  if (hashes && hashes.length !== targets.size)
    return "target hashes do not match the targets";
  const most = gate.criteria.reduce((n, c) => n + c.max, 0);
  for (const [target, need] of [
    ["", gate.threshold] as const,
    ...Object.entries(gate.targetThresholds ?? {}),
  ]) {
    if (target && !targets.has(target))
      return `a threshold names ${target}, which is not a target`;
    if (need > most)
      return `a threshold of ${need} is above the ${most} points the criteria can give`;
  }
  return null;
}

export const gateText = (gate: ReviewGate) =>
  JSON.stringify(gate, null, 2) + "\n";

const current = (gate: ReviewGate) => gate.rounds[gate.rounds.length - 1]!;

/** `documents` with every review gate naming a renamed record renamed to
 * its new ID (`renames`: from → to), for the save that renames it. A gate
 * document that does not parse is left for its own check to report. */
export function renameInGates(
  documents: { path: string; text: string }[],
  renames: readonly { from: string; to: string }[],
): { path: string; text: string }[] {
  if (!renames.length) return documents;
  return documents.map((d) => {
    if (!d.path.startsWith(reviewGateFolder) || !d.path.endsWith(".json"))
      return d;
    let parsed: unknown;
    try {
      parsed = JSON.parse(d.text);
    } catch {
      return d;
    }
    const gate = gateSchema.safeParse(parsed);
    if (!gate.success) return d;
    const renamed = renames.reduce(
      (g, r) => renameTarget(g, r.from, r.to),
      gate.data,
    );
    return renamed === gate.data
      ? d
      : { path: d.path, text: gateText(renamed) };
  });
}

/** A reviewer's identity: trimmed and case-folded, so `Bob` and ` bob`
 * are one reviewer (and the owner check reads names the same way). */
export const reviewerKey = (name: string) => name.trim().toLowerCase();

/** The gate with record `from` renamed to `to` wherever it names it (its
 * targets, per-target thresholds, scores and reconciliations); the same
 * gate when it does not name `from`. */
export function renameTarget(
  gate: ReviewGate,
  from: string,
  to: string,
): ReviewGate {
  if (!gate.targets.includes(from)) return gate;
  const at = (t: string) => (t === from ? to : t);
  const { [from]: threshold, ...thresholds } = gate.targetThresholds ?? {};
  return {
    ...gate,
    targets: gate.targets.map(at),
    ...(gate.targetThresholds
      ? {
          targetThresholds:
            threshold === undefined
              ? thresholds
              : { ...thresholds, [to]: threshold },
        }
      : {}),
    rounds: gate.rounds.map((r) => ({
      ...r,
      scores: r.scores.map((s) => ({ ...s, target: at(s.target) })),
      reconciliations: r.reconciliations.map((c) => ({
        ...c,
        target: at(c.target),
      })),
    })),
  };
}

export interface GateDefinition {
  id: string;
  title?: string | undefined;
  targets: string[];
  criteria: ReviewGate["criteria"];
  threshold: number;
  targetThresholds?: Record<string, number> | undefined;
  reviewers: number;
  inputs: string[];
}

/** A new gate, or a changed definition of one whose current round has no
 * scores yet (a definition under review is fixed; freeze a new round). */
export function defineGate(
  before: ReviewGate | null,
  definition: GateDefinition,
  input: string,
  revision: string,
  targetHashes: (string | null)[],
): ReviewGate {
  if (before && current(before).scores.length)
    throw new PlanVersionError(
      "invalid-input",
      `Gate ${definition.id} already has scores in its current round. Check the gate status and restore any missing review documents before changing the definition in a new round.`,
    );
  const gate: ReviewGate = {
    schema: reviewGateSchema,
    id: definition.id,
    title: definition.title ?? before?.title ?? "",
    targets: definition.targets,
    criteria: definition.criteria,
    threshold: definition.threshold,
    ...(definition.targetThresholds
      ? { targetThresholds: definition.targetThresholds }
      : {}),
    reviewers: definition.reviewers,
    inputs: definition.inputs,
    rounds: [
      ...(before ? before.rounds.slice(0, -1) : []),
      {
        input,
        targetHashes,
        frozenAt: revision,
        scores: [],
        reconciliations: [],
      },
    ],
  };
  const parsed = gateSchema.safeParse(gate);
  if (!parsed.success)
    throw new PlanVersionError(
      "invalid-input",
      `The gate is not valid: ${parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}.`,
    );
  const problem = definitionProblem(gate);
  if (problem) throw new PlanVersionError("invalid-input", problem);
  return gate;
}

type ReviewInput = { hash: string; missing: string[] };

function missingInputAdvice(gate: ReviewGate, missing: string[]) {
  const first = missing[0];
  if (first === undefined) return;
  const restore =
    missing.length === 1
      ? `Restore the missing review document ${JSON.stringify(first)}`
      : `Restore the missing review documents, starting with ${JSON.stringify(first)}`;
  return (
    `${restore} for gate ${gate.id}.` +
    (current(gate).scores.length
      ? " Then check the gate status again."
      : " This round has no scores, so you can also redefine the gate with the current documents.")
  );
}

function requireDocuments(gate: ReviewGate, input: ReviewInput) {
  const advice = missingInputAdvice(gate, input.missing);
  if (advice) throw new PlanVersionError("invalid-input", advice);
}

/** A new round reviewing the inputs as they are now; earlier rounds keep
 * their scores. Refused when nothing changed since the current round. */
export function freezeRound(
  gate: ReviewGate,
  input: ReviewInput,
  revision: string,
  targetHashes: (string | null)[],
): ReviewGate {
  requireDocuments(gate, input);
  const round = current(gate);
  if (
    round.input === input.hash &&
    round.targetHashes?.every((hash, i) => hash === targetHashes[i])
  )
    throw new PlanVersionError(
      "invalid-input",
      `The inputs of gate ${gate.id} have not changed since its current round was frozen; nothing to freeze.`,
    );
  return {
    ...gate,
    rounds: [
      ...gate.rounds,
      {
        input: input.hash,
        targetHashes,
        frozenAt: revision,
        scores: [],
        reconciliations: [],
      },
    ],
  };
}

export interface ReviewTarget {
  owner: string;
  hash: string;
  document: string;
}

/** A score and a reconciliation both require this target as frozen,
 * independently of changes to other records in the same round. */
export function requireFrozenTarget(
  gate: ReviewGate,
  target: string,
  hash: string,
) {
  const hashes = current(gate).targetHashes;
  const index = gate.targets.indexOf(target);
  if (hashes && index >= 0 && hashes[index] !== hash)
    throw new PlanVersionError(
      "conflict",
      `Target ${target} changed since gate ${gate.id} was frozen. Freeze a new round (review freeze) and review the changed record.`,
      [target],
    );
}

/** A reviewer's points for one target in the current round (replacing
 * their earlier points for it), checked against the criteria's caps, the
 * frozen input and the reviewer's independence from the record. */
export function addScore(
  gate: ReviewGate,
  score: z.infer<typeof scoreSchema>,
  owner: string | undefined,
  input: ReviewInput,
  /** The round the reviewer scored (as their read of the gate showed it). */
  scoredRound: number,
  expectedFrozenAt?: string,
): ReviewGate {
  if (scoredRound !== gate.rounds.length)
    throw new PlanVersionError(
      "conflict",
      `This score was made in round ${scoredRound} of gate ${gate.id}, which is now in round ${gate.rounds.length}: the design under review was frozen again since. Read the gate again (review) and score the current round.`,
      [score.target],
    );
  // Editing a gate before its first score replaces the definition but
  // keeps the round number. Other reviewers' scores leave the freeze alone.
  if (
    expectedFrozenAt !== undefined &&
    expectedFrozenAt !== current(gate).frozenAt
  )
    throw new PlanVersionError(
      "conflict",
      "The review gate changed. Review the current criteria before scoring.",
      [score.target],
    );
  if (!reviewerKey(score.reviewer))
    throw new PlanVersionError(
      "invalid-input",
      "Name the reviewer: a blank name is not a reviewer.",
    );
  if (!gate.targets.includes(score.target))
    throw new PlanVersionError(
      "invalid-input",
      `${score.target} is not a target of gate ${gate.id}.`,
      [score.target],
    );
  requireDocuments(gate, input);
  if (current(gate).input !== input.hash)
    throw new PlanVersionError(
      "invalid-input",
      `The design under gate ${gate.id} changed since its current round was frozen, so a score would not be of the frozen input. Freeze a new round (review freeze), then score.`,
    );
  if (owner && reviewerKey(owner) === reviewerKey(score.reviewer))
    throw new PlanVersionError(
      "invalid-input",
      `${score.reviewer} owns ${score.target}; a review must be independent of the record's owner.`,
      [score.target],
    );
  for (const c of gate.criteria)
    if (score.points[c.id] === undefined)
      throw new PlanVersionError(
        "invalid-input",
        `Give points for every criterion; ${c.id} (${c.title}) is missing.`,
      );
  for (const [id, n] of Object.entries(score.points)) {
    const c = gate.criteria.find((x) => x.id === id);
    if (!c)
      throw new PlanVersionError(
        "invalid-input",
        `${id} is not a criterion of gate ${gate.id}.`,
      );
    if (n > c.max)
      throw new PlanVersionError(
        "invalid-input",
        `${n} points for ${id} is above its cap of ${c.max}.`,
      );
  }
  // One reviewer is one identity: a later score replaces theirs, shown
  // with the spelling their first score used.
  const round = current(gate);
  const same = (s: { target: string; reviewer: string }) =>
    s.target === score.target &&
    reviewerKey(s.reviewer) === reviewerKey(score.reviewer);
  const earlier = round.scores.find(same);
  return withRound(gate, {
    ...round,
    scores: [
      ...round.scores.filter((s) => !same(s)),
      { ...score, reviewer: earlier?.reviewer ?? score.reviewer },
    ],
  });
}

/** An agreed total for a target whose reviewers disagree, in the current
 * round; it decides the target in place of their scores. */
export function reconcile(
  gate: ReviewGate,
  reconciliation: z.infer<typeof reconciliationSchema>,
  owner: string | undefined,
  input: ReviewInput,
): ReviewGate {
  requireDocuments(gate, input);
  if (current(gate).input !== input.hash)
    throw new PlanVersionError(
      "invalid-input",
      `The design under gate ${gate.id} changed since the review. Freeze a new round (review freeze) and score it before reconciling.`,
    );
  if (!reviewerKey(reconciliation.by))
    throw new PlanVersionError(
      "invalid-input",
      "Name who reconciled: a blank name is not a person.",
    );
  const status = targetStatus(gate, reconciliation.target, owner);
  if (status.state !== "disputed" && status.state !== "reconciled")
    throw new PlanVersionError(
      "invalid-input",
      `${reconciliation.target} is ${status.state} in gate ${gate.id}; only a target whose reviewers disagree is reconciled.`,
      [reconciliation.target],
    );
  const most = gate.criteria.reduce((n, c) => n + c.max, 0);
  if (reconciliation.total > most)
    throw new PlanVersionError(
      "invalid-input",
      `A total of ${reconciliation.total} is above the ${most} points the criteria can give.`,
    );
  const round = current(gate);
  return withRound(gate, {
    ...round,
    reconciliations: [
      ...round.reconciliations.filter(
        (r) => r.target !== reconciliation.target,
      ),
      reconciliation,
    ],
  });
}

const withRound = (gate: ReviewGate, round: GateRound): ReviewGate => ({
  ...gate,
  rounds: [...gate.rounds.slice(0, -1), round],
});

export type TargetState =
  /** The plan no longer holds the record: it is never accepted. */
  | "missing"
  | "pending"
  | "accepted"
  | "rejected"
  | "disputed"
  | "reconciled"
  /** Scored in a round whose input has changed since: it counts for
   * nothing until a new round is frozen and scored. */
  | "stale";
export interface TargetStatus {
  target: string;
  state: TargetState;
  targetChanged?: true;
  sourceState?: OriginalState;
  threshold: number;
  /** Each counted reviewer's total, in the current round. */
  totals: { reviewer: string; total: number }[];
  /** The reconciled total, when one decides the target. */
  reconciled?: number;
  /** Independent reviewers still needed. */
  reviewersNeeded: number;
}

const totalOf = (points: Record<string, number>) =>
  Object.values(points).reduce((n, p) => n + p, 0);

/** One target in the current round. `owner` (the record's owner) is not an
 * independent reviewer, so that reviewer's scores do not count. */
export function targetStatus(
  gate: ReviewGate,
  target: string,
  owner: string | undefined,
  present = true,
): TargetStatus {
  const round = current(gate);
  return scoredStatus(
    gate,
    target,
    owner,
    present,
    round.scores.filter((s) => s.target === target),
    round.reconciliations.find((r) => r.target === target),
  );
}

/** One total per independent reviewer, using the latest score and first
 * spelling. Most targets in a new round have no scores to group. */
function reviewerTotals(
  scores: GateRound["scores"] | undefined,
  owner: string | undefined,
): TargetStatus["totals"] {
  if (!scores?.length) return [];
  const ownerKey = owner && reviewerKey(owner);
  const byReviewer = new Map<string, { reviewer: string; total: number }>();
  for (const s of scores) {
    const key = reviewerKey(s.reviewer);
    // Older rounds can contain blank reviewer names.
    if (!key || key === ownerKey) continue;
    byReviewer.set(key, {
      reviewer: byReviewer.get(key)?.reviewer ?? s.reviewer,
      total: totalOf(s.points),
    });
  }
  return [...byReviewer.values()];
}

function scoredStatus(
  gate: ReviewGate,
  target: string,
  owner: string | undefined,
  present: boolean,
  scores: GateRound["scores"] | undefined,
  settled: GateRound["reconciliations"][number] | undefined,
): TargetStatus {
  const threshold = gate.targetThresholds?.[target] ?? gate.threshold;
  const totals = reviewerTotals(scores, owner);
  const reviewersNeeded = Math.max(0, gate.reviewers - totals.length);
  const base = { target, threshold, totals, reviewersNeeded };
  if (!present) return { ...base, state: "missing" };
  if (reviewersNeeded) return { ...base, state: "pending" };
  if (settled)
    return {
      ...base,
      state: settled.total >= threshold ? "reconciled" : "rejected",
      reconciled: settled.total,
    };
  const passing = totals.filter((t) => t.total >= threshold).length;
  return {
    ...base,
    state:
      passing === totals.length
        ? "accepted"
        : passing === 0
          ? "rejected"
          : "disputed",
  };
}

export interface GateStatus {
  id: string;
  title: string;
  path: string;
  /** Rounds so far; the current one is the last. */
  round: number;
  frozenAt: string;
  /** Whether the documents still hold the frozen content. While they do not,
   * nothing is accepted: freeze a new round to review the change. */
  inputCurrent: boolean;
  /** In input order, null for documents without an import. */
  inputSources?: (OriginalState | null)[];
  targetsFrozen: boolean;
  changedTargets: number;
  /** Input documents missing from the design now. */
  missingInputs: string[];
  /** What a reviewer scores each target on, each with its most points. */
  criteria: ReviewGate["criteria"];
  /** The rest of the definition, as `define` takes it. */
  threshold: number;
  targetThresholds?: Record<string, number>;
  reviewers: number;
  inputs: string[];
  targets: number;
  accepted: number;
  counts: Record<TargetState, number>;
  items: TargetStatus[];
  next: string;
}

/** Keep each target's rows in round order for the same reviewer and
 * reconciliation precedence as a single-target read. */
function byTarget<T extends { target: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.target);
    if (group) group.push(row);
    else groups.set(row.target, [row]);
  }
  return groups;
}

/** The gate as it stands: each target's state in the current round, and
 * how many are accepted (none while the input changed since the freeze). */
export function gateStatus(
  gate: ReviewGate,
  path: string,
  input: string,
  missingInputs: string[],
  records: ReadonlyMap<string, ReviewTarget>,
  local: ReadonlySet<string>,
): GateStatus {
  const round = current(gate);
  const inputCurrent = round.input === input && !missingInputs.length;
  const scores = byTarget(round.scores);
  const decisions = byTarget(round.reconciliations);
  // Scores of a round whose input changed since its freeze decide nothing:
  // a scored target is stale until a new round is frozen and scored.
  let changedTargets = 0;
  const items = gate.targets.map((t, index) => {
    const record = records.get(t);
    const present =
      !!record && !(round.targetHashes && local.has(record.document));
    const status = scoredStatus(
      gate,
      t,
      record?.owner,
      present,
      scores.get(t),
      decisions.get(t)?.[0],
    );
    if (
      round.targetHashes &&
      round.targetHashes[index] !== (present ? record.hash : null)
    ) {
      status.targetChanged = true;
      changedTargets++;
    }
    if (
      (!inputCurrent || status.targetChanged) &&
      present &&
      (status.totals.length || status.reconciled !== undefined)
    )
      status.state = "stale";
    return status;
  });
  const counts: Record<TargetState, number> = {
    missing: 0,
    pending: 0,
    accepted: 0,
    rejected: 0,
    disputed: 0,
    reconciled: 0,
    stale: 0,
  };
  for (const i of items) counts[i.state]++;
  const accepted = counts.accepted + counts.reconciled;
  return {
    id: gate.id,
    title: gate.title,
    path,
    round: gate.rounds.length,
    frozenAt: round.frozenAt,
    inputCurrent,
    targetsFrozen: !!round.targetHashes,
    changedTargets,
    missingInputs,
    criteria: gate.criteria,
    threshold: gate.threshold,
    ...(gate.targetThresholds
      ? { targetThresholds: gate.targetThresholds }
      : {}),
    reviewers: gate.reviewers,
    inputs: gate.inputs,
    targets: items.length,
    accepted,
    counts,
    items,
    next: !inputCurrent
      ? (missingInputAdvice(gate, missingInputs) ??
        "The design under review changed since this round was frozen, so nothing in it is accepted. Freeze a new round (review freeze) and review the change; earlier rounds keep their scores.")
      : changedTargets
        ? "Changed targets no longer count. Freeze a new round (review freeze) to review the gate again."
        : counts.missing
          ? "Some targets are missing from the shared plan. Define the gate again with shared records."
          : counts.disputed
            ? "Reviewers disagree on the disputed targets: reconcile each (review reconcile) with the agreed total and reason."
            : counts.pending
              ? "Pending targets need more independent reviewers: score them (review score)."
              : `${accepted} of ${items.length} targets accepted.`,
  };
}
