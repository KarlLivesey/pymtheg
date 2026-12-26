// SPDX-License-Identifier: MIT
/** The design before a read: the store holds the folder, by the word of its
 * watch (design-vouch.ts) or by a check, which reads arriving together share.
 * Needs the load (design-load.ts) and the last plan for a folder that is
 * refused. Holds, per checkout, the check that is running. */
import type { HistoryWriter } from "../storage/recorded-history.js";
import { orLastPlan } from "./design-last-plan.js";
import { type LoadResult, loadDesignText } from "./design-load.js";
import { holdsDesignLock, untilAborted } from "./design-lock.js";
import { renewVouch } from "./design-renew.js";
import {
  type FolderRead,
  type Verified,
  noticesSoFar,
  readVouch,
  renewalEnded,
  verifying,
  vouchClock,
  vouchLifetimeMs,
} from "./design-vouch.js";
import { requestScope } from "./request-scope.js";

/** A full read check under way, and how it was started. */
interface RunningCheck {
  verified: Promise<Verified<LoadResult>>;
  /** When it started, on the vouches' clock. */
  startedAt: number;
  /** Its starter's: an outcome this stopped is that starter's alone. */
  signal: AbortSignal | undefined;
}

/** Per checkout, the read check running for reads arriving together. */
interface ReadChecks {
  writer: HistoryWriter | undefined;
  running: RunningCheck | null;
}

const readChecks = new Map<string, ReadChecks>();

/** A check's outcome, as the read's own. */
const outcomeOf = ({ outcome }: Verified<LoadResult>) =>
  outcome.status === "fulfilled"
    ? outcome.value
    : Promise.reject(outcome.reason as Error);

/** Whether a check's outcome is one another read may take: not ended by
 * its starter stopping. */
const notStopped = (running: RunningCheck, check: Verified<LoadResult>) =>
  check.outcome.status === "fulfilled" || !running.signal?.aborted;

/** A running check's end, or `signal`'s abort, whichever comes first. */
const ended = async (running: RunningCheck, signal?: AbortSignal) =>
  signal ? untilAborted(running.verified, signal) : running.verified;

/**
 * `loadDesignText` before a read. Reads arriving together share a check:
 * one that arrives while a check runs waits for it, and takes its outcome
 * when the folder's watch vouched for the whole time it ran (no change
 * noticed: design-vouch.ts) and it began less than `vouchLifetimeMs` before
 * the outcome is taken; otherwise, unless the vouch holds for it then, it
 * shares the next check, which starts after that one ends. So every read is preceded by a check that began after it
 * or that the watch vouches for, and a burst of reads costs at most two
 * checks rather than one each. A call chain holding the design lock checks
 * on its own (a shared check could be waiting for that lock), as does
 * another writer's read. `signal` stops this read's wait: for the design
 * lock in a check it starts, or for a check it shares. A read the watch's
 * vouch holds for exactly waits for no check; past the vouch's lifetime it
 * starts the vouch's renewal, off this thread (design-renew.ts).
 */
export function loadDesignTextForRead(
  root: string,
  writer?: HistoryWriter,
  signal?: AbortSignal,
): Promise<LoadResult> {
  return orLastPlan(root, () => loadForRead(root, writer, signal));
}

async function loadForRead(
  root: string,
  writer?: HistoryWriter,
  signal?: AbortSignal,
): Promise<LoadResult> {
  // The request's own, so that no read of one has to pass it on.
  signal ??= requestScope()?.signal;
  if (holdsDesignLock(root)) return loadDesignText(root, writer, false, signal);
  // The folder's watch vouches it unchanged since a full check found the
  // store holding it (design-vouch.ts): no check to wait for.
  await noticesSoFar(root);
  let vouch = readVouch(root);
  // Past twice the vouch's lifetime it is not taken without its renewal.
  if (vouch === "wait") {
    await (signal
      ? untilAborted(renewalEnded(root), signal)
      : renewalEnded(root));
    vouch = readVouch(root);
  }
  if (vouch === "renew") renewVouch(root);
  if (vouch === "fresh" || vouch === "renew") return "current";
  const checks = readChecks.get(root);
  if (checks && checks.writer !== writer)
    return outcomeOf(await fullReadCheck(root, writer, signal));
  const running = checks?.running;
  if (!running) return startReadCheck(root, writer, signal);
  const check = await ended(running, signal);
  const recent = vouchClock() - running.startedAt < vouchLifetimeMs;
  if (recent && check.watchedThroughout && notStopped(running, check))
    return outcomeOf(check);
  // A read that may not take the check it waited for is one arriving now:
  // the vouch that check left, dated from a check alongside it
  // (design-vouch.ts `verifying`), answers it while it holds.
  vouch = readVouch(root);
  if (vouch === "renew") renewVouch(root);
  if (vouch === "fresh" || vouch === "renew") return "current";
  return nextReadCheck(root, writer, signal);
}

