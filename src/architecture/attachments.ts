// SPDX-License-Identifier: MIT
/**
 * Attachments: large files a folder import keeps by reference (path, size,
 * SHA-256 in its inventory, store-folder.ts). Their content stays in the
 * source folder; it is read here a page at a time, and only while the file
 * still has the recorded size and hash. Never held whole, never parsed.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { compareText } from "../shared/order.js";
import { externalSourceLabel } from "../storage/paths.js";
import { importLocation } from "./import-locations.js";
import { availableInventoryPath } from "./import-policy.js";

export interface Attachment {
  path: string;
  bytes: number;
  sha256: string;
  /** The import's source folder (or file), relative to the project, or
   * the shared label of one outside it (never a machine path). */
  source: string;
  /** The import source's ID: with the path, the attachment's identity. */
  sourceId: string;
}
/** Bytes per page read. */
export const attachmentPageBytes = 64 * 1024;

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The attachments the revision's import inventories record. */
export function revisionAttachments(
  documents: readonly { path: string; text: string }[],
  ownsInventory?: (sourceId: string, path: string) => boolean,
): Attachment[] {
  const found: Attachment[] = [];
  for (const document of documents) {
    if (!document.path.startsWith(".pymtheg-imports/")) continue;
    let inventory: unknown;
    try {
      inventory = JSON.parse(document.text);
    } catch {
      continue;
    }
    if (
      !record(inventory) ||
      inventory.schema !== "pymtheg.import/v1" ||
      typeof inventory.source !== "string" ||
      !Array.isArray(inventory.attachments)
    )
      continue;
    // A numeric ending can be part of the ID. withImportInventory adds
    // -2, -3, ... only when the imported paths already occupy earlier names.
    const name = document.path.replace(/\.json$/, "");
    const base = name.replace(/-\d+$/, "");
    const prefix = ".pymtheg-imports/".length;
    let sourceId = decodeURIComponent(name.slice(prefix));
    if (
      base !== name &&
      Array.isArray(inventory.included) &&
      availableInventoryPath(base, new Set(inventory.included)) ===
        document.path &&
      !ownsInventory?.(sourceId, document.path)
    )
      sourceId = decodeURIComponent(base.slice(prefix));
    for (const entry of inventory.attachments)
      if (
        record(entry) &&
        typeof entry.path === "string" &&
        typeof entry.bytes === "number" &&
        typeof entry.sha256 === "string"
      )
        found.push({
          path: entry.path,
          bytes: entry.bytes,
          sha256: entry.sha256,
          source: inventory.source,
          sourceId,
        });
  }
  return found.sort(
    (a, b) =>
      compareText(a.path, b.path) || compareText(a.sourceId, b.sourceId),
  );
}

/**
 * The attachment a read names. Its identity is its import source plus its
 * path: two sources may each keep a file at the same path. A path alone
 * that more than one source keeps is refused, naming the sources.
 */
export function selectAttachment(
  attachments: readonly Attachment[],
  path: string,
  source?: string,
): Attachment {
  const atPath = attachments.filter((a) => a.path === path);
  // The source is named by its ID, or by its label when that is unique.
  const chosen =
    source === undefined
      ? atPath
      : atPath.filter((a) => a.sourceId === source || a.source === source);
  if (chosen.length === 1) return chosen[0]!;
  if (!atPath.length) throw Error(`No recorded attachment at ${path}`);
  if (source !== undefined)
    throw Error(
      `No attachment at ${path} from source ${JSON.stringify(source)}; it is kept from ${atPath.map((a) => JSON.stringify(a.sourceId)).join(", ")}`,
    );
  throw Error(
    `${path} is kept by ${atPath.length} import sources; choose one with source: ${atPath.map((a) => JSON.stringify(a.sourceId)).join(", ")}`,
  );
}

export type AttachmentState =
  | "present"
  | "changed"
  | "missing"
  | "outside-project";

/** Why an attachment outside the project cannot be read on this machine. */
const notRecorded =
  "This attachment's source is outside the project and this machine has no record of where it is; import that folder again here to read it.";

const within = (base: string, path: string) => {
  const rel = relative(base, path);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel))
  );
};

type Unavailable = { state: "missing" | "outside-project"; message?: string };
export type ImportRoot = { base: string; single: boolean } | Unavailable;

/** Resolve once per source in a read. External locations come only from
 * this machine's record. In-project locations must stay in the project. */
