// SPDX-License-Identifier: MIT
import { stateOf } from "../architecture/native-rows.js";
import type { ArchitectureStore } from "../architecture/store.js";
import { textPage } from "../shared/text-pages.js";
import { documentFromStore } from "../studio/service-architecture-queries.js";

// Keep one unfinished document per connection. Reopening the store or writing
// through any connection must check the stored text and its hash again.
const unfinished = new WeakMap<
  ArchitectureStore,
  { revision: string; path: string; state: string; text: string }
>();

export function documentPage(
  store: ArchitectureStore,
  revision: string,
  path: string,
  characterOffset: number,
) {
  // A rollback need not advance SQLite's change counters.
  const state = store.db.isTransaction ? undefined : stateOf(store.db);
  const kept = unfinished.get(store);
  const text =
    kept &&
    kept.state === state &&
    kept.revision === revision &&
    kept.path === path
      ? kept.text
      : documentFromStore(store, revision, path).text;
  const page = textPage(
    text,
    Math.min(characterOffset, text.length),
    16000,
    "nextCharacterOffset",
  );
  if (state !== undefined && page.nextOffset !== null)
    unfinished.set(store, { revision, path, state, text });
  else unfinished.delete(store);
  return {
    path,
    characterOffset,
    text: page.text,
    totalCharacters: text.length,
    nextCharacterOffset: page.nextOffset,
  };
}
