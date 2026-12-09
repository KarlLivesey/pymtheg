// SPDX-License-Identifier: MIT
/** Studio's Overview: what the design holds, the open version's progress,
 * how the design meets the code and recent changes (`studioOverview`), then
 * open issues and review checks (`studioOverviewChecks`, a second request:
 * they read every record, so the tiles before them do not wait). Each part
 * is read from the store a page or chunk at a time and answers on its own:
 * one that fails names its error and leaves the rest. The design folder is
 * checked once for each request. */
import { loadDesignTextForRead } from "../architecture/design-sync.js";
import { planOverview } from "../architecture/plan-overview.js";
import { planBuildOrder } from "../architecture/plan-next.js";
import { planVersionStatus } from "../architecture/plan-versions-store.js";
import { reviewStatus } from "../architecture/review-gate-store.js";
import type { OverviewSummary } from "../architecture/schema.js";
import { reviewGateFolder } from "../architecture/review-gate.js";
import { storeDocumentPaths } from "../architecture/store.js";
import type {
  StudioOverview,
  StudioOverviewChecks,
} from "./overview-protocol.js";
import * as architectureAccess from "./service-architecture-access.js";
import * as studio from "./service.js";

/** Items each part lists; the rest are counted. */
const listed = 5;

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
  const root = service.root;
  const errors: Record<string, string> = {};
  const loaded = await part(errors, "design", () =>
    loadDesignTextForRead(root),
  );
  const options = {
    root,
    storedGraph: true as const,
    designLoaded: loaded !== null,
    ...(signal ? { signal } : {}),
  };
  const architecture = await part(errors, "architecture", () =>
    studio.architectureOverview(service, undefined, true),
  );
  const active = architecture?.activeRevision ?? null;
  // Present when the revision was read (`summary` asked for).
  const summary =
    (architecture as { summary?: OverviewSummary } | null)?.summary ?? null;
  // Statuses as Records reads them (its code statuses read the graph so).
  const plan = active
    ? await part(errors, "plan", () =>
        planOverview(
          {
            root,
            noSync: true,
            designLoaded: options.designLoaded,
            ...(signal ? { signal } : {}),
          },
          listed,
        ),
      )
    : null;
  const status = active
    ? await part(errors, "version", () =>
        planVersionStatus({ ...options, limit: 1 }),
      )
    : null;
  const version = status?.version ?? null;
  // What to build next, as Plan versions orders it (waiting last).
  const next =
    version?.status === "open"
      ? await part(errors, "version", () =>
          planBuildOrder({ ...options, limit: listed }),
        )
      : null;
  return {
    available: !!active,
    revision: active,
    design: summary
      ? {
          documents: summary.designDocumentCount,
          records: plan?.records ?? [],
          headings: summary.headings.total,
        }
      : null,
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
    code: plan && {
      links: plan.links,
      codeItems: plan.codeItems,
      worst: plan.worst,
      indexed: !!status?.graph,
    },
    history: architecture
      ? {
          total: architecture.revisionTotal,
          items: architecture.revisions.slice(0, listed).map((r) => ({
            id: r.id,
            label: r.label,
            created: r.created,
            source: r.source,
          })),
        }
      : null,
    errors,
  };
}

/** The open issues of the head revision (as Needs attention lists them) and
 * its review gates, counted, with the first few of each. */
export async function studioOverviewChecks(
  service: studio.StudioService,
  signal?: AbortSignal,
): Promise<StudioOverviewChecks> {
  const errors: Record<string, string> = {};
  const loaded = await part(errors, "design", () =>
    loadDesignTextForRead(service.root),
  );
  const active = await part(errors, "architecture", () =>
    studio.architectureHead(service),
  );
  if (!active) return { issues: null, checks: null, errors };
  const issues = await part(errors, "issues", () =>
    studio.architectureWork(service, active, signal),
  );
  // Gates are read only when the head holds one: reading them reads every
  // record's owner.
  const store = await architectureAccess.open(service.architecture);
  const hasGates =
    !!store &&
    storeDocumentPaths(store, active).some((p) =>
      p.startsWith(reviewGateFolder),
    );
  const gates = hasGates
    ? await part(errors, "checks", () =>
        reviewStatus({
          root: service.root,
          designLoaded: loaded !== null,
          ...(signal ? { signal } : {}),
        }),
      )
    : { gates: [] };
  const byKind: Record<string, number> = {};
  for (const issue of issues ?? [])
    byKind[issue.kind] = (byKind[issue.kind] ?? 0) + 1;
  const open = gates?.gates.filter((g) => g.accepted < g.targets) ?? [];
  return {
    issues: issues && {
      total: issues.length,
      byKind,
      first: issues.slice(0, listed).map((i) => ({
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
}
