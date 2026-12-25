// SPDX-License-Identifier: MIT
/** The plan at a glance, for Studio's Overview: records by kind and status,
 * and how the design meets the code (code links by state, code items linked
 * or not, and the links most in need of attention). Everything is counted
 * as it is read, a chunk at a time, so no read holds every record. */
import type { CodeLinkOptions, CodeLinkState } from "./code-links-types.js";
import { keptAnswer, storeStateKey } from "./plan-status-memo.js";
import { codeItemStatuses, codeKinds, statusKinds } from "./plan-status.js";
import type { PlanCode } from "./plan-code.js";
import type { PlanReading } from "./plan-version-shape.js";
import {
  buildOrder,
  shownRecordState,
  versionStates,
  type VersionStates,
  buildScope,
  type PlanNext,
} from "./plan-next.js";
import {
  statusFrom,
  readPlanAt,
  withPlan,
  type PlanVersionStatus,
} from "./plan-versions-store.js";
import type { PlanItem } from "./schema.js";
import type { ArchitectureStore } from "./store.js";
import { chunks } from "./view.js";

type KindStatusCounts = readonly Readonly<{
  kind: string;
  status: string;
  count: number;
}>[];

/** The head's records counted by kind and status (`kindStatusCounts`),
 * kept between calls while the store's files show the state they were read
 * from and the plan read is of the same revision (read in the same
 * transaction as the counts), as the code statuses are kept
 * (`planCodeStatuses`): the Overview's counts and its progress each ask,
 * one after the other. */
function storedCounts(
  root: string,
  store: ArchitectureStore,
  plan: PlanReading,
): KindStatusCounts {
  return keptAnswer<KindStatusCounts>(
    root,
    "kind status counts",
    () => {
      const state = storeStateKey(root, store);
      return state && `${state}\u0000${plan.revision}`;
    },
    () =>
      Object.freeze(
        plan.records.kindStatusCounts().map((r) => Object.freeze(r)),
      ),
  );
}

export interface PlanOverview {
  revision: string;
  /** Records of each kind, in kind order: read from the rows, a count
   * per kind. */
  kinds: { kind: string; count: number }[];
  /** Active code links by their state now. */
  links: Record<CodeLinkState, number>;
  /** Code items (module, type, function, …): how many, and how many have
   * a code link. */
  codeItems: { total: number; linked: number };
  /** Whether the code has been indexed (links can be checked). */
  indexed: boolean;
  /** The links most in need of attention (missing first, then changed,
   * moved, ambiguous and unverifiable), up to `worstLimit`. */
  worst: {
    item: string;
    title: string;
    state: CodeLinkState;
    identity: string;
    path: string;
  }[];
  /** Where the first components (in plan order, up to `worstLimit` + 1)
   * sit: what each depends on, how many depend on it, and its parts; and
   * how many components there are. */
  components: {
    total: number;
    items: {
      item: string;
      title: string;
      dependsOn: string[];
      usedBy: number;
      parts: number;
    }[];
  };
}

/** Most in need of attention first; `ok` never listed. */
const severity: Record<CodeLinkState, number> = {
  missing: 5,
  changed: 4,
  moved: 3,
  ambiguous: 2,
  unverifiable: 1,
  ok: 0,
};

export async function planOverview(
  input: CodeLinkOptions,
  worstLimit = 5,
): Promise<PlanOverview> {
  return withPlan({ ...input, orEmpty: true }, false, (store, _, code, root) =>
    // The counts and the revision that labels them, read in one state.
    readPlanAt(store, (plan) => {
      const stored = storedCounts(root, store, plan);
      const byKind = new Map<string, number>();
      for (const r of stored)
        byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + r.count);
      const kinds = [...byKind].map(([kind, count]) => ({ kind, count }));
      const ofKind = (keep: (kind: string) => boolean) =>
        kinds.filter((k) => keep(k.kind)).reduce((n, k) => n + k.count, 0);
      const links: Record<CodeLinkState, number> = {
        ok: 0,
        changed: 0,
        moved: 0,
        ambiguous: 0,
        missing: 0,
        unverifiable: 0,
      };
      let linked = 0;
      const worst: (Omit<PlanOverview["worst"][number], "title"> & {
        rank: number;
      })[] = [];
      // Records with links, a chunk at a time with their kinds read together.
      for (const chunk of chunks(code.records())) {
        const near = plan.records.near(chunk.map((r) => r.record.slice(5)));
        for (const { record, links: held } of chunk) {
          const item = record.slice(5);
          if (codeKinds.has(near.progressFacts(item)?.kind ?? "")) linked++;
          for (const link of held) {
            links[link.state]++;
            const rank = severity[link.state];
            if (!rank) continue;
            worst.push({
              item,
              state: link.state,
              identity: link.identity,
              path: link.path,
              rank,
            });
            // Only the worst few are kept: the rest are counted.
            worst.sort((a, b) => b.rank - a.rank);
            worst.length = Math.min(worst.length, worstLimit);
          }
        }
      }
      const total = ofKind((kind) => codeKinds.has(kind));
      // The first components, read one at a time from the plan (the rest are
      // counted above).
      const components: PlanOverview["components"]["items"] = [];
      for (const item of plan.records.ofKinds(new Set(["component"]))) {
        if (components.length > worstLimit) break;
        components.push({
          item: item.id,
          title: item.title,
          // Each record once, however many times a depends-on names it.
          dependsOn: [
            ...new Set(
              item.links
                .filter(
                  (l) =>
                    l.kind === "depends-on" && l.target.startsWith("plan:"),
                )
                .map((l) => l.target.slice(5)),
            ),
          ].map((id) => plan.records.record(id)?.title || id),
          usedBy: new Set(
            plan.records
              .connectionsInto(item.id)
              .filter((c) => c.kind === "depends-on")
              .map((c) => c.from),
          ).size,
          parts: plan.records.partsCount(item.id),
        });
      }
      return {
        revision: plan.revision,
        kinds,
        links,
        codeItems: { total, linked },
        indexed: !!code.graph,
        worst: worst.map(({ item, state, identity, path }) => ({
          item,
          title: plan.records.record(item)?.title ?? "",
          state,
          identity,
          path,
        })),
        components: {
          total: ofKind((kind) => kind === "component"),
          items: components,
        },
      };
    }),
  );
}

