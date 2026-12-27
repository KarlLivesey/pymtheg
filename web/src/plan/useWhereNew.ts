// SPDX-License-Identifier: MIT
// Where a new record goes when nobody says otherwise: into the open version,
// to the group of the record beside it. What was not read yet is not known,
// which is not the same as none.
import type {
  OpenVersion,
  PlanList,
  RecordInVersion,
} from "../../../src/shared/plan-list";
import { usePanelRead } from "../usePanelRead";

export interface WhereNew {
  /** The open version; null for none. Undefined while it is not known. */
  version: OpenVersion["version"] | undefined;
  /** The group of the record beside it. Undefined while it is not known. */
  group: string | undefined;
  /** The version's groups. */
  groups: readonly string[];
  /** Why one of them is not known. */
  error: string;
  /** Reads again what could not be read. */
  retry: () => void;
}

export function useWhereNew(
  revision: string,
  beside: string | undefined,
  round: number,
): WhereNew {
  // A version can be open before the plan has its first record.
  const open = usePanelRead<OpenVersion>("plan-versions/open", round);
  const plan = usePanelRead<PlanList>(
    revision ? "architecture/plan-list?view=next&offset=0&limit=1" : "",
    round,
  );
  const record = usePanelRead<RecordInVersion>(
    beside
      ? `architecture/record-in-version?id=${encodeURIComponent(beside)}`
      : "",
    round,
  );
  const reads = beside ? [open, record] : [open];
  return {
    version: open.last?.version,
    group: beside ? record.last && (record.last.place?.group ?? "") : "",
    groups:
      plan.last?.groups.map(([name]) => name).filter((name) => !!name) ?? [],
    error: reads.find(({ last, error }) => !last && error)?.error ?? "",
    retry: () => {
      for (const one of reads) if (one.error) one.retry();
    },
  };
}
