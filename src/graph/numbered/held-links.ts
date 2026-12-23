// SPDX-License-Identifier: MIT
// A first index's links between their analysis and their decisions. They wait
// outside the graph, so that each row of `link` is written once, with what it
// points to.
import type { HeldLinks, LinkDraft } from "../types.js";
import type { NumberedStore } from "./store.js";

/** Holds a file's analysed links until they are decided. */
export function holdLinks(
  store: NumberedStore,
  file: number,
  links: readonly LinkDraft[],
): void {
  store.heldLinks ??= linksInMemory();
  store.heldLinks.release(file);
  if (links.length) store.heldLinks.put(file, links);
}
/** A file's analysed links while its rows do not hold them. */
export const heldLinksOf = (
  store: NumberedStore,
  file: number,
): readonly LinkDraft[] | undefined =>
  store.filesLinked.has(file) ? undefined : store.heldLinks?.at(file);

/** Refuses a question about any link while some are outside `link`: a run
 * reads its links by module until it has written them all. */
export function needAllLinked(store: NumberedStore): void {
  if (store.heldLinks?.files().some((file) => heldLinksOf(store, file)))
    throw Error("The links of this index are not all written yet");
}

/** What an indexer that gives no other place has its links held in. */
function linksInMemory(): HeldLinks {
  const held = new Map<number, readonly LinkDraft[]>();
  return {
    put: (file, links) => void held.set(file, links),
    at: (file) => held.get(file),
    release: (file) => void held.delete(file),
    files: () => [...held.keys()],
  };
}
