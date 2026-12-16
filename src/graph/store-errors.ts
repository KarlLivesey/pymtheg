// SPDX-License-Identifier: MIT
import { normalize, sep } from "node:path";
import { layout } from "../storage/layout.js";

/** SQLite extended codes carry the primary result in the low byte. */
export function sqlitePrimaryCode(error: unknown): number | undefined {
  if (
    error instanceof Error &&
    "errcode" in error &&
    typeof error.errcode === "number"
  )
    return error.errcode & 0xff;
}

/** Only a damaged project graph warrants moving files. Keep lock, I/O
 * and permission errors intact, and leave explicit scratch paths alone. */
export function graphDamageError(error: unknown, path: string) {
  if (!(error instanceof Error)) return;
  const code = sqlitePrimaryCode(error);
  if (code !== 11 && code !== 26) return; // SQLITE_CORRUPT, SQLITE_NOTADB
  if (path !== layout.graph && !path.endsWith(sep + normalize(layout.graph)))
    return;
  return Error(
    `Cannot read the code graph (${error.message}). Stop all Pymtheg processes for this project. Move ${layout.graph} and any matching -wal, -shm and -journal files to a backup folder. Run pymtheg graph index to rebuild the index, then check saved code links.`,
    { cause: error },
  );
}

/**
 * Another graph index run started on the same store and took it over (C-22):
 * this run stopped before writing anything more.
 */
export class GraphIndexTakenOver extends Error {
  /** As MCP and other callers present it: another writer, retry later. */
  readonly code = "concurrent-update";
  readonly retryable = true;
  readonly action: string =
    "Wait for the other graph index run to finish, then retry if its result is not complete. No complete answer is claimed.";
  /** The message for an MCP client, which runs no CLI command. */
  mcpMessage =
    "Another graph index run (another server, the background Rust toolchain route, or a CLI) took this store over, or the store changed while this run read it; this run stopped without writing more.";
  constructor() {
    super(
      "Another graph index run started on this store and took it over (or the store changed while this run was reading it); this run stopped without writing more. Run `pymtheg graph index` again if the other run did not finish.",
    );
    this.name = "GraphIndexTakenOver";
  }
}

/**
 * C-62: what the run captured (its walk, or a file it would write) is no
 * longer what is on disk when it would first publish: another run may have
 * found the newer tree current, so this run writes nothing.
 */
export class GraphIndexStale extends GraphIndexTakenOver {
  // The files changed while indexing; there may be no other run (Opus review).
  override readonly action =
    "The project's files changed while indexing; run the index again.";
  constructor() {
    super();
    this.message =
      "The project changed after this graph index run read it. The run stopped before writing graph rows. Run `pymtheg graph index` again.";
    this.mcpMessage =
      "The project changed after this graph index run read it; the run stopped before writing graph rows.";
    this.name = "GraphIndexStale";
  }
}

/**
 * Auto-sync: a store another process is creating has no schema or
 * identity yet. A reader answers as if there were no index, and says so.
 */
export class GraphIndexUnborn extends Error {
  constructor() {
    super("The graph index is still being created.");
    this.name = "GraphIndexUnborn";
  }
}