export interface PlanProgress {
  /** The open version's status (else the latest's), one row listed. */
  status: PlanVersionStatus;
  /** The open version's first records to build, in build order, from the
   * same pass over its entries as `status`; null with no open version. */
  next: PlanNext | null;
  /** Records of each kind and status, as Records shows each status, in
   * kind then status order; null when they could not be read (`statusesError`). */
  records: { kind: string; status: string; count: number }[] | null;
  statusesError?: string;
}

/** The Overview's progress in one read of the plan: the version's status
 * and its build order from one pass over its entries (so they cannot pair
 * entries read at two moments), and records by the status Records shows. */
export async function planProgress(
  input: CodeLinkOptions,
  listed: number,
): Promise<PlanProgress> {
  return withPlan({ ...input, orEmpty: true }, false, (store, _, code, root) =>
    // The status, the build order, the counts and the revision that labels
    // them, read in one state.
    readPlanAt(store, (plan) => {
      const scope = buildScope();
      const status = statusFrom(store, plan, code, { limit: 1 }, scope.collect);
      const open = status.version?.status === "open" ? status.version.id : null;
      const next = open ? buildOrder(plan, open, scope, 0, listed) : null;
      try {
        const stored = storedCounts(root, store, plan);
        return {
          status,
          next,
          records: shownCounts(
            plan,
            code,
            stored,
            versionStates(root, store, plan, code),
          ),
        };
      } catch (error) {
        return {
          status,
          next,
          records: null,
          statusesError: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
}

/** Each record counted by the state it is shown with (`shownRecordState`). */
function shownCounts(
  plan: PlanReading,
  code: PlanCode,
  stored: KindStatusCounts,
  versions: VersionStates,
) {
  const counts = new Map(
    stored.map((r) => [JSON.stringify([r.kind, r.status]), r.count]),
  );
  const move = (kind: string, from: string, to: string) => {
    const was = JSON.stringify([kind, from]),
      now = JSON.stringify([kind, to]);
    counts.set(was, (counts.get(was) ?? 0) - 1);
    counts.set(now, (counts.get(now) ?? 0) + 1);
  };
  const count = (item: Pick<PlanItem, "id" | "kind" | "status">, by = {}) => {
    const shown = shownRecordState(item.id, versions, by);
    if (shown !== undefined && shown !== item.status)
      move(item.kind, item.status, shown);
  };
  for (const chunk of chunks(plan.records.ofKinds(statusKinds))) {
    const states = Object.fromEntries(
      codeItemStatuses(plan.records, code, chunk),
    );
    for (const item of chunk) count(item, states);
  }
  // The other kinds stand by the versions alone.
  const planned = new Set([
    ...Object.keys(versions.open),
    ...Object.keys(versions.finished),
  ]);
  for (const chunk of chunks(planned)) {
    const near = plan.records.near(chunk, []);
    for (const id of chunk) {
      const facts = near.progressFacts(id);
      if (facts && !statusKinds.has(facts.kind)) count({ id, ...facts });
    }
  }
  return [...counts]
    .filter(([, count]) => count > 0)
    .map(([key, count]) => {
      const [kind, status] = JSON.parse(key) as [string, string];
      return { kind, status, count };
    })
    .sort((a, b) =>
      a.kind < b.kind
        ? -1
        : a.kind > b.kind
          ? 1
          : a.status < b.status
            ? -1
            : a.status > b.status
              ? 1
              : 0,
    );
}
