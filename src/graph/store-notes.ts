// SPDX-License-Identifier: MIT
// The graph's index of declaration notes (documentation comments): a
// full-text table with the trigram tokenizer, so a note containing some
// text (any case) is found through the index instead of a pass over every
// declaration. Triggers keep it to the declarations stored with a note.
import type { DatabaseSync } from "node:sqlite";

const noteOf = (body: string) => `json_extract(${body},'$.data.doc')`;

export const noteTables = `CREATE VIRTUAL TABLE IF NOT EXISTS graph_notes USING fts5(id UNINDEXED,doc,tokenize='trigram');
  CREATE TRIGGER IF NOT EXISTS graph_notes_added AFTER INSERT ON graph_symbols
  WHEN ${noteOf("NEW.body")} IS NOT NULL BEGIN
    INSERT INTO graph_notes(id,doc) VALUES(NEW.id,${noteOf("NEW.body")}); END;
  CREATE TRIGGER IF NOT EXISTS graph_notes_removed AFTER DELETE ON graph_symbols
  WHEN ${noteOf("OLD.body")} IS NOT NULL BEGIN
    DELETE FROM graph_notes WHERE id=OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS graph_notes_changed AFTER UPDATE OF body ON graph_symbols
  WHEN ${noteOf("OLD.body")} IS NOT ${noteOf("NEW.body")} BEGIN
    DELETE FROM graph_notes WHERE id=OLD.id;
    INSERT INTO graph_notes(id,doc) SELECT NEW.id,${noteOf("NEW.body")}
    WHERE ${noteOf("NEW.body")} IS NOT NULL; END;`;

/** Fills the index for a store that had notes before it. */
export const fillNotes = `INSERT INTO graph_notes(id,doc)
  SELECT id,${noteOf("body")} FROM graph_symbols WHERE ${noteOf("body")} IS NOT NULL`;

/** Whether the store has the notes index (a store not yet opened for writing may not). */
export function hasNotes(db: DatabaseSync): boolean {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='graph_notes'")
    .get();
}
