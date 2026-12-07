// SPDX-License-Identifier: MIT
/**
 * File system errors as a person or agent reads them: the file as they would
 * name it (relative to the project) and a plain cause, never the system's
 * message with the machine's absolute path in it.
 */
import { realpathSync } from "node:fs";
import { basename, isAbsolute, relative, sep } from "node:path";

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

type FileError = { code: string; syscall: string; path?: string };

/** Whether `error` is a system call's file error (code, call and path). */
export const isFileError = (error: unknown): error is FileError => {
  const e = error as Partial<FileError> | null | undefined;
  return (
    typeof e?.code === "string" &&
    /^E[A-Z]+$/.test(e.code) &&
    typeof e.syscall === "string"
  );
};

/** A root as given and once links are followed, longest first. */
export function rootsOf(root: string | undefined): string[] {
  if (!root) return [];
  let real = root;
  try {
    real = realpathSync(root);
  } catch {
    // The root as given only.
  }
  return [...new Set([root, real])].sort((a, b) => b.length - a.length);
}

/** A path as the caller names it: relative to a root, else its base name. */
function shownPath(path: string, roots: readonly string[]): string {
  for (const root of roots) {
    const inside = relative(root, path);
    if (inside && !inside.startsWith("..") && !isAbsolute(inside))
      return inside.split(sep).join("/");
  }
  return basename(path);
}

/** `name: plain cause.` for a file error. */
export function fileErrorText(
  error: FileError,
  roots: readonly string[],
): string {
  return `${typeof error.path === "string" ? `${shownPath(error.path, roots)}: ` : ""}${fileCauses[error.code] ?? `the system refused it (${error.code})`}.`;
}

/** `message` with every root in it written as the project-relative form. */
export function withoutRoots(message: string, roots: readonly string[]) {
  for (const root of roots)
    message = message
      .split(root + sep)
      .join("")
      .split(root)
      .join(".");
  return message;
}

/**
 * The error a caller outside this machine may see: a file error as its file
 * and cause, any other with the roots taken out of its message.
 */
export function publicError(error: unknown, root: string | undefined) {
  const roots = rootsOf(root);
  if (isFileError(error))
    return Object.assign(Error(fileErrorText(error, roots), { cause: error }), {
      code: error.code,
    });
  if (error instanceof Error && roots.length) {
    const message = withoutRoots(error.message, roots);
    if (message !== error.message) error.message = message;
  }
  return error;
}
