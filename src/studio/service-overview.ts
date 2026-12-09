// SPDX-License-Identifier: MIT
/** Studio's Overview, in three parts asked for together and shown as each
 * arrives (overview-protocol.ts): records, code and recent changes (cheap,
 * from the rows); the plan version and the documents; issues and review
 * gates (they read every record). Each part is read from the store a page
 * or chunk at a time and answers on its own: one that fails names its error
 * and leaves the rest. The design folder is checked once for the requests
 * arriving together (`loadDesignTextForRead`). */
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
  StudioOverviewProgress,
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

/** The design folder checked once for a request, the read options that
 * take the store as the check loaded it, and the request's parts (`read`).
 * A part is not read once the request is gone (the page asked again after
 * a change, or closed): its answer would reach no one. The check can wait
 * behind a first load of the design, and a page that saw the load end has
 * asked again by then. */
async function checked(
  service: studio.StudioService,
  errors: Record<string, string>,
  signal?: AbortSignal,
) {
  const read = <T>(name: string, value: () => Promise<T>) => {
    signal?.throwIfAborted();
    return part(errors, name, value);
  };
  const loaded = await read("design", () =>
    loadDesignTextForRead(service.root),
  );
  const active = await read("architecture", () =>
    studio.architectureHead(service),
  );
  return {
    active,
    read,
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
  const { active, options, read } = await checked(service, errors, signal);
  // Counts from the rows and links as last indexed: nothing here reads
  // every record (statuses from code are the progress part's).
  const plan = active
    ? await read("plan", () => planOverview(options, listed))
    : null;
  const history = active
    ? await read("history", () =>
        studio.architectureRevisionPage(service, 0, listed),
      )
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
    history: history && {
      total: history.total,
      items: history.items.map((r) => ({
        id: r.id,
        label: r.label,
        created: r.created,
        source: r.source,
      })),
    },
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
  const { active, options, read } = await checked(service, errors, signal);
  const architecture = active
    ? await read("documents", () =>
        studio.architectureOverview(service, undefined, true),
      )
    : null;
  // Present when the revision was read (`summary` asked for).
  const summary =
    (architecture as { summary?: OverviewSummary } | null)?.summary ?? null;
  // The version's progress and its build order, read as one: a version
  // started or finished between the two reads (another revision, another
  // open version) is read again once; if they still differ, what to build
  // next is left out rather than taken from another version.
  const readVersion = async () => {
    const status = await read("version", () =>
      planVersionStatus({ ...options, limit: 1 }),
    );
    const version = status?.version ?? null;
    const next =
      version?.status === "open"
        ? await read("version", () =>
            planBuildOrder({ ...options, limit: listed }),
          )
        : null;
    return { status, version, next };
  };
  let reading = active ? await readVersion() : null;
  if (reading && !progressAgrees(reading.status, reading.next))
    reading = await readVersion();
  const status = reading?.status ?? null;
  const version = reading?.version ?? null;
  const next =
    reading && progressAgrees(reading.status, reading.next)
      ? reading.next
      : null;
  // Records by the status Records shows: reads every code item, question
  // and component with its code and parts (as Records' statuses do).
  const shown = active
    ? await read("statuses", () =>
        planOverview(
          {
            root: options.root,
            noSync: true,
            designLoaded: options.designLoaded,
            ...(signal ? { signal } : {}),
          },
          listed,
          true,
        ),
      )
    : null;
  const answer: StudioOverviewProgress = {
    records: shown?.records ?? null,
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

/** Whether a version's status and its build order were read from the
 * same plan: one revision, and the open version the status shows (none
 * when the status shows a finished one or none). */
export function progressAgrees(
  status: {
    revision: string;
    version: { id: string; status: string } | null;
  } | null,
  next: { revision: string; version: string | null } | null,
): boolean {
  if (!status || !next) return true;
  const open = status.version?.status === "open" ? status.version.id : null;
  return next.revision === status.revision && next.version === open;
}

/** The open issues of the head revision (as Needs attention lists them) and
 * its review gates, counted, with the first few of each. */
export async function studioOverviewChecks(
  service: studio.StudioService,
  signal?: AbortSignal,
): Promise<StudioOverviewChecks> {
  const errors: Record<string, string> = {};
  const { active, options, read } = await checked(service, errors, signal);
  if (!active) return { issues: null, checks: null, errors };
  const issues = await read("issues", () =>
    studio.architectureWork(service, active, signal, options.designLoaded),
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
    ? await read("checks", () => reviewStatus(options))
    : { gates: [] };
  const byKind: Record<string, number> = {};
  for (const issue of issues ?? [])
    byKind[issue.kind] = (byKind[issue.kind] ?? 0) + 1;
  const open = gates?.gates.filter((g) => g.accepted < g.targets) ?? [];
  const answer: StudioOverviewChecks = {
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
  return answer;
}