const fullReadCheck = (
  root: string,
  writer: HistoryWriter | undefined,
  signal?: AbortSignal,
) => verifying(root, () => loadDesignText(root, writer, false, signal));

/**
 * Starts `check`, a full read check of `root` run elsewhere (Studio's
 * start-up load, in a process of its own), as the check reads arriving now
 * share, under the same rules as one this process runs. It reports the
 * folders it read with its outcome, and may tell `read` what the folder it
 * is loading was (`FolderRead`) as soon as it has read it. Only an outcome
 * it finished with is shared: one that failed or stopped leaves the reads
 * waiting for it to check on their own. `check` is not run when a check
 * runs here already.
 */
export function shareReadCheck(
  root: string,
  check: (
    read: (folder: FolderRead) => void,
  ) => Promise<{ result: LoadResult; folders: readonly string[] }>,
  /** Stops the wait for a check this process runs already. */
  signal?: AbortSignal,
): Promise<LoadResult> {
  // With a read check running here already (another Studio's), this is a
  // read like any other: it shares that one, and nothing runs elsewhere.
  if (readChecks.get(root)?.running)
    return loadDesignTextForRead(root, undefined, signal);
  const unfinished = new AbortController();
  let told!: (folder: FolderRead) => void;
  const read = new Promise<FolderRead>((resolve) => (told = resolve));
  const verified = verifying(
    root,
    () =>
      check(told).catch((error: unknown) => {
        unfinished.abort();
        throw error;
      }),
    (done) => done.folders,
    // It runs for many times the vouch's lifetime at 100k records: the
    // folder is checked alongside it against the folder it read, so the
    // vouch it leaves is recent (design-vouch.ts `verifying`).
    read,
  ).then(
    ({ outcome, watchedThroughout }): Verified<LoadResult> => ({
      outcome:
        outcome.status === "fulfilled"
          ? { status: "fulfilled", value: outcome.value.result }
          : outcome,
      watchedThroughout,
    }),
  );
  return startReadCheck(root, undefined, unfinished.signal, verified);
}

async function startReadCheck(
  root: string,
  writer: HistoryWriter | undefined,
  signal?: AbortSignal,
  verified = fullReadCheck(root, writer, signal),
): Promise<LoadResult> {
  let state = readChecks.get(root);
  if (!state) readChecks.set(root, (state = { writer, running: null }));
  const running: RunningCheck = {
    verified,
    startedAt: vouchClock(),
    signal,
  };
  state.running = running;
  const checks = state;
  // Settles first of all that wait for it: a read that waited and needs
  // the next check finds this one ended.
  void running.verified.then(() => {
    if (checks.running === running) checks.running = null;
    if (!checks.running && readChecks.get(root) === checks)
      readChecks.delete(root);
  });
  return outcomeOf(await running.verified);
}

/** For a read that waited for a check it may not take: the check running
 * now, which started after that one ended, or a new one, with the read's
 * `signal`. */
async function nextReadCheck(
  root: string,
  writer: HistoryWriter | undefined,
  signal?: AbortSignal,
): Promise<LoadResult> {
  const checks = readChecks.get(root);
  if (checks && checks.writer !== writer)
    return outcomeOf(await fullReadCheck(root, writer, signal));
  const running = checks?.running;
  if (!running) return startReadCheck(root, writer, signal);
  const check = await ended(running, signal);
  return notStopped(running, check)
    ? outcomeOf(check)
    : nextReadCheck(root, writer, signal);
}
