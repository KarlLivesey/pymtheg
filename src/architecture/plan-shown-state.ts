// SPDX-License-Identifier: MIT
/** The one rule for the state a record is shown with, wherever it is shown:
 *
 * 1. in the open version, as that judges it now;
 * 2. else what the record itself says, where that settles it: it is
 *    superseded, or of a kind its status settles (a decision, a risk);
 * 3. else what its code says, or whether a question is answered;
 * 4. else how the last finished version it was in ended, unless its status is
 *    another than it was then (`endedAs`, kept with the version, so that every
 *    clone says the same);
 * 5. else its status.
 *
 * A version finished before `endedAs` was kept counts unless this checkout's
 * own history shows another status since. */
import type { DatabaseSync as Database } from "node:sqlite";
import { codeLinkMark } from "./code-link-changes.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import type { PlanCode } from "./plan-code.js";
import { statusSettled, type Because } from "./plan-progress.js";
import { withPlan } from "./plan-snapshot.js";
import { codeKinds, statusJudge, statusKinds } from "./plan-status.js";
import { keptAnswer, storeStateKey } from "./plan-status-memo.js";
import * as table from "./plan-versions-table.js";
import { statusChangedSince, statusTouchedSince } from "./plan-rows.js";
import type { PlanVersionEntry } from "./plan-versions.js";
import type { PlanReading } from "./plan-version-shape.js";
import { planItemSchema, type PlanItem } from "./schema.js";
import { chunks } from "./view.js";

/** Every word a state can be. */
export const shownStateWords: readonly string[] = [
  ...planItemSchema.shape.status.options,
  "planned",
  "built",
  "unverified",
  "dropped",
  "carried",
  "disabled",
  "open",
  "answered",
];

type Judged = Pick<PlanItem, "id" | "kind" | "status">;
export interface ShownState {
  state: string;
  /** What it comes from (`reasons`): what settled its progress, or how the
   * last finished version ended (`endedIn`). */
  because?: Because | "ended";
  /** The open version, where the record is judged in that. */
  openIn?: string;
  /** The finished version that ended so for it, where that is why. */
  endedIn?: string;
  /** Only its parts build it (`requires: parts`). */
  partsOnly?: true;
  /** And someone gave it a status since, which changed nothing. */
  setSince?: true;
}

/** Each record with its state, a chunk of them read together. */
export function* shownStates<T extends Judged>(
  db: Database,
  plan: PlanReading,
  code: PlanCode,
  records: Iterable<T>,
  /** Called between two chunks. */
  pause: () => void = () => {},
  /** With what each comes from. */
  reasons = false,
): Generator<[T, ShownState]> {
  const open = table.openVersion(db)?.id;
  let entries: ReadonlyMap<string, PlanVersionEntry> = new Map();
  const inVersion = statusJudge(plan.records, code, (id) =>
    open === undefined
      ? undefined
      : (entries.get(id) ?? table.versionEntry(db, open, id)),
  );
  const byCode = statusJudge(plan.records, code);
  // For versions that did not keep it: whether a status is another since.
  const changed = new Map<string, ReturnType<typeof statusChangedSince>>();
  const setSince = (r: Judged, { version, endedAs }: table.VersionEnd) => {
    if (endedAs !== undefined) return r.status !== endedAs;
    let since = changed.get(version);
    if (!since)
      changed.set(
        version,
        (since = statusChangedSince(db, table.shapeRevision(db, version))),
      );
    return since(r) ?? false;
  };
  const stateOf = (r: T, end: table.VersionEnd | undefined): ShownState => {
    const because = (judge: () => Because | "ended", openIn?: string) =>
      reasons
        ? { because: judge(), ...(openIn === undefined ? {} : { openIn }) }
        : {};
    if (entries.has(r.id)) {
      const state = stateInVersion(r, inVersion.progress(r.id));
      return {
        state,
        ...because(
          () =>
            state === r.status && !codeKinds.has(r.kind)
              ? "status"
              : inVersion.because(r.id),
          open,
        ),
      };
    }
    if (r.status === "superseded" || statusSettled.has(r.kind))
      return { state: r.status, ...because(() => "status") };
    const status = byCode.status(r);
    if (status)
      return { state: status, ...because(() => byCode.because(r.id)) };
    return end && !setSince(r, end)
      ? { state: end.state, endedIn: end.version, ...because(() => "ended") }
      : { state: r.status, ...because(() => "status") };
  };
  for (const chunk of chunks(records)) {
    pause();
    const ids = chunk.map((r) => r.id);
    entries = open === undefined ? new Map() : table.entriesOf(db, open, ids);
    const ended = table.lastEnds(
      db,
      ids.filter((id) => !entries.has(id)),
    );
    // An entry its own state settles needs nothing it rests on.
    inVersion.read(
      [...entries.keys()],
      [...entries.values()]
        .filter((entry) => !table.settledEntry.has(entry.state))
        .map((entry) => entry.item),
    );
    byCode.read(
      chunk
        .filter((r) => !entries.has(r.id) && statusKinds.has(r.kind))
        .map((r) => r.id),
    );
    for (const r of chunk) yield [r, stateOf(r, ended.get(r.id))];
  }
}

/** A version's judgement of a record in the word that says most: it goes by a
 * decision's own status, drops a superseded record, calls a question built or
 * planned, and counts what is in progress as planned. */
export function stateInVersion(
  r: Pick<PlanItem, "kind" | "status">,
  state: string,
) {
  if (state === "dropped" && r.status === "superseded") return r.status;
  if (statusSettled.has(r.kind) && ["planned", "accepted"].includes(state))
    return r.status;
  if (r.kind !== "question")
    return state === "planned" &&
      r.status === "in-progress" &&
      !codeKinds.has(r.kind)
      ? r.status
      : state;
  if (state === "built" || state === "accepted") return "answered";
  return state === "planned" ? "open" : state;
}

export interface PlanStates {
  /** The plan they were read from. */
  revision: string;
  /** By the record's ID in the plan. */
  states: ReadonlyMap<string, ShownState>;
}
/** The states of some records of the plan as it is now, by their IDs; of every
 * record without them, kept while nothing they are judged from changes. */
export const planShownStates = (
  input: CodeLinkOptions,
  ids?: readonly string[],
): Promise<PlanStates> =>
  withPlan({ ...input, orEmpty: true }, false, (store, plan, code, root) => {
    const judge = (records: Iterable<Judged>, reasons = false): PlanStates => {
      const states = new Map<string, ShownState>();
      for (const [{ id }, state] of shownStates(
        store.db,
        plan,
        code,
        records,
        undefined,
        reasons,
      ))
        states.set(id, state);
      return { revision: plan.revision, states };
    };
    if (ids) {
      const { revision, states } = judge(
        ids.flatMap((id) => plan.records.record(id) ?? []),
        true,
      );
      const { db } = store;
      return {
        revision,
        states: new Map(
          [...states].map(([id, shown]) => [
            id,
            {
              ...shown,
              ...(plan.records.progressFacts(id)?.requires === "parts"
                ? { partsOnly: true as const }
                : {}),
              ...(shown.endedIn !== undefined &&
              statusTouchedSince(db, table.shapeRevision(db, shown.endedIn), id)
                ? { setSince: true as const }
                : {}),
            },
          ]),
        ),
      };
    }
    return keptAnswer(
      root,
      "shown states",
      () => {
        const mark = codeLinkMark(store.db);
        const state = storeStateKey(root, store);
        return code.graphKey === null || mark === null || state === null
          ? null
          : JSON.stringify([state, code.graphKey, plan.revision, mark]);
      },
      () => judge(plan.records.facts()),
    );
  });
