// SPDX-License-Identifier: MIT
/** What Home shows beside the plan's list (overview-protocol.ts): whether there
 * is a plan, and what changed lately. A part that fails names its error and
 * leaves the rest. */
import { loadDesignTextForRead } from "../architecture/design-sync.js";
import { recentSaves } from "../architecture/recent-saves.js";
import { storeRevisionPage } from "../architecture/store.js";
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
  return { available: !!active, revision: active, history, errors };
}
