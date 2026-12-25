// SPDX-License-Identifier: MIT
/** What Home shows beside the plan's list (overview-protocol.ts): whether there
 * is a plan, and what changed lately. A part that fails names its error and
 * leaves the rest. */
import {
  loadDesignTextForRead,
  waitingDesign,
} from "../architecture/design-sync.js";
import { recentSaves } from "../architecture/recent-saves.js";
import { planRowsFresh } from "../architecture/plan-rows.js";
import {
  hasPlanVersionTables,
  openVersion,
} from "../architecture/plan-versions-table.js";
import { reviewGateFolder } from "../architecture/review-gate.js";
import {
  storeDocumentPaths,
  storeRevisionPage,
  type ArchitectureStore,
} from "../architecture/store.js";
import type { StudioOverview } from "./overview-protocol.js";
import * as architectureAccess from "./service-architecture-access.js";
import * as studio from "./service.js";
import { here } from "./visit.js";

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

/** The open version of a plan that has no revision yet. */
async function openedVersion(service: studio.StudioService) {
  const store = await architectureAccess
    .open(service.architecture)
    .catch(() => null);
  if (!store || !hasPlanVersionTables(store.db)) return null;
  const open = openVersion(store.db);
  return open && { id: open.id, title: open.title };
}

/** Told from the plan's rows; with none of today's, taken for granted. */
const storeHasRecords = ({ db }: ArchitectureStore) =>
  !planRowsFresh(db) ||
  !!db.prepare("SELECT 1 FROM plan_records LIMIT 1").get();

/** What two versions wait of for a person's choice. A folder that cannot be
 * read for another reason is told of where it is read. */
export async function designWaiting(
  { root }: studio.StudioService,
  signal: AbortSignal,
): Promise<{ names: readonly string[] }> {
  await loadDesignTextForRead(root, undefined, signal).catch(() => {});
  return { names: waitingDesign(root) };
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
  const errors: Record<string, string> = {};
  await part(errors, "design", () =>
    loadDesignTextForRead(service.root, undefined, signal),
  );
  const active = await part(errors, "architecture", () =>
    studio.architectureHead(service),
  );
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
  const holds = active
    ? await part(errors, "records", async () => {
        const store = await architectureAccess.open(service.architecture);
        return (
          store && {
            records: storeHasRecords(store),
            reviews: storeDocumentPaths(store, active).some((path) =>
              path.startsWith(reviewGateFolder),
            ),
          }
        );
      })
    : null;
  return {
    available: !!active,
    revision: active,
    // Not known: as with records, whose list then says what is wrong.
    records: holds?.records ?? true,
    emptyVersion: active ? null : await openedVersion(service),
    reviews: holds?.reviews ?? false,
    history,
    errors,
  };
}
