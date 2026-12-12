// SPDX-License-Identifier: MIT
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { ImportAttachment } from "../../src/architecture/import-policy";

const chunk = 1024 * 1024;
const maxBatchFiles = 8;

async function attachmentHash(
  file: File,
  signal: AbortSignal,
  hashed: (bytes: number) => void,
) {
  const hash = sha256.create();
  // FileReader can interrupt a pending slice, including a slow external drive.
  const reader = new FileReader();
  const stop = () => reader.abort();
  signal.addEventListener("abort", stop);
  try {
    for (let start = 0; start < file.size; start += chunk) {
      signal.throwIfAborted();
      await new Promise<void>((resolve) => {
        reader.onloadend = () => resolve();
        reader.readAsArrayBuffer(file.slice(start, start + chunk));
      });
      signal.throwIfAborted();
      if (reader.error) throw reader.error;
      if (!(reader.result instanceof ArrayBuffer))
        throw Error("Could not read attachment " + file.name);
      hash.update(new Uint8Array(reader.result));
      hashed(reader.result.byteLength);
    }
    return bytesToHex(hash.digest());
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Overlap small file reads within one chunk's byte budget. Larger files
 * stream alone. Only inventory entries leave the browser. */
export async function importAttachments(
  files: readonly { file: File; path: string }[],
  signal: AbortSignal,
  onProgress: (percent: number) => void,
) {
  // Count each slice after hashing, including files read concurrently.
  const total = files.reduce((sum, { file }) => sum + file.size, 0);
  let checked = 0;
  let percent = 0;
  onProgress(0);
  function hashed(bytes: number) {
    checked += bytes;
    const next = Math.floor((checked * 100) / total);
    if (next > percent) {
      percent = next;
      onProgress(percent);
    }
  }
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
      sha256: await attachmentHash(file, signal, hashed),
    }));
    // Finish outstanding reads before a failed preview can be retried.
    const results = await Promise.allSettled(batch);
    signal.throwIfAborted();
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      entries.push(result.value);
    }
    start = end;
  }
  return entries;
}
