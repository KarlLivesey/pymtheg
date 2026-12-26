// SPDX-License-Identifier: MIT
/** Folder nodes and their counted links share one page of direct children. */
export const FOLDER_PAGE_SIZE = 80;
/** A file page counts declarations after folding locals and data members. */
export const FILE_PAGE_SIZE = 120;

/** Users of a declaration listed at first, and the most that are. */
export const USES_LISTED = 50;
export const MOST_USES_LISTED = 5000;

/** Within one file, only visible declarations identify their page directly.
 * Folded declarations still need a lookup to find their owner's page. */
export function matchesFilePage(
  file: { page: number; symbols: { id: string }[] },
  request: { page?: number; anchor?: string },
) {
  return request.anchor
    ? file.symbols.some((symbol) => symbol.id === request.anchor)
    : file.page === (request.page ?? 1);
}
