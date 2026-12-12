// SPDX-License-Identifier: MIT
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { ImportAttachment } from "../../src/architecture/import-policy";

/** Hash one file at a time, yielding between chunks. Only the inventory
 * entry leaves the browser, even for a file that would parse as text. */
export async function importAttachments(
  files: readonly { file: File; path: string }[],
) {
  const entries: ImportAttachment[] = [];
  const chunk = 1024 * 1024;
  for (const { file, path } of files) {
    const hash = sha256.create();
    for (let start = 0; start < file.size; start += chunk) {
      const part = await file.slice(start, start + chunk).arrayBuffer();
      hash.update(new Uint8Array(part));
    }
    entries.push({ path, bytes: file.size, sha256: bytesToHex(hash.digest()) });
  }
  return entries;
}
