// SPDX-License-Identifier: MIT
/** A buffer's save precondition belongs to that buffer, not the latest disk list. */
export interface SourceBufferBases {
  readonly hashes: Map<string, string | null>;
}
export function createSourceBufferBases(): SourceBufferBases {
  return {
    hashes: new Map<string, string | null>(),
  };
}
export function expected(
  bases: SourceBufferBases,
  path: string,
  fallback: string | null,
): string | null {
  return bases.hashes.has(path) ? bases.hashes.get(path)! : fallback;
}

/** Explicit load/reload or a reviewed conflict resolution adopts this base. */
export function loaded(
  bases: SourceBufferBases,
  path: string,
  hash: string | null,
): void {
  bases.hashes.set(path, hash);
}

/** Another save can acknowledge identical content, but cannot rebase different text. */
export function observed(
  bases: SourceBufferBases,
  file: { path: string; hash: string; text: string },
  buffer: string | undefined,
): boolean {
  if (buffer === undefined || buffer === file.text) {
    loaded(bases, file.path, file.hash);
    return false;
  }
  return expected(bases, file.path, null) !== file.hash;
}

/** A matching owned write may advance its base while newer typing stays unsaved. */
export function acknowledged(
  bases: SourceBufferBases,
  path: string,
  expected: string | null,
  savedHash: string,
): void {
  if (!bases.hashes.has(path) || bases.hashes.get(path) === expected)
    loaded(bases, path, savedHash);
}
