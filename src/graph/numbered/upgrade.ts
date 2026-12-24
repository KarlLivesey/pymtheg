// SPDX-License-Identifier: MIT
// A graph of an older schema, brought up in place: the project keeps its
// identity, which saved code links name symbols by. A newer build of a
// language module analyses its files again by itself (module-version.ts), so
// a step only makes room for what that analysis writes.
import type { DatabaseSync } from "node:sqlite";
import { packageVersion } from "../../shared/package-version.js";
import { layout } from "../../storage/layout.js";
import { createFactKeys, NUMBERED_SCHEMA } from "./schema.js";

const isFinished = (db: DatabaseSync) =>
  !!db.prepare("SELECT 1 FROM graph_meta WHERE key='graph-finished'").get();
/** What brings each older schema to the next, each only adding: a graph of it
 * is read as it is until then. */
const steps: Readonly<Record<string, (db: DatabaseSync) => void>> = {
  7: (db) => createFactKeys(db, isFinished(db)),
};

/** Whether a graph that says it has this schema is stored by number, in a
 * form this build reads. */
export const isNumberedSchema = (schema: unknown): boolean =>
  schema === NUMBERED_SCHEMA || String(schema) in steps;
export const schemaOf = (db: DatabaseSync): unknown =>
  db.prepare("SELECT value FROM graph_meta WHERE key='schema'").get()?.value;

/** Brings a graph to this schema, inside the caller's transaction. */
export function bringUp(db: DatabaseSync): void {
  let schema = String(schemaOf(db));
  for (let step = steps[schema]; step; step = steps[schema]) {
    step(db);
    schema = String(Number(schema) + 1);
  }
  noteSchema(db, schema);
}
/** Notes the schema, with the version of the build that brought it: one that
 * does not know the schema says which can read it. */
export function noteSchema(db: DatabaseSync, schema = NUMBERED_SCHEMA): void {
  const note = db.prepare("INSERT OR REPLACE INTO graph_meta VALUES (?,?)");
  note.run("schema", schema);
  note.run("schema-version", packageVersion);
}
export function refusedSchema(db: DatabaseSync): Error {
  const schema = Number(schemaOf(db));
  if (!(schema > Number(NUMBERED_SCHEMA)))
    return Error(
      `This version cannot read so old a code graph. Move ${layout.graph} to a backup folder and run pymtheg graph index, then check saved code links.`,
    );
  const by = db
    .prepare("SELECT value FROM graph_meta WHERE key='schema-version'")
    .get()?.value;
  return Error(
    `A newer version of Pymtheg wrote this code graph; use ${typeof by === "string" ? `Pymtheg ${by}` : "that version"} or a later one`,
  );
}
