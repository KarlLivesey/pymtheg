// SPDX-License-Identifier: MIT
/**
 * Document text storage. A document is stored once per distinct text, keyed
 * by its hash. From storage version 8 a long text is stored as content-defined
 * chunks. Version 10 compresses changed pieces independently. An
 * edit to one part of a long document (one planning record in `plan.json`)
 * changes one or two chunks, and saving it stores those chunks and a list of
 * chunk hashes, not another copy of the whole text.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync as Database, SQLOutputValue } from "node:sqlite";
import { packedText, unpackText } from "../storage/packed-text.js";
import { architectureLimits } from "./limits.js";
import { hash } from "../shared/identity.js";

const decoded = (value: unknown) =>
  unpackText(value, architectureLimits.documentBytes);
const encoded = (version: number, text: string) =>
  version >= 10 ? packedText(text) : text;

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

/** Split where line endings give us no boundary, as in compact JSON.
 * A Gear hash forgets each character after 32
 * shifts, so boundaries beyond an insertion can match the old text again.
 * The manifest still holds the same SHA-256 keys as for whole lines. */
function splitByContent(
  text: string,
  start: number,
  end: number,
  chunks: string[],
) {
  // When the text fits in one chunk, leave at least one full piece at the end.
  const stop = end - start <= maxChunk ? end - minChunk : end;
  let rolling = 0;
  for (let i = start; i < stop; i++) {
    const code = text.charCodeAt(i);
    rolling = (rolling << 1) + Math.imul(code + 1, 0x9e3779b1);
    const size = i + 1 - start;
    if (size < minChunk || (size < maxChunk && rolling >>> 18 !== 0)) continue;
    // Each chunk is separately encoded as UTF-8.
    if (code >= 0xd800 && code <= 0xdbff) continue;
    chunks.push(text.slice(start, i + 1));
    start = i + 1;
  }
  if (start < end) chunks.push(text.slice(start, end));
}

/** Keep ordinary line boundaries and isolate lines too long for one chunk. */
export function chunkText(text: string): string[] {
  const chunks: string[] = [];
  let start = 0,
    line = 0;
  while (line < text.length) {
    const newline = text.indexOf("\n", line);
    const end = newline < 0 ? text.length : newline + 1;
    // For a document that fits in one chunk, split only if at least
    // another full-sized piece can be shared by a later revision.
    if (text.length <= maxChunk && text.length - end < minChunk) break;
    const size = end - start;
    if (end - line > maxChunk) {
      if (start < line) chunks.push(text.slice(start, line));
      splitByContent(text, line, end, chunks);
      start = end;
    } else if (
      size >= maxChunk ||
      (size >= minChunk && lineHash(text, line, end) % chunkDivisor === 0)
    ) {
      chunks.push(text.slice(start, end));
      start = end;
    }
    line = end;
  }
  // A medium document with no usable line boundary can still share
  // unchanged pieces. Keep any boundaries we already found.
  if (start === 0 && text.length >= 2 * minChunk && text.length <= maxChunk)
    splitByContent(text, 0, text.length, chunks);
  else if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

export type BlobLayout = { hash: string; text: string }[] | null;

/** Keep the original cutoff for older formats. With independent compression,
 * medium documents can share chunks across edits too. */
export function blobLayout(version: number, text: string): BlobLayout {
  if (!chunkedStorage(version) || text.length < 2 * minChunk) return null;
  if (version < 10 && text.length <= maxChunk) return null;
  const chunks = chunkText(text);
  if (text.length <= maxChunk && chunks.length === 1) return null;
  return chunks.map((chunk) => ({ hash: hash(chunk), text: chunk }));
}

/** Bytes a text would add to storage, given the chunks already stored. */
export function blobCost(
  db: Database,
  version: number,
  text: string,
  chunks = blobLayout(version, text),
) {
  if (!chunks) return Buffer.byteLength(encoded(version, text));
  const known = db.prepare("SELECT 1 FROM blob_chunks WHERE hash=?");
  const seen = new Set<string>();
  let bytes = Buffer.byteLength(chunkManifest(chunks));
  for (const chunk of chunks)
    if (!seen.has(chunk.hash) && !known.get(chunk.hash)) {
      seen.add(chunk.hash);
      bytes +=
        Buffer.byteLength(encoded(version, chunk.text)) + chunk.hash.length;
    }
  return bytes;
}
export const chunkManifest = (chunks: { hash: string }[]) =>
  JSON.stringify(chunks.map((c) => c.hash));

/** Stores a text under `key` unless it is already stored. */
export function putBlob(
  db: Database,
  version: number,
  key: string,
  text: string,
  chunks = blobLayout(version, text),
) {
  if (!chunks) {
    db.prepare("INSERT OR IGNORE INTO blobs(hash,text) VALUES(?,?)").run(
      key,
      encoded(version, text),
    );
    return;
  }
  const put = db.prepare("INSERT OR IGNORE INTO blob_chunks VALUES(?,?)");
  const known = db.prepare("SELECT 1 FROM blob_chunks WHERE hash=?");
  for (const chunk of chunks) {
    if (!known.get(chunk.hash))
      put.run(chunk.hash, encoded(version, chunk.text));
  }
  db.prepare("INSERT OR IGNORE INTO blobs(hash,text,parts) VALUES(?,'',?)").run(
    key,
    chunkManifest(chunks),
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
  return row ? readBlobRow(db, row) : null;
}

/** Decode a whole text or join its chunks from a selected blob row. */
export function readBlobRow(db: Database, row: Record<string, SQLOutputValue>) {
  return row.parts == null
    ? decoded(row.text)
    : joinParts(db, String(row.parts));
}
/** The beginning of a text: all of one stored whole, or its first chunk. Its
 * hash is that of the whole and says nothing of this. */
export function readBlobBeginning(
  db: Database,
  row: Record<string, SQLOutputValue>,
) {
  if (row.parts == null) return decoded(row.text);
  const [first] = JSON.parse(String(row.parts)) as string[];
  return first === undefined ? "" : joinParts(db, JSON.stringify([first]));
}
function joinParts(db: Database, parts: string) {
  const chunk = db.prepare("SELECT text FROM blob_chunks WHERE hash=?");
  return (JSON.parse(parts) as string[])
    .map((key) => {
      const text = chunk.get(key)?.text;
      return decoded(text);
    })
    .join("");
}

/** A chunked stored text's hash (as `hash` of its joined text) and
 * length, hashed chunk by chunk so that the joined text is never built.
 * Only for a UTF-8 database: a text read from it holds no lone surrogate,
 * so hashing its chunks in turn hashes their join. Null unless the text is
 * stored as a list of chunk keys whose chunks are all stored as text: a
 * text stored whole or not at all, or not as it should be, is for
 * `blobText` to read or refuse. */
export function chunkedBlobDigest(db: Database, version: number, key: string) {
  if (!chunkedStorage(version)) return null;
  const parts = db
    .prepare("SELECT parts FROM blobs WHERE hash=?")
    .get(key)?.parts;
  if (typeof parts !== "string") return null;
  let keys: unknown;
  try {
    keys = JSON.parse(parts);
  } catch {
    return null;
  }
  if (!Array.isArray(keys) || !keys.every((k) => typeof k === "string"))
    return null;
  const chunk = db.prepare("SELECT text FROM blob_chunks WHERE hash=?");
  const digest = createHash("sha256");
  let length = 0;
  for (const part of keys) {
    const text = decoded(chunk.get(part)?.text);
    length += text.length;
    digest.update(text);
  }
  return { hash: digest.digest("hex"), length };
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
      text: readBlobRow(db, row),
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
