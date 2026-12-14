// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { constants, openSync, closeSync, fstatSync, readSync } from "node:fs";
import { open } from "node:fs/promises";
import { sourceFileByteLimit } from "./source-limits.js";

export class SourceReadError extends Error {
  constructor(
    readonly kind: "not-regular" | "too-large",
    message: string,
  ) {
    super(message);
  }
}
const flags =
  constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0);
function check(
  status: { isFile(): boolean; size: number },
  limit = sourceFileByteLimit,
) {
  if (!status.isFile())
    throw new SourceReadError("not-regular", "Source must be a regular file");
  if (status.size > limit) tooLarge(limit);
}
function tooLarge(limit = sourceFileByteLimit): never {
  throw new SourceReadError(
    "too-large",
    `File size limit (${limit / (1024 * 1024)} MiB) exceeded`,
  );
}
function chunk(size: number, limit = sourceFileByteLimit) {
  return Buffer.allocUnsafe(Math.min(65536, limit + 1 - size));
}

/** Worker-side source reads enforce the limit during reading, not only at stat. */
export function readSourceBytesSync(path: string): Buffer {
  const chunks: Buffer[] = [];
  const size = readChunksSync(path, (part) => chunks.push(part));
  return Buffer.concat(chunks, size);
}

/** Reuse one chunk when hashing a run of files. The hash consumes each
 * chunk before the next read, unlike callers retaining the source bytes. */
export function sourceFileHasher() {
  const scratch = chunk(0);
  return (path: string) => {
    const digest = createHash("sha256");
    readChunksSync(path, (part) => digest.update(part), scratch);
    return digest.digest("hex");
  };
}

function readChunksSync(
  path: string,
  consume: (part: Buffer) => void,
  scratch?: Buffer,
) {
  const fd = openSync(path, flags);
  try {
    check(fstatSync(fd));
    let size = 0;
    for (;;) {
      const buffer = scratch ?? chunk(size);
      const bytes = readSync(
        fd,
        buffer,
        0,
        Math.min(buffer.length, sourceFileByteLimit + 1 - size),
        size,
      );
      if (!bytes) return size;
      size += bytes;
      if (size > sourceFileByteLimit) tooLarge();
      consume(buffer.subarray(0, bytes));
    }
  } finally {
    closeSync(fd);
  }
}

/** Coordinator-side equivalent; cancellation is observed between bounded
 * reads. `limit` (default the source file limit) bounds other files read
 * whole, such as archives. */
export async function readSourceBytes(
  path: string,
  signal: AbortSignal,
  limit = sourceFileByteLimit,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const size = await readSourceChunks(path, signal, limit, (chunk) =>
    chunks.push(chunk),
  );
  return Buffer.concat(chunks, size);
}

/** Use the same file checks and cancellation for readers that only need
 * to digest the bytes. Return the total number of bytes consumed. */
export async function readSourceChunks(
  path: string,
  signal: AbortSignal,
  limit: number,
  consume: (bytes: Buffer) => void,
): Promise<number> {
  let size = 0;
  for await (const bytes of sourceChunks(path, signal, limit)) {
    consume(bytes);
    size += bytes.length;
  }
  return size;
}

/** Stream a bounded regular file, closing it even if the reader stops early. */
export async function* sourceChunks(
  path: string,
  signal: AbortSignal,
  limit: number,
) {
  signal.throwIfAborted();
  const handle = await open(path, flags);
  try {
    signal.throwIfAborted();
    check(await handle.stat(), limit);
    let size = 0;
    for (;;) {
      signal.throwIfAborted();
      const buffer = chunk(size, limit),
        { bytesRead } = await handle.read(buffer, 0, buffer.length, size);
      signal.throwIfAborted();
      if (!bytesRead) return;
      size += bytesRead;
      if (size > limit) tooLarge(limit);
      yield buffer.subarray(0, bytesRead);
    }
  } finally {
    await handle.close();
  }
}
