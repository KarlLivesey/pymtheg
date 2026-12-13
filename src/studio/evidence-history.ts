// SPDX-License-Identifier: MIT
/** The saved evidence shared by Overview and Needs attention. Only keep
 * target projections, never the earlier revisions' indexes or documents. */
import { setImmediate as yieldToCoordinator } from "node:timers/promises";
import {
  newIndexCache,
  settleIndexCache,
} from "../architecture/index-cache.js";
import { stateOf } from "../architecture/native-rows.js";
import {
  readStoreRevisionView,
  type ArchitectureStore,
} from "../architecture/store.js";
import {
  projectEvidenceSnapshot,
  type EvidenceSnapshot,
} from "../architecture/work.js";

type History = Map<string, EvidenceSnapshot>;
const maxBytes = 8 * 1024 * 1024;
const kept = new WeakMap<
  ArchitectureStore,
  {
    state: string;
    revision: string;
    snapshots: History;
    bytes: number;
  }
>();

/** Both screens collect every target of the same revision before filtering
 * issues by origin or page. A cancelled request leaves each completed
 * revision available to the next one. Missing revisions are never kept. */
export async function evidenceHistory(
  store: ArchitectureStore,
  revision: string,
  needed: ReadonlyMap<string, Set<string>>,
  signal: AbortSignal,
  report?: (progress: string) => void,
): Promise<History> {
  const history: History = new Map();
  if (!needed.size) return history;
  const state = store.db.isTransaction ? null : stateOf(store.db);
  let cache = kept.get(store);
  if (cache?.state !== state || cache.revision !== revision) {
    cache =
      state === null
        ? undefined
        : { state, revision, snapshots: new Map(), bytes: 0 };
    if (cache) kept.set(store, cache);
  }
  const pages = newIndexCache();
  let done = 0;
  for (const [id, targets] of needed) {
    signal.throwIfAborted();
    let snapshot = cache?.snapshots.get(id);
    if (!snapshot) {
      report?.(`Checking saved revisions · ${done} of ${needed.size} complete`);
      // A resolved promise alone never services sockets. Let a navigation
      // cancel this read, and other requests run, between revisions.
      await yieldToCoordinator();
      signal.throwIfAborted();
      // Another request may have completed it during the yield.
      snapshot = cache?.snapshots.get(id);
      if (snapshot) {
        history.set(id, snapshot);
        done++;
        continue;
      }
      const previous = await readStoreRevisionView(store, id, pages);
      settleIndexCache(pages);
      if (previous) {
        snapshot = projectEvidenceSnapshot(previous, targets);
        if (cache && cache.bytes < maxBytes && !cache.snapshots.has(id)) {
          if (store.db.isTransaction || stateOf(store.db) !== state)
            cache = undefined;
          else {
            const bytes = Buffer.byteLength(JSON.stringify(snapshot));
            if (cache.bytes + bytes <= maxBytes) {
              cache.bytes += bytes;
              cache.snapshots.set(id, snapshot);
            }
          }
        }
      }
    }
    if (snapshot) history.set(id, snapshot);
    done++;
  }
  signal.throwIfAborted();
  return history;
}
