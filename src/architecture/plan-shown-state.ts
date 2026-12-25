// SPDX-License-Identifier: MIT
/** The one rule for the state a record is shown with, wherever it is shown:
 *
 * 1. in the open version, as that judges it now;
 * 2. else what the record itself says since, where that settles it: it is
 *    superseded, or of a kind its status settles (a decision, a risk);
 * 3. else what its code says, or whether a question is answered;
 * 4. else how the last finished version it was in ended, unless its status
 *    was set since. Where its changes do not tell (a clone has none), one that
 *    says how far the work is (in progress) counts as set since, one that says
 *    what is planned (proposed, accepted) does not;
 * 5. else its status. */
import type { DatabaseSync as Database } from "node:sqlite";
import type { CodeLinkOptions } from "./code-links-types.js";
import type { PlanCode } from "./plan-code.js";
import { statusSettled } from "./plan-progress.js";
import { withPlan } from "./plan-snapshot.js";
import { codeKinds, keptCodeStatuses, statusJudge, statusKinds } from "./plan-status.js";
import * as table from "./plan-versions-table.js";
import { statusChangedSince } from "./plan-rows.js";
import type { PlanVersionEntry } from "./plan-versions.js";
import type { PlanReading } from "./plan-version-shape.js";
import type { PlanItem } from "./schema.js";
import { chunks } from "./view.js";

type Judged = Pick<PlanItem, "id" | "kind" | "status">;

/** Each record with its state, a chunk of them read together. */
export function* shownStates<T extends Judged>(
  db: Database,
  plan: PlanReading,
  code: PlanCode,
  records: Iterable<T>,
  /** Called between two chunks. */
  pause: () => void = () => {},
): Generator<[T, string]> {
  const open = table.openVersion(db)?.id;
  let entries: ReadonlyMap<string, PlanVersionEntry> = new Map();
  const inVersion = statusJudge(plan.records, code, (id) =>
    open === undefined
      ? undefined
      : (entries.get(id) ?? table.versionEntry(db, open, id)),
  );
  const byCode = statusJudge(plan.records, code);
  // Whether a status was set after a version finished.
  const setSince = new Map<string, ReturnType<typeof statusChangedSince>>();
  const endOf = (
    r: Judged,
    end: { state: string; version: string } | undefined,
  ) => {
    if (!end) return undefined;
    let since = setSince.get(end.version);
    if (!since)
      setSince.set(
        end.version,
        (since = statusChangedSince(db, table.shapeRevision(db, end.version))),
      );
    return (since(r) ?? !keptCodeStatuses.has(r.status))
      ? undefined
      : end.state;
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
    for (const r of chunk)
      yield [
        r,
        entries.has(r.id)
          ? inOpenVersion(r, inVersion.progress(r.id))
          : r.status === "superseded" || statusSettled.has(r.kind)
            ? r.status
            : (byCode.status(r) ??
              endOf(r, ended.get(r.id)) ??
              r.status),
      ];
  }
}

/** A version's judgement in the word that says most: it goes by a decision's
 * own status, drops a superseded record, calls a question built or planned,
 * and counts what is in progress as planned. */
function inOpenVersion(r: Judged, state: string) {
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

/** The states of a few records of the plan as it is now, by their IDs. */
export const planShownStates = (
  input: CodeLinkOptions,
  ids: readonly string[],
): Promise<Map<string, string>> =>
  withPlan({ ...input, orEmpty: true }, false, (store, plan, code) => {
    const records = ids.flatMap((id) => plan.records.record(id) ?? []);
    return new Map(
      [...shownStates(store.db, plan, code, records)].map(([r, state]) => [
        r.id,
        state,
      ]),
    );
  });
