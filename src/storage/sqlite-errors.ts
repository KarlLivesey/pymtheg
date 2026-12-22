// SPDX-License-Identifier: MIT
/** SQLite extended codes carry the primary result in the low byte. */
export function sqlitePrimaryCode(error: unknown): number | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "errcode" in error &&
    typeof error.errcode === "number"
  )
    return error.errcode & 0xff;
}

/** An application error may quote a selector or link ID that looks like
 * a SQLite error. Only fall back to message text for uncoded failures. */
export function sqliteFailure(error: unknown) {
  const primary = sqlitePrimaryCode(error);
  if (primary === 5 || primary === 6) return "locked";
  if (primary === 19) return "constraint";
  const e = error as { code?: string; message?: string } | null;
  if (primary !== undefined || typeof e?.code === "string") return;
  const message = e?.message ?? (typeof error === "string" ? error : "");
  if (/^(?:database (?:is )?locked|SQLITE_(?:BUSY|LOCKED))\b/i.test(message))
    return "locked";
  if (/^(?:UNIQUE|FOREIGN KEY) constraint failed\b/i.test(message))
    return "constraint";
}

/** A write that ran out of disk space (SQLITE_FULL), as a person or agent
 * reads it. `outcome` says what became of the write. */
export class DiskFullError extends Error {
  readonly code = "disk-full";
  readonly action =
    "Free space on the project volume, then call again. No complete answer is claimed.";
  constructor(outcome: string, cause: unknown) {
    super(
      `Insufficient disk space: the project volume is full. ${outcome} Free space and retry.`,
      { cause },
    );
    this.name = "DiskFullError";
  }
}

/** `error`, or for a full disk (SQLITE_FULL) the one saying so. */
export const diskFailure = (
  error: unknown,
  outcome = "The write that ran out of space was undone.",
): unknown =>
  sqlitePrimaryCode(error) === 13 ? new DiskFullError(outcome, error) : error;
