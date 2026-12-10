// SPDX-License-Identifier: MIT
/** Presentation of operational failures shared by owned MCP workers. Never retries writes. */
import {
  fileErrorText,
  isFileError,
  rootsOf,
  withoutRoots,
} from "../shared/file-errors.js";

/** What to do after a refusal because what the caller read is out of date:
 * read it again, then repeat the change against what is there now. */
const staleAdvice: Record<string, string> = {
  "link-changed":
    "The link changed since you listed it; list it again (requirement_links list) and retry with its current target as expectedTarget.",
  "version-changed":
    "The open version changed since you read it; read plan_versions status again and retry against the open version.",
  "entry-changed":
    "The item changed since you read it; read plan_versions status again and retry with its current entry as expectedEntry.",
};

/**
 * `error`'s presentation over MCP. With `root`, the project it serves: a
 * file system error names the file relative to it, and the root itself never
 * appears in a message. A machine path is never serialised.
 */
export function operationError(
  error: unknown,
  fallback = "error",
  root?: string,
) {
  const e = error as {
    code?: string;
    errcode?: number;
    message?: string;
    action?: string;
    retryable?: boolean;
    mcpMessage?: string;
  };
  const roots = rootsOf(root);
  // A file system error: its file and a plain cause, never the system's
  // message with the machine path in it.
  if (isFileError(error))
    return {
      code: error.code,
      message: fileErrorText(error, roots),
      retryable: false,
      action:
        "Choose a file inside the project that the server can read or write, then call again. No complete answer is claimed.",
    };
  const message = withoutRoots(
    String(e?.mcpMessage ?? e?.message ?? error),
    roots,
  );
  const code = typeof e?.code === "string" ? e.code : fallback;
  // A library code is authoritative; user-supplied identifiers in its message
  // can contain words such as SQLITE_BUSY without being database failures.
  const libraryCode = [
    "invalid-input",
    "link-not-found",
    "link-ambiguous",
    "ambiguous-selector",
    "selector-not-found",
    "record-conflict",
    "graph-changed",
  ].includes(code);
  const locked =
    code === "locked" ||
    e?.errcode === 5 ||
    e?.errcode === 6 ||
    (!libraryCode &&
      /database (?:is )?locked|SQLITE_(?:BUSY|LOCKED)/i.test(message));
  const collision =
    (typeof e?.errcode === "number" && (e.errcode & 255) === 19) ||
    /(?:UNIQUE|FOREIGN KEY) constraint failed|Invalid or duplicate added link origin\/key/i.test(
      message,
    );
  if (locked || collision)
    return {
      code: locked ? "locked" : "concurrent-update",
      message: locked
        ? "Another writer is holding the project database."
        : "A database update could not commit; another server may be indexing or writing this project.",
      retryable: true,
      action:
        "Wait for other indexing/writing jobs to finish, then explicitly retry. Reconcile interrupted mutations with list, unlinked, history or read_architecture first; a prior write may already have committed. If this repeats, report the failure. No complete answer is claimed.",
    };
  const retryable =
    e?.retryable ??
    (code === "graph-changed" ||
      code === "busy" ||
      code === "concurrent-update");
  return {
    code,
    message: message.slice(0, 2048),
    retryable,
    action:
      e?.action ??
      staleAdvice[code] ??
      (retryable
        ? "Wait for the running job to finish, then retry. No complete answer is claimed."
        : "Change what the message names, then call again. No complete answer is claimed."),
  };
}

/** A tool's refusal as its answer's `error`: `operationError`'s code,
 * message and action, the action replaced by the tool's own advice for
 * that code when it has some. One shape for every tool that answers a
 * refusal in its result rather than failing the call. */
export function refusal(
  error: unknown,
  root?: string,
  advice: Readonly<Record<string, string>> = {},
  fallback = "invalid-input",
) {
  const code = (error as { code?: unknown } | null)?.code;
  const known = typeof code === "string" ? advice[code] : undefined;
  return {
    ...operationError(error, fallback, root),
    ...(known ? { action: known } : {}),
  };
}
