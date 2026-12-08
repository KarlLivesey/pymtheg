// SPDX-License-Identifier: MIT
/**
 * Document text storage. A document is stored once per distinct text, keyed
 * by its hash. From storage version 8 a long text is stored as content-defined
 * chunks: a run of whole lines ends where a line's own hash says so, so an
 * edit to one part of a long document (one planning record in `plan.json`)
 * changes one or two chunks, and saving it stores those chunks and a list of
 * chunk hashes, not another copy of the whole text.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync as Database } from "node:sqlite";
import { hash } from "../shared/identity.js";

/** Texts up to this many characters are stored whole. */
const wholeTextLimit = 64 * 1024;
/** A chunk ends at a line end once it has at least `minChunk` characters and
 * the line's hash is a multiple of `chunkDivisor`, or once it reaches
 * `maxChunk` characters. */
const minChunk = 8 * 1024;
const maxChunk = 64 * 1024;
const chunkDivisor = 128;

/** Chunked storage needs the `parts` column and the chunk table (version 8). */
export const chunkedStorage = (version: number) => version >= 8;

/** FNV-1a over a line's UTF-16 code units: deterministic and cheap. */
function lineHash(text: string, start: number, end: number) {
  let h = 0x811c9dc5;
  for (let i = start; i < end; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The text split into chunks of whole lines; joined, they are the text. */
export function chunkText(text: string): string[] {
  const chunks: string[] = [];
  let start = 0,
    line = 0;
  while (line < text.length) {
    const newline = text.indexOf("\n", line);
    const end = newline < 0 ? text.length : newline + 1;
    const size = end - start;
    if (
      size >= maxChunk ||
      (size >= minChunk && lineHash(text, line, end) % chunkDivisor === 0)
    ) {
      chunks.push(text.slice(start, end));
      start = end;
    }
    line = end;
  }
  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

/** A stored text: whole, or the hashes of its chunks in order. */
function layout(text: string) {
  if (text.length <= wholeTextLimit) return null;
  const chunks = chunkText(text);
  return chunks.map((chunk) => ({ hash: hash(chunk), text: chunk }));
}

/** Bytes a text would add to storage, given the chunks already stored. */
export function blobCost(db: Database, version: number, text: string) {
  const chunks = chunkedStorage(version) ? layout(text) : null;
  if (!chunks) return Buffer.byteLength(text);
  const known = db.prepare("SELECT 1 FROM blob_chunks WHERE hash=?");
  const seen = new Set<string>();
  let bytes = Buffer.byteLength(manifest(chunks));
  for (const chunk of chunks)
    if (!seen.has(chunk.hash) && !known.get(chunk.hash)) {
      seen.add(chunk.hash);
      bytes += Buffer.byteLength(chunk.text) + chunk.hash.length;
    }
  return bytes;
}
const manifest = (chunks: { hash: string }[]) =>
  JSON.stringify(chunks.map((c) => c.hash));

/** Stores a text under `key` unless it is already stored. */
export function putBlob(
  db: Database,
  version: number,
  key: string,
  text: string,
) {
  const chunks = chunkedStorage(version) ? layout(text) : null;
  if (!chunks) {
    db.prepare("INSERT OR IGNORE INTO blobs(hash,text) VALUES(?,?)").run(
      key,
      text,
    );
    return;
  }
  const put = db.prepare("INSERT OR IGNORE INTO blob_chunks VALUES(?,?)");
  for (const chunk of chunks) put.run(chunk.hash, chunk.text);
  db.prepare("INSERT OR IGNORE INTO blobs(hash,text,parts) VALUES(?,'',?)").run(
    key,
    manifest(chunks),
  );
}

/** A stored text by key, joined from its chunks when it was chunked. */
export function blobText(
  db: Database,
  version: number,
  key: string,
): string | null {
  const row = db
    .prepare(
      chunkedStorage(version)
        ? "SELECT text,parts FROM blobs WHERE hash=?"
        : "SELECT text,NULL AS parts FROM blobs WHERE hash=?",
    )
    .get(key);
  if (!row) return null;
  return row.parts == null
    ? String(row.text)
    : joinParts(db, String(row.parts));
}
function joinParts(db: Database, parts: string) {
  const chunk = db.prepare("SELECT text FROM blob_chunks WHERE hash=?");
  return (JSON.parse(parts) as string[])
    .map((key) => {
      const text = chunk.get(key)?.text;
      if (typeof text !== "string")
        throw Error("Stored architecture document is corrupt");
      return text;
    })
    .join("");
}

/** A chunked stored text's hash (as `hash` of its joined text) and UTF-8
 * size, hashed from its chunks' stored bytes so that no text is built;
 * null when the text is stored whole or not at all. Only for a UTF-8
 * database, whose stored bytes are the UTF-8 `hash` encodes. A missing
 * chunk, or one not stored as text, is refused as `blobText` refuses it. */
export function chunkedBlobDigest(db: Database, version: number, key: string) {
  if (!chunkedStorage(version)) return null;
  const parts = db
    .prepare("SELECT parts FROM blobs WHERE hash=?")
    .get(key)?.parts;
  if (parts == null) return null;
  const chunk = db.prepare(
    "SELECT CASE WHEN typeof(text)='text' THEN CAST(text AS BLOB) END AS bytes FROM blob_chunks WHERE hash=?",
  );
  const digest = createHash("sha256");
  let bytes = 0;
  for (const part of JSON.parse(String(parts)) as string[]) {
    const stored = chunk.get(part)?.bytes;
    if (!(stored instanceof Uint8Array))
      throw Error("Stored architecture document is corrupt");
    bytes += stored.byteLength;
    digest.update(stored);
  }
  return { hash: digest.digest("hex"), bytes };
}

/** Every stored text, one at a time, in hash order. */
export function* eachBlob(db: Database, version: number) {
  for (const row of db
    .prepare(
      chunkedStorage(version)
        ? "SELECT hash,text,parts FROM blobs ORDER BY hash"
        : "SELECT hash,text,NULL AS parts FROM blobs ORDER BY hash",
    )
    .iterate())
    yield {
      hash: String(row.hash),
      text:
        row.parts == null ? String(row.text) : joinParts(db, String(row.parts)),
    };
}

/** Bytes the stored texts occupy: whole texts, chunk lists and chunks. */
export function blobBytes(db: Database, version: number) {
  const whole = Number(
    db
      .prepare(
        chunkedStorage(version)
          ? "SELECT coalesce(sum(length(CAST(text AS BLOB))+coalesce(length(parts),0)),0) AS n FROM blobs"
          : "SELECT coalesce(sum(length(CAST(text AS BLOB))),0) AS n FROM blobs",
      )
      .get()?.n ?? 0,
  );
  if (!chunkedStorage(version)) return whole;
  return (
    whole +
    Number(
      db
        .prepare(
          "SELECT coalesce(sum(length(CAST(text AS BLOB))+length(hash)),0) AS n FROM blob_chunks",
        )
        .get()?.n ?? 0,
    )
  );
}
