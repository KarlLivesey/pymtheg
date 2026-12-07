// SPDX-License-Identifier: MIT
/**
 * One read at a time for a screen that reads again when something changes.
 * A reason to read (a change anywhere, a choice on the screen) during a read
 * reads once more after it; one during the screen's own write waits for the
 * read that write makes, which starts after it. So every reason is followed
 * by a read that began after it, and a burst of them costs one read.
 */
export interface CoalescedRead {
  reading: boolean;
  writing: boolean;
  again: boolean;
  /** Set once the screen is gone: no further reads. */
  closed: boolean;
  /** When the latest read started, on the `performance.now()` clock. */
  startedAt: number;
}

/** `read` (passed to each call) reads and shows; it resolves false when
 * what it read is already stale (another choice was made meanwhile), so it
 * must read again. */
export type Read = () => Promise<boolean>;

export function coalescedRead(): CoalescedRead {
  return {
    reading: false,
    writing: false,
    again: false,
    closed: false,
    startedAt: -Infinity,
  };
}

/** Reads now, or once after the read or write in progress. */
export function readNow(state: CoalescedRead, read: Read): void {
  if (state.closed) return;
  if (state.reading || state.writing) {
    state.again = true;
    return;
  }
  state.reading = true;
  state.again = false;
  state.startedAt = performance.now();
  void read()
    .then((current) => {
      if (!current) state.again = true;
    })
    .finally(() => {
      state.reading = false;
      if (state.again) readNow(state, read);
    });
}

/** Reads for a change received at `receivedAt` (`performance.now()`),
 * unless a read started after it was received and so sees it. */
export function readForChange(
  state: CoalescedRead,
  read: Read,
  receivedAt: number,
): void {
  if (receivedAt < state.startedAt) return;
  readNow(state, read);
}

/** Runs the screen's own write, holding reads until it ends, then reads the
 * written state (and any change seen meanwhile) once. */
export async function whileWriting<T>(
  state: CoalescedRead,
  read: Read,
  write: () => Promise<T>,
): Promise<T> {
  state.writing = true;
  try {
    return await write();
  } finally {
    state.writing = false;
    readNow(state, read);
  }
}
