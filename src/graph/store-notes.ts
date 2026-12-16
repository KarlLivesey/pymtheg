// SPDX-License-Identifier: MIT
// The graph's index of declaration notes (documentation comments): a
// full-text table with the trigram tokenizer, so a note containing some
// text (any case) is found through the index instead of a pass over every
// declaration. Triggers keep it to the declarations stored with a note.
import type { DatabaseSync } from "node:sqlite";

const noteOf = (body: string) => `json_extract(${body},'$.data.doc')`;

// FTS5 cannot index the declaration ID. Keep its row number alongside
// the ID so deleting one note never scans all the others. Record the row
// immediately after the insert, in the same trigger and transaction.
const removeNote = `DELETE FROM graph_notes
    WHERE rowid=(SELECT note FROM graph_note_rows WHERE id=OLD.id);
  DELETE FROM graph_note_rows WHERE id=OLD.id;`;

const newNote = noteOf("NEW.body");
const triggers = `
  DROP TRIGGER IF EXISTS graph_notes_added;
  DROP TRIGGER IF EXISTS graph_notes_removed;
  DROP TRIGGER IF EXISTS graph_notes_changed;
  CREATE TRIGGER graph_notes_added AFTER INSERT ON graph_symbols
  WHEN ${newNote} IS NOT NULL BEGIN
    INSERT INTO graph_notes(id,doc) VALUES(NEW.id,${newNote});
    INSERT INTO graph_note_rows VALUES(NEW.id,last_insert_rowid());
  END;
  CREATE TRIGGER graph_notes_removed AFTER DELETE ON graph_symbols
  WHEN ${noteOf("OLD.body")} IS NOT NULL BEGIN
    ${removeNote}
  END;
  CREATE TRIGGER graph_notes_changed AFTER UPDATE OF body ON graph_symbols
  WHEN ${noteOf("OLD.body")} IS NOT ${newNote} BEGIN
    ${removeNote}
    INSERT INTO graph_notes(id,doc) SELECT NEW.id,${newNote} WHERE ${newNote} IS NOT NULL;
    INSERT INTO graph_note_rows SELECT NEW.id,last_insert_rowid() WHERE ${newNote} IS NOT NULL;
  END;`;

/** Upgrade in place so existing notes retain their search order. */
export function installNotes(db: DatabaseSync) {
  // Another opener may have upgraded the store before we got the write lock.
  if (
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='graph_note_rows'").get()
  )
    return;
  if (!hasNotes(db)) {
    db.exec(`CREATE VIRTUAL TABLE graph_notes USING fts5(id UNINDEXED,doc,tokenize='trigram');
      INSERT INTO graph_notes(id,doc)
      SELECT id,${noteOf("body")} FROM graph_symbols WHERE ${noteOf("body")} IS NOT NULL;`);
  }
  // Older concurrent openers could both fill the index. Keep each
  // declaration's first occurrence and remove only the extra copies.
  db.exec(`CREATE TABLE graph_note_rows(id TEXT PRIMARY KEY,note INTEGER NOT NULL) WITHOUT ROWID;
    INSERT INTO graph_note_rows SELECT id,rowid FROM graph_notes ORDER BY rowid
      ON CONFLICT(id) DO NOTHING;
    DELETE FROM graph_notes WHERE rowid<>(
      SELECT note FROM graph_note_rows WHERE id=graph_notes.id);
    ${triggers}`);
}

/** Whether the store has the notes index (a store not yet opened for writing may not). */
export function hasNotes(db: DatabaseSync): boolean {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='graph_notes'")
    .get();
}
