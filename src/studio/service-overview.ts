// SPDX-License-Identifier: MIT
/** Studio's Overview, in three parts asked for together and shown as each
 * arrives (overview-protocol.ts): records, code and recent changes (cheap,
 * from the rows); the plan version and the documents; issues and review
 * gates (they read every record). Each part is read from the store a page
 * or chunk at a time and answers on its own: one that fails names its error
 * and leaves the rest. The design folder is checked once for the requests
 * arriving together (`loadDesignTextForRead`). */
import { loadDesignTextForRead } from "../architecture/design-sync.js";
import { planOverview, planProgress } from "../architecture/plan-overview.js";
import { reviewStatus } from "../architecture/review-gate-store.js";
import type { OverviewSummary } from "../architecture/schema.js";
import { reviewGateFolder } from "../architecture/review-gate.js";
import { recentSaves } from "../architecture/recent-saves.js";
import {
  storeDocumentPaths,
  storeRevisionPage,
} from "../architecture/store.js";
import { workPage } from "../architecture/work-page.js";
import type {
  StudioOverview,
  StudioOverviewChecks,
  StudioOverviewProgress,
} from "./overview-protocol.js";
import * as architectureAccess from "./service-architecture-access.js";
import * as studio from "./service.js";
import { here } from "./visit.js";

/** Items each part lists; the rest are counted. */
const listed = 5;
/** The latest saves read for what changed since someone was here. */
const savesListed = 20;
/** Records named of each save: enough to count what an ordinary piece of work
 * did over several saves. */
const savedNamed = 20;

async function part<T>(
  errors: Record<string, string>,
  name: string,
  read: () => Promise<T>,
): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    errors[name] = error instanceof Error ? error.message : String(error);
    return null;
  }
}

/** The design folder checked once for a request, and the read options
 * that take the store as the check loaded it. */
async function checked(
  service: studio.StudioService,
  errors: Record<string, string>,
  signal?: AbortSignal,
) {
  const loaded = await part(errors, "design", () =>
    loadDesignTextForRead(service.root),
  );
  const active = await part(errors, "architecture", () =>
    studio.architectureHead(service),
  );
  return {
    active,
    options: {
      root: service.root,
      storedGraph: true as const,
      designLoaded: loaded !== null,
      ...(signal ? { signal } : {}),
    },
  };
}

/** Records by kind and status and how the design meets the code (from the
 * rows, a chunk at a time), and the latest saves: the cheap part. */
export async function studioOverview(
  service: studio.StudioService,
  signal?: AbortSignal,
): Promise<StudioOverview> {
  // A save between its reads would mix two revisions: read again once, as
  // of the newer one.
  const first = await readOverview(service, signal);
  const now = await studio.architectureHead(service).catch(() => null);
  return now === first.revision ? first : readOverview(service, signal);
}
async function readOverview(
  service: studio.StudioService,
  signal?: AbortSignal,
): Promise<StudioOverview> {
  const errors: Record<string, string> = {};
  const { active, options } = await checked(service, errors, signal);
  // Counts from the rows and links as last indexed: nothing here reads
  // every record (statuses from code are the progress part's).
  const plan = active
    ? await part(errors, "plan", () => planOverview(options, listed))
    : null;
  const history = active
    ? await part(errors, "history", async () => {
        const store = await architectureAccess.open(service.architecture);
        return store
          ? {
              total: storeRevisionPage(store, 0, 1).total,
              items: recentSaves(store.db, savesListed, savedNamed),
              since: here(service.root),
            }
          : null;
      })
    : null;
  const answer: StudioOverview = {
    available: !!active,
    revision: active,
    kinds: plan?.kinds ?? [],
    code: plan && {
      links: plan.links,
      codeItems: plan.codeItems,
      worst: plan.worst,
      indexed: plan.indexed,
    },
    components: plan?.components ?? { total: 0, items: [] },
    history,
    errors,
  };
  return answer;
}

/** The plan version's progress and the design's documents. */
export async function studioOverviewProgress(
  service: studio.StudioService,
  signal?: AbortSignal,
): Promise<StudioOverviewProgress> {
  const errors: Record<string, string> = {};
  const { active, options } = await checked(service, errors, signal);
  const architecture = active
    ? await part(errors, "documents", () =>
        studio.architectureOverview(service, undefined, true),
      )
    : null;
  // Present when the revision was read (`summary` asked for).
  const summary =
    (architecture as { summary?: OverviewSummary } | null)?.summary ?? null;
  // The version's progress, what to build next and the statuses Records
  // shows, in one read of the plan: progress and build order come from
  // one pass over the version's entries, so they always agree.
  const progress = active
    ? await part(errors, "version", () =>
        planProgress(
          {
            root: options.root,
            noSync: true,
            designLoaded: options.designLoaded,
            ...(signal ? { signal } : {}),
          },
          listed,
        ),
      )
    : null;
  if (progress?.statusesError) errors.statuses = progress.statusesError;
  const status = progress?.status ?? null;
  const version = status?.version ?? null;
  const next = progress?.next ?? null;
  const answer: StudioOverviewProgress = {
    records: progress?.records ?? null,
    design: summary && {
      documents: summary.designDocumentCount,
      headings: summary.headings.total,
    },
    version: version && {
      id: version.id,
      title: version.title,
      status: version.status,
      progress: version.progress,
      toBuild: (next?.items ?? []).map((i) => ({
        item: i.item,
        title: i.title,
        state: i.state,
        ready: i.ready,
      })),
      toBuildTotal: next?.total ?? 0,
      missingCodeTotal: version.missingCodeTotal,
    },
    versionsTotal: status?.versionsTotal ?? 0,
    errors,
  };
  return answer;
}

/** The open issues of the head revision (as Needs attention lists them) and
 * its review gates, counted, with the first few of each. */
export async function studioOverviewChecks(
  service: studio.StudioService,
  signal?: AbortSignal,
  report?: (progress: string) => void,
): Promise<StudioOverviewChecks> {
  const errors: Record<string, string> = {};
  const { active, options } = await checked(service, errors, signal);
  if (!active) return { issues: null, checks: null, errors };
  // Counted by kind as they are found, with the first few kept.
  const issues = await part(errors, "issues", async () =>
    workPage(
      (
        await studio.architectureWorkIssues(
          service,
          active,
          signal,
          options.designLoaded,
          undefined,
          report,
        )
      ).issues,
      0,
      listed,
    ),
  );
  signal?.throwIfAborted();
  report?.("Checking review gates…");
  // Gates are read only when the head holds one: reading them reads every
  // record's owner.
  const store = await architectureAccess.open(service.architecture);
  const hasGates =
    !!store &&
    storeDocumentPaths(store, active).some((p) =>
      p.startsWith(reviewGateFolder),
    );
  const gates = hasGates
    ? await part(errors, "checks", () => reviewStatus(options))
    : { gates: [] };
  const byKind: Record<string, number> = {};
  for (const { kind, count } of issues?.kinds ?? []) byKind[kind] = count;
  const open = gates?.gates.filter((g) => g.accepted < g.targets) ?? [];
  const answer: StudioOverviewChecks = {
    issues: issues && {
      total: issues.total,
      byKind,
      first: issues.items.map((i) => ({
        id: i.id,
        kind: i.kind,
        message: i.message,
      })),
    },
    checks: gates && {
      total: gates.gates.length,
      open: open.length,
      first: open.slice(0, listed).map((g) => ({
        id: g.id,
        title: g.title,
        accepted: g.accepted,
        targets: g.targets,
        next: g.next,
      })),
    },
    errors,
  };
  return answer;
}
