// SPDX-License-Identifier: MIT
// What the plan has in a folder of the code, beside what is in it: the records
// with code there by name, those first that differ from it, and at the top of
// the project those that have none yet.
import type { FolderEntry, FolderPage } from "../../../src/shared/code-folder";
import type { PlanSlate } from "../../../src/shared/plan-list";
import { FewLines } from "../plan/Few";
import { recordNames } from "../plan/RecordNames";
import type { IsYours } from "../plan/slates";
import { differing, differInWords, waitInWords } from "./folder-words";
import { counted } from "./tie-words";

export function FolderPlan({
  page,
  entries,
  isYours,
  onDiffers,
  onAll,
  onOpen,
}: {
  page: FolderPage;
  entries: readonly FolderEntry[];
  isYours: IsYours;
  /** To what differs, with what can be done about it. */
  onDiffers: () => void;
  /** To all with code here, page by page. */
  onAll: () => void;
  onOpen: (record: string) => void;
}) {
  const { records, noCode } = page,
    differ = differInWords(page);
  if (!records.total && !noCode?.total) return null;
  // One with code in two of them is one. Where not all are named there, those
  // that differ are.
  const named = new Map(
      entries.flatMap(({ records: { slates, differing } }) =>
        (slates ?? differing ?? []).map((slate) => [slate.id, slate] as const),
      ),
    ),
    isWhole = named.size === records.total,
    shown = [...named.values()].filter(({ drift }) => isWhole || drift);
  const waits = ({ waitsForAnswers }: PlanSlate) =>
    !!waitsForAnswers?.some(isYours);
  const lines = (slates: readonly PlanSlate[]) =>
    recordNames(slates, isYours, onOpen);
  const first = (is: (slate: PlanSlate) => boolean, all: Iterable<PlanSlate>) =>
    [...all].toSorted((a, b) => Number(is(b)) - Number(is(a)));
  return (
    <div className="folder-plan">
      {records.total > 0 && (
        <section aria-label="In the plan">
          <h3>In the plan</h3>
          <p>
            {counted(records.total, "record")}{" "}
            {records.total === 1 ? "has" : "have"} code here.
            {!isWhole && (
              <>
                {" "}
                <button type="button" className="text-link" onClick={onAll}>
                  All of them
                </button>
              </>
            )}
          </p>
          {differ && (
            <p>
              {differ}{" "}
              <button type="button" className="text-link" onClick={onDiffers}>
                Look at {differing(records) === 1 ? "it" : "them"}
              </button>
            </p>
          )}
          {shown.length > 0 && (
            <FewLines count={shown.length}>
              {lines(first(({ drift }) => !!drift, shown))}
            </FewLines>
          )}
        </section>
      )}
      {!!noCode?.total && (
        <section className="folder-no-code" aria-label="No code yet">
          <h3>
            No code yet <small>{noCode.total.toLocaleString("en")}</small>
          </h3>
          <p>{waitInWords(noCode, isYours)}</p>
          {noCode.slates && (
            <FewLines count={noCode.slates.length}>
              {lines(first(waits, noCode.slates))}
            </FewLines>
          )}
        </section>
      )}
    </div>
  );
}
