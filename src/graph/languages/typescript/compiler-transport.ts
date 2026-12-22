// SPDX-License-Identifier: MIT
// The wire to a native compiler process: one request and its answer at a
// time, over pipes this thread reads and writes itself, so a question is an
// ordinary call. TypeScript's own client owns the process it starts and ends
// it only when Node exits in order; this one is handed a process that
// compiler-process.ts watches.
//
// A message is a MessagePack array of three: its kind, the method's name and
// the payload, both as binary. The two sides are not versioned: this file
// and the pinned compiler package go together.
import { readSync, writeSync } from "node:fs";
import type { SyncTransport } from "typescript-native/sync/transport";

const REQUEST = 1;
const ANSWER = 4;
const FAILED = 5;
const ARRAY_OF_3 = 0x93;
const BIN_8 = 0xc4;
const BIN_16 = 0xc5;
const BIN_32 = 0xc6;
const READ_AHEAD = 65536;

const pause = new Int32Array(new SharedArrayBuffer(4));
/** Runs `io` until the pipe is ready, where it does not block by itself. */
function whenReady(io: () => number): number {
  for (;;)
    try {
      return io();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
      Atomics.wait(pause, 0, 0, 1);
    }
}

/** `bytes` as a MessagePack binary: its header, then itself. */
function binary(bytes: Uint8Array): Uint8Array[] {
  const header = Buffer.alloc(5);
  header[0] = BIN_32;
  header.writeUInt32BE(bytes.length, 1);
  return [header, bytes];
}

/**
 * A transport over `pipes`. `lost` makes the error every request throws once
 * the pipes fail: the process has ended, or (`garbled`) it sent what cannot
 * be read, and may still run.
 */
export function compilerTransport(
  pipes: { read: number; write: number },
  lost: (garbled: boolean) => Error,
  close: () => void,
): SyncTransport {
  const ahead = Buffer.allocUnsafeSlow(READ_AHEAD);
  let at = 0;
  let end = 0;
  let usable = true;
  let garbled = false;
  const unreadable = (what: string) => {
    garbled = true;
    return Error(`The compiler process sent ${what}`);
  };

  const receive = (into: Uint8Array): number => {
    const count = whenReady(() => readSync(pipes.read, into));
    if (count === 0) throw Error("The compiler process closed its pipe");
    return count;
  };
  const take = (length: number): Buffer<ArrayBuffer> => {
    // A buffer of its own: the client makes views of the whole of it.
    const out = Buffer.allocUnsafeSlow(length);
    for (let filled = 0; filled < length; ) {
      if (at < end) {
        const copied = ahead.copy(out, filled, at, end);
        at += copied;
        filled += copied;
      } else if (length - filled >= READ_AHEAD)
        filled += receive(out.subarray(filled));
      else {
        at = 0;
        end = 0;
        end = receive(ahead);
      }
    }
    return out;
  };
  const takeBinary = (): Buffer<ArrayBuffer> => {
    const kind = take(1)[0];
    if (kind === BIN_8) return take(take(1)[0]!);
    if (kind === BIN_16) return take(take(2).readUInt16BE(0));
    if (kind === BIN_32) return take(take(4).readUInt32BE(0));
    throw unreadable("no length");
  };
  const send = (method: string, payload: Uint8Array) => {
    const message = Buffer.concat([
      Buffer.from([ARRAY_OF_3, REQUEST]),
      ...binary(Buffer.from(method)),
      ...binary(payload),
    ]);
    for (let sent = 0; sent < message.length; )
      sent += whenReady(() => writeSync(pipes.write, message, sent));
  };

  const request = (method: string, payload: Uint8Array): Buffer => {
    if (!usable) throw lost(garbled);
    let kind: number | undefined;
    let name: string;
    let answer: Buffer;
    try {
      send(method, payload);
      if (take(1)[0] !== ARRAY_OF_3) throw unreadable("no message");
      kind = take(1)[0];
      name = takeBinary().toString();
      answer = takeBinary();
      // Nothing is asked of us (no callback is registered), so any other
      // message means the two sides are out of step.
      if ((kind !== ANSWER && kind !== FAILED) || name !== method)
        throw unreadable("no answer to the request");
    } catch {
      usable = false;
      throw lost(garbled);
    }
    if (kind === FAILED) throw Error(answer.toString());
    transport.lastBytesSent = payload.length;
    transport.lastBytesReceived = answer.length;
    return answer;
  };
  const transport = {
    lastBytesSent: 0,
    lastBytesReceived: 0,
    requestSync: (method: string, payload: string) =>
      request(method, Buffer.from(payload)).toString(),
    requestBinarySync: (method: string, payload: Uint8Array) =>
      request(method, payload),
    close: () => {
      usable = false;
      close();
    },
  };
  return transport;
}