export async function importRoot(
  root: string,
  source: string,
  sourceId: string,
): Promise<ImportRoot> {
  const external = source === externalSourceLabel || isAbsolute(source);
  let base: string;
  if (external) {
    const recorded = await importLocation(root, sourceId);
    if (recorded === undefined)
      return { state: "outside-project", message: notRecorded };
    base = recorded;
  } else base = join(root, source);
  const realBase = await realpath(base).catch(() => null);
  if (!realBase) return { state: "missing" };
  if (!external && !within(await realpath(root), realBase))
    return { state: "outside-project" };
  return { base: realBase, single: (await stat(realBase)).isFile() };
}

/** A single-file import is the file itself. Resolve each folder entry
 * separately, so a link cannot lead outside the source's real root. */
export async function importFile(
  source: ImportRoot,
  path: string,
): Promise<{ file: string } | Unavailable> {
  if ("state" in source) return source;
  if (source.single) return { file: source.base };
  const real = await realpath(join(source.base, path)).catch(() => null);
  if (!real) return { state: "missing" };
  if (!within(source.base, real)) return { state: "outside-project" };
  return { file: real };
}

/** A file's identity and version as stat gives it, in nanoseconds: a
 * rewrite in place changes its ctime even when its size and mtime are kept. */
type Version = Pick<
  import("node:fs").BigIntStats,
  "dev" | "ino" | "size" | "mtimeNs" | "ctimeNs"
>;
const versionKey = (v: Version) =>
  [v.dev, v.ino, v.size, v.mtimeNs, v.ctimeNs].join(":");

/** Hashes already computed for a file version: a paged read hashes the file
 * once, not per page. */
const verified = new Map<string, string>();

/** Whether the file still holds the recorded content: size, then a streamed
 * hash, which counts only when the file did not change while it was read. */
export async function attachmentState(
  root: string,
  attachment: Attachment,
): Promise<{
  state: AttachmentState;
  file: string | null;
  version?: Version;
  /** Why it cannot be read here, when that needs saying. */
  message?: string;
}> {
  const source = await importRoot(root, attachment.source, attachment.sourceId);
  const located = await importFile(source, attachment.path);
  if (!("file" in located))
    return {
      state: located.state,
      file: null,
      ...(located.message ? { message: located.message } : {}),
    };
  const file = located.file;
  const version = await stat(file, { bigint: true }).catch(() => null);
  if (!version?.isFile()) return { state: "missing", file };
  if (version.size !== BigInt(attachment.bytes))
    return { state: "changed", file };
  const key = file + "\0" + versionKey(version);
  let sha256 = verified.get(key);
  if (sha256 === undefined) {
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(file))
      digest.update(chunk as Buffer);
    const after = await stat(file, { bigint: true }).catch(() => null);
    if (!after || versionKey(after) !== versionKey(version))
      return { state: "changed", file };
    sha256 = digest.digest("hex");
    if (verified.size >= 64) verified.clear();
    verified.set(key, sha256);
  }
  return {
    state: sha256 === attachment.sha256 ? "present" : "changed",
    file,
    version,
  };
}

/** Bytes before `end` that end on a whole UTF-8 character. */
function wholeCharacters(bytes: Buffer, end: number) {
  for (let back = 1; back <= 3 && back <= end; back++) {
    const byte = bytes[end - back]!;
    if ((byte & 0xc0) === 0x80) continue; // a continuation byte
    const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return length > back ? end - back : end;
  }
  return end;
}

/**
 * One page of an attachment's text from `byteOffset`, read only when the
 * file still holds the recorded content.
 */
export async function readAttachmentPage(
  root: string,
  attachment: Attachment,
  byteOffset: number,
) {
  const { state, file, version, message } = await attachmentState(
    root,
    attachment,
  );
  const base = {
    path: attachment.path,
    source: attachment.source,
    sourceId: attachment.sourceId,
    ...(message ? { message } : {}),
    bytes: attachment.bytes,
    sha256: attachment.sha256,
    state,
  };
  if (state !== "present" || !file || !version) return { ...base, text: null };
  const handle = await open(file, "r");
  // The open file must be the version that was verified, before and after
  // the page is read: otherwise its bytes are not the recorded content.
  const same = async () =>
    versionKey(await handle.stat({ bigint: true })) === versionKey(version);
  try {
    if (!(await same())) return { ...base, state: "changed", text: null };
    const buffer = Buffer.alloc(attachmentPageBytes);
    const { bytesRead } = await handle.read(
      buffer,
      0,
      attachmentPageBytes,
      byteOffset,
    );
    if (!(await same())) return { ...base, state: "changed", text: null };
    const atEnd = byteOffset + bytesRead >= attachment.bytes;
    const end = atEnd ? bytesRead : wholeCharacters(buffer, bytesRead);
    return {
      ...base,
      byteOffset,
      text: buffer.subarray(0, end).toString("utf8"),
      nextByteOffset: atEnd ? null : byteOffset + end,
    };
  } finally {
    await handle.close();
  }
}
