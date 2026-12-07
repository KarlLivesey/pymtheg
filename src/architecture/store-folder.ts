// SPDX-License-Identifier: MIT
/** Reads a documentation folder (or one file) into architecture documents. */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { compareText } from "../shared/order.js";
import { decodeUtf8 } from "../shared/text.js";
import {
  attachedByPattern,
  documentSkipReason,
  excludedDirectory,
  exclusionLedger,
  recordExclusion,
  recordSkipped,
  skippedDocuments,
  type DocumentSelection,
  type ImportAttachment,
} from "./import-policy.js";
import { architectureLimits } from "./limits.js";
import type { ArchitectureDocument } from "./model.js";

export async function readArchitectureFolder(
  input: string,
  selection: DocumentSelection = {},
) {
  selection.signal?.throwIfAborted();
  // Validate patterns before discovery, including an empty source.
  documentSkipReason("", selection);
  attachedByPattern("", selection);
  const root = await realpath(input).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT")
        throw Error(
          "The documentation source folder or file was not found. Check its current location; use --source-id when refreshing a moved source.",
        );
      throw error;
    }),
    documents: ArchitectureDocument[] = [],
    attachments: ImportAttachment[] = [],
    excluded = exclusionLedger(),
    skipped = skippedDocuments(),
    singleFile = (await stat(root)).isFile();
  function skip(
    name: string,
    reason: Parameters<typeof recordSkipped>[2],
    kind: "file" | "directory" | "entry" = "file",
    legacyLabel?: string,
  ) {
    recordSkipped(skipped, name, reason, kind);
    // Special entries were never part of the saved legacy inventory.
    if (reason === "special-file") return;
    const label = {
      "unsupported-type": "outside text-document import formats",
      "outside-selection": "outside selected documentation scope",
      "generated-private": "generated/private directory",
      "symbolic-link": "symbolic link",
      "special-file": "special file",
      "too-large": "exceeds the 16 MiB document limit",
      excluded: "excluded",
    }[reason];
    recordExclusion(excluded, name + " (" + (legacyLabel ?? label) + ")");
  }
  let bytes = 0;
  async function readDocument(path: string, name: string) {
    const reason = documentSkipReason(name, selection);
    // Named as an attachment: kept by path, size and hash whatever its size
    // or type; an excluded file stays out.
    if (reason !== "excluded" && attachedByPattern(name, selection)) {
      await attach(path, name, await stat(path));
      return;
    }
    if (reason) {
      skip(
        name,
        reason,
        "file",
        reason === "outside-selection" || reason === "excluded"
          ? "outside text-document import formats"
          : undefined,
      );
      return;
    }
    const before = await stat(path);
    if (
      selection.attachLarge &&
      before.size > architectureLimits.documentBytes
    ) {
      await attach(path, name, before);
      return;
    }
    if (before.size > architectureLimits.documentBytes) {
      recordSkipped(skipped, name, "too-large");
      throw Object.assign(Error(name + " exceeds the 16 MiB document limit"), {
        skipped,
      });
    }
    bytes += before.size;
    if (
      bytes > architectureLimits.snapshotBytes ||
      documents.length >= architectureLimits.maxDocuments - 1
    )
      throw Error("Architecture document import limit exceeded");
    const text = decodeUtf8(await readFile(path), name),
      after = await stat(path);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw Error(
        name + " changed during import; retry to capture a consistent file",
      );
    selection.signal?.throwIfAborted();
    documents.push({ path: name, text });
  }
  /** A large file kept by reference: hashed as it streams, never held
   * whole, and never part of the documents or their size budget. */
  async function attach(
    path: string,
    name: string,
    before: Awaited<ReturnType<typeof stat>>,
  ) {
    if (before.size > architectureLimits.attachmentBytes)
      throw Error(
        `${name} is larger than the 1 GiB limit for an attachment; exclude it to import the rest.`,
      );
    if (attachments.length >= architectureLimits.maxDocuments)
      throw Error("Architecture import attachment limit exceeded");
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(path, {
      ...(selection.signal ? { signal: selection.signal } : {}),
    }))
      digest.update(chunk as Buffer);
    const after = await stat(path);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw Error(
        name + " changed during import; retry to capture a consistent file",
      );
    attachments.push({
      path: name,
      bytes: Number(before.size),
      sha256: digest.digest("hex"),
    });
  }
  async function visit(dir: string) {
    selection.signal?.throwIfAborted();
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort(
      (a, b) => compareText(a.name, b.name),
    )) {
      selection.signal?.throwIfAborted();
      const path = join(dir, entry.name),
        name = relative(root, path);
      if (entry.isSymbolicLink()) {
        skip(name, "symbolic-link", "entry");
      } else if (entry.isDirectory()) {
        if (excludedDirectory(entry.name)) {
          skip(name, "generated-private", "directory");
          continue;
        }
        // Explicit includes can reach beyond the default directory predicate.
        // User excludes apply to files; walking preserves exact per-file counts.
        if (
          selection.include === undefined &&
          selection.directory?.(name) === false
        ) {
          skip(name, "outside-selection", "directory");
          continue;
        }
        await visit(path);
      } else if (entry.isFile()) {
        await readDocument(path, name);
      } else skip(name, "special-file", "entry");
    }
  }
  if (singleFile) await readDocument(root, root.split("/").at(-1)!);
  else if ((await stat(root)).isDirectory()) await visit(root);
  else skip(input.split("/").at(-1)!, "special-file", "entry");
  return {
    root,
    documents,
    attachments,
    excluded: [...excluded.labels],
    excludedOmitted: excluded.omitted,
    skipped,
  };
}
