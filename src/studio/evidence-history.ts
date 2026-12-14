// SPDX-License-Identifier: MIT
/** The saved evidence shared by Overview and Needs attention. Only keep
 * target projections, never the earlier revisions' indexes or documents. */
import { setImmediate as yieldToCoordinator } from "node:timers/promises";
import {
  newIndexCache,
  settleIndexCache,
} from "../architecture/index-cache.js";
import { documentSetHash } from "../architecture/manifest.js";
import {
  namedRevisions,
  type PlanningRecords,
} from "../architecture/plan-entities.js";
import {
  linkComparisonBase,
  type ArchitectureDocument,
} from "../architecture/schema.js";
import { chunks, type ArchitectureView } from "../architecture/view.js";
import { hash } from "../shared/identity.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import { stateOf } from "../architecture/native-rows.js";
import {
  readStoreRevisionView,
  storeRevisionHash,
  type ArchitectureStore,
} from "../architecture/store.js";
import {
  forkReviewTargets,
  projectEvidenceSnapshot,
  type EvidenceSnapshot,
} from "../architecture/work.js";

/** Keep every named revision for the work page's availability check.
 * Evidence compares all linked targets, but a link and its upstream copies
 * are reviewed only against that link's own comparison base. */
export function evidenceTargets(
  index: ArchitectureView,
  records: PlanningRecords,
  provenance: readonly ArchitectureDocument[],
) {
  const needed = new Map<string, Set<string>>();
  const forks = forkReviewTargets(index, provenance);
  for (const batch of chunks(records.naming())) {
    const edges = index.edgesFromMany(batch.map((record) => record.id));
    for (const record of batch) {
      for (const id of namedRevisions(record))
        if (!needed.has(id)) needed.set(id, new Set());
      const plan = record.planning!;
      const evidence =
        plan.hasEvidence && plan.evidenceRevision
          ? needed.get(plan.evidenceRevision)
          : undefined;
      for (const { to } of edges.get(record.id)!) {
        evidence?.add(to);
        const { revision } = linkComparisonBase(plan, to);
        if (!revision) continue;
        const targets = needed.get(revision)!;
        targets.add(to);
        for (const fork of forks.get(to) ?? [])
          if (fork.target) targets.add(fork.target);
      }
    }
  }
  return needed;
}

type History = Map<string, EvidenceSnapshot>;
const maxBytes = 8 * 1024 * 1024;
// A reopened reader can have the same SQLite counters as its predecessor.
// Compare tokens by identity, without keeping the old connection alive.
type ReaderState = { state: string };
const readers = new WeakMap<ArchitectureStore, ReaderState>();
function readerState(store: ArchitectureStore) {
  if (store.db.isTransaction) return;
  const state = stateOf(store.db);
  const last = readers.get(store);
  if (last?.state === state) return last;
  const token = { state };
  readers.set(store, token);
  return token;
}

interface Summary {
  checked: ReaderState;
  targets: string;
  content: string;
  snapshot: EvidenceSnapshot;
  bytes: number;
}
interface Cache {
  entries: Map<string, Summary>;
  bytes: number;
}
const kept = new WeakMap<ArchitectureAccess, Cache>();

function remember(cache: Cache, summary: Omit<Summary, "bytes">) {
  const { targets, content, snapshot } = summary;
  const bytes = Buffer.byteLength(JSON.stringify([targets, content, snapshot]));
  const id = snapshot.id;
  cache.bytes -= cache.entries.get(id)?.bytes ?? 0;
  cache.entries.delete(id);
  // Keep a stable subset when a full pass would exceed the budget.
  if (cache.bytes + bytes > maxBytes) return;
  cache.entries.set(id, { ...summary, bytes });
  cache.bytes += bytes;
}

/** Both screens collect every target of the same revision before filtering
 * issues by origin or page. A cancelled request leaves each completed
 * revision available to the next one. Missing revisions are never kept. */
export async function evidenceHistory(
  store: ArchitectureStore,
  architecture: ArchitectureAccess,
  needed: ReadonlyMap<string, Set<string>>,
  signal: AbortSignal,
  report?: (progress: string) => void,
): Promise<History> {
  const history: History = new Map();
  if (!needed.size) return history;
  const state = readerState(store);
  let cache = kept.get(architecture);
  if (!cache) {
    cache = { entries: new Map(), bytes: 0 };
    kept.set(architecture, cache);
  }
  for (const [id, entry] of cache.entries) {
    if (needed.has(id)) continue;
    cache.bytes -= entry.bytes;
    cache.entries.delete(id);
  }
  const pages = newIndexCache();
  let done = 0;
  for (const [id, targets] of needed) {
    signal.throwIfAborted();
    // Include absent targets: a later edit may link a different record to
    // the same saved revision, even if neither record existed in it.
    const key = hash(JSON.stringify([...targets].sort()));
    const prior = cache.entries.get(id);
    if (state && prior?.checked === state && prior.targets === key) {
      history.set(id, prior.snapshot);
      done++;
      continue;
    }
    if (!state || prior?.targets !== key)
      report?.(`Checking saved revisions · ${done} of ${needed.size} complete`);
    // Service navigation and cancellation between revisions, including
    // when a save only requires rechecking the retained document hashes.
    await yieldToCoordinator();
    signal.throwIfAborted();
    done++;
    // Another request may have completed this read during the yield.
    const entry = cache.entries.get(id);
    if (
      state &&
      entry?.targets === key &&
      (entry.checked === state ||
        storeRevisionHash(store, id) === entry.content)
    ) {
      entry.checked = state;
      history.set(id, entry.snapshot);
      continue;
    }
    const previous = await readStoreRevisionView(store, id, pages);
    settleIndexCache(pages);
    if (!previous) continue;
    const snapshot = projectEvidenceSnapshot(previous, targets);
    history.set(id, snapshot);
    if (state && readerState(store) === state)
      remember(cache, {
        checked: state,
        targets: key,
        content: documentSetHash(previous.documents),
        snapshot,
      });
  }
  signal.throwIfAborted();
  return history;
}
