// SPDX-License-Identifier: MIT
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { ImportAttachment } from "../../src/architecture/import-policy";

const chunk = 1024 * 1024;
const maxBatchFiles = 8;

async function attachmentHash(file: File) {
  const hash = sha256.create();
  for (let start = 0; start < file.size; start += chunk) {
    const part = await file.slice(start, start + chunk).arrayBuffer();
    hash.update(new Uint8Array(part));
  }
  return bytesToHex(hash.digest());
}

/** Overlap small file reads within one chunk's byte budget. Larger files
 * stream alone. Only inventory entries leave the browser. */
export async function importAttachments(
  files: readonly { file: File; path: string }[],
) {
  const entries: ImportAttachment[] = [];
  for (let start = 0; start < files.length; ) {
    let end = start + 1;
    let bytes = files[start]!.file.size;
    while (end < files.length && end - start < maxBatchFiles) {
      const next = files[end]!.file.size;
      if (bytes + next > chunk) break;
      bytes += next;
      end++;
    }
    const batch = files.slice(start, end).map(async ({ file, path }) => ({
      path,
      bytes: file.size,
      sha256: await attachmentHash(file),
    }));
    // Finish outstanding reads before a failed preview can be retried.
    for (const result of await Promise.allSettled(batch)) {
      if (result.status === "rejected") throw result.reason;
      entries.push(result.value);
    }
    start = end;
  }
  return entries;
}
