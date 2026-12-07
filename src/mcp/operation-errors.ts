// SPDX-License-Identifier: MIT
/** Presentation of operational failures shared by owned MCP workers. Never retries writes. */
import { realpathSync } from "node:fs";
import { basename, isAbsolute, relative, sep } from "node:path";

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

/** What a file system error means, in plain words, by its system code. */
const fileCauses: Record<string, string> = {
  EACCES: "permission denied",
  EPERM: "permission denied",
  ENOENT: "not found",
  EEXIST: "already exists",
  EISDIR: "is a folder, not a file",
  ENOTDIR: "a part of its path is not a folder",
  EROFS: "the file system is read-only",
  ENOSPC: "no space left on the device",
  ENAMETOOLONG: "the name is too long",
  ELOOP: "too many symbolic links",
  EMFILE: "too many files are open",
};

/** The project root as given and once links are followed. */
const rootsOf = (root: string | undefined): string[] => {
  if (!root) return [];
  try {
    return [...new Set([root, realpathSync(root)])];
  } catch {
    return [root];
  }
};

/** A path as the caller names it: project-relative, else its base name. */
function shownPath(path: string, roots: readonly string[]): string {
  for (const root of roots) {
    const inside = relative(root, path);
    if (inside && !inside.startsWith("..") && !isAbsolute(inside))
      return inside.split(sep).join("/");
  }
  return basename(path);
}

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
    syscall?: string;
    path?: string;
  };
  const roots = rootsOf(root);
  // A file system error (a system code and call): its file and a plain
  // cause, never the system's message with the machine path in it.
  if (
    typeof e?.code === "string" &&
    /^E[A-Z]+$/.test(e.code) &&
    typeof e.syscall === "string"
  )
    return {
      code: e.code,
      message: `${typeof e.path === "string" ? `${shownPath(e.path, roots)}: ` : ""}${fileCauses[e.code] ?? `the system refused it (${e.code})`}.`,
      retryable: false,
      action:
        "Choose a file inside the project that the server can read or write, then call again. No complete answer is claimed.",
    };
  let message = String(e?.mcpMessage ?? e?.message ?? error);
  for (const r of roots.sort((a, b) => b.length - a.length))
    message = message
      .split(r + sep)
      .join("")
      .split(r)
      .join(".");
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
