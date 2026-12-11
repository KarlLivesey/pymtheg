// SPDX-License-Identifier: MIT
// Reproducible release archives, written in Node so every platform makes the
// same bytes: entries in sorted path order, one fixed modification time,
// owner and group 0 with no names, modes reduced to 0755 (directories and
// executables) or 0644, and a gzip header with no name or time. A tool's own
// tar or zip would add the build time, the building user and the order the
// file system lists a folder in.
import { createReadStream } from "node:fs";
import { lstat, open, readdir, readlink, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { constants, crc32, createDeflateRaw } from "node:zlib";

/** One archive member: a path inside the archive and where its data is. */
type Entry = {
  path: string;
  kind: "dir" | "file" | "symlink";
  mode: number;
  size: number;
  source: string;
  link: string;
};

/** The tree under `dir`, depth first, each folder's names in byte order.
 * `followLinks` stores what a symbolic link points at (zip has no links). */
async function entries(
  dir: string,
  path: string,
  followLinks: boolean,
): Promise<Entry[]> {
  const own = await (followLinks ? stat : lstat)(dir);
  if (!own.isDirectory()) throw Error(`${dir} is not a folder`);
  const list: Entry[] = [entry(`${path}/`, "dir", 0, dir, "")];
  const names = (await readdir(dir)).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const name of names) {
    const source = join(dir, name);
    const child = `${path}/${name}`;
    const s = await (followLinks ? stat : lstat)(source);
    if (s.isDirectory())
      list.push(...(await entries(source, child, followLinks)));
    else if (s.isSymbolicLink())
      list.push(entry(child, "symlink", 0, source, await readlink(source)));
    else if (s.isFile())
      list.push(
        entry(child, "file", s.size, source, "", (s.mode & 0o111) !== 0),
      );
    else throw Error(`${source} is not a file, folder or link`);
  }
  return list;
}
function entry(
  path: string,
  kind: Entry["kind"],
  size: number,
  source: string,
  link: string,
  executable = false,
): Entry {
  const mode =
    kind === "symlink" ? 0o777 : kind === "dir" || executable ? 0o755 : 0o644;
  return { path, kind, mode, size, source, link };
}

/** The archive time: SOURCE_DATE_EPOCH when set, else `fallback` (seconds). */
export function archiveTime(fallback: () => number): number {
  const fixed = process.env.SOURCE_DATE_EPOCH;
  if (fixed === undefined || fixed === "") return fallback();
  if (!/^\d+$/.test(fixed))
    throw Error(`SOURCE_DATE_EPOCH=${fixed} is not a number of seconds`);
  return Number(fixed);
}

// ---- tar.gz (POSIX ustar, with a pax record for a path ustar cannot hold)

function octal(value: number, width: number): string {
  const digits = value.toString(8);
  if (digits.length > width - 1)
    throw Error(`${value} does not fit a tar header`);
  return digits.padStart(width - 1, "0") + "\0";
}
function tarHeader(
  name: string,
  prefix: string,
  type: string,
  mode: number,
  size: number,
  mtime: number,
  link: string,
): Buffer {
  const h = Buffer.alloc(512);
  const put = (text: string, at: number) => h.write(text, at, "utf8");
  put(name, 0);
  put(octal(mode, 8), 100);
  put(octal(0, 8), 108);
  put(octal(0, 8), 116);
  put(octal(size, 12), 124);
  put(octal(mtime, 12), 136);
  put("        ", 148);
  put(type, 156);
  put(link, 157);
  put("ustar\0" + "00", 257);
  put(octal(0, 8), 329);
  put(octal(0, 8), 337);
  put(prefix, 345);
  let sum = 0;
  for (const byte of h) sum += byte;
  put(octal(sum, 7) + " ", 148);
  return h;
}
/** `path` as ustar's name and prefix, or undefined when it does not fit. */
function ustarName(path: string): [string, string] | undefined {
  if (Buffer.byteLength(path) <= 100) return [path, ""];
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
    const prefix = path.slice(0, at);
    const name = path.slice(at + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100)
      return [name, prefix];
  }
  return undefined;
}
/** One pax record, "<length> key=value\n", its length counting itself. */
function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body);
  while (`${length}`.length + Buffer.byteLength(body) !== length)
    length = `${length}`.length + Buffer.byteLength(body);
  return `${length}${body}`;
}
const padding = (size: number) => Buffer.alloc((512 - (size % 512)) % 512);

async function* tarStream(
  list: Entry[],
  mtime: number,
): AsyncGenerator<Buffer> {
  for (const e of list) {
    const type = e.kind === "dir" ? "5" : e.kind === "symlink" ? "2" : "0";
    let names = ustarName(e.path);
    let pax = names ? "" : paxRecord("path", e.path);
    if (Buffer.byteLength(e.link) > 100) pax += paxRecord("linkpath", e.link);
    if (pax) {
      const data = Buffer.from(pax, "utf8");
      yield tarHeader("PaxHeader", "", "x", 0o644, data.length, mtime, "");
      yield data;
      yield padding(data.length);
      names ??= [e.path.slice(-100), ""];
    }
    yield tarHeader(
      names![0],
      names![1],
      type,
      e.mode,
      e.size,
      mtime,
      e.link.slice(0, 100),
    );
    if (e.kind !== "file") continue;
    let read = 0;
    for await (const chunk of createReadStream(
      e.source,
    ) as AsyncIterable<Buffer>) {
      read += chunk.length;
      yield chunk;
    }
    if (read !== e.size)
      throw Error(`${e.source} changed while it was archived`);
    yield padding(e.size);
  }
  yield Buffer.alloc(1024);
}

/** Writes `dir` (as the top folder `name`) to `file` as a reproducible
 * .tar.gz. */
export async function writeTarGz(
  dir: string,
  name: string,
  file: string,
  mtime: number,
): Promise<void> {
  const list = await entries(dir, name, false);
  let crc = 0;
  let size = 0;
  const out = await open(file, "w");
  try {
    // gzip header: deflate, no flags, no time, maximum compression, Unix.
    await out.write(Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 2, 3]));
    await pipeline(
      tarStream(list, mtime),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          crc = crc32(chunk, crc);
          size += chunk.length;
          yield chunk;
        }
      },
      createDeflateRaw({ level: constants.Z_BEST_COMPRESSION }),
      (source: AsyncIterable<Buffer>) => writeAll(out, source),
    );
    const trailer = Buffer.alloc(8);
    trailer.writeUInt32LE(crc >>> 0, 0);
    trailer.writeUInt32LE(size % 2 ** 32, 4);
    await out.write(trailer);
  } finally {
    await out.close();
  }
}

async function writeAll(
  out: FileHandle,
  source: AsyncIterable<Buffer>,
): Promise<number> {
  let written = 0;
  for await (const chunk of source) {
    await out.write(chunk);
    written += chunk.length;
  }
  return written;
}

// ---- zip (deflate, sizes after each member's data, no extra fields)

/** `seconds` as an MS-DOS date and time, read as UTC; 1980 at the earliest. */
function dosTime(seconds: number): { time: number; date: number } {
  const d = new Date(Math.max(seconds, 315532800) * 1000);
  return {
    time:
      (d.getUTCHours() << 11) |
      (d.getUTCMinutes() << 5) |
      (d.getUTCSeconds() >> 1),
    date:
      ((d.getUTCFullYear() - 1980) << 9) |
      ((d.getUTCMonth() + 1) << 5) |
      d.getUTCDate(),
  };
}

/** Writes `dir` (as the top folder `name`) to `file` as a reproducible .zip.
 * Symbolic links are stored as the files they point at. */
export async function writeZip(
  dir: string,
  name: string,
  file: string,
  mtime: number,
): Promise<void> {
  const list = await entries(dir, name, true);
  if (list.length > 0xffff) throw Error(`${file} would need zip64`);
  const { time, date } = dosTime(mtime);
  const central: Buffer[] = [];
  let offset = 0;
  const out = await open(file, "w");
  try {
    for (const e of list) {
      const path = Buffer.from(e.path, "utf8");
      const utf8 = path.length !== e.path.length ? 0x0800 : 0;
      const isFile = e.kind === "file";
      // Bit 3: crc and sizes follow the data.
      const flags = utf8 | (isFile ? 0x0008 : 0);
      const method = isFile ? 8 : 0;
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt16LE(path.length, 26);
      await out.write(Buffer.concat([local, path]));
      let crc = 0;
      let size = 0;
      let compressed = 0;
      if (isFile) {
        compressed = await pipeline(
          createReadStream(e.source),
          async function* (source: AsyncIterable<Buffer>) {
            for await (const chunk of source) {
              crc = crc32(chunk, crc);
              size += chunk.length;
              yield chunk;
            }
          },
          createDeflateRaw({ level: constants.Z_BEST_COMPRESSION }),
          (source: AsyncIterable<Buffer>) => writeAll(out, source),
        );
        if (size !== e.size || compressed >= 2 ** 32)
          throw Error(
            `${e.source} changed while it was archived, or needs zip64`,
          );
        const descriptor = Buffer.alloc(16);
        descriptor.writeUInt32LE(0x08074b50, 0);
        descriptor.writeUInt32LE(crc >>> 0, 4);
        descriptor.writeUInt32LE(compressed, 8);
        descriptor.writeUInt32LE(size, 12);
        await out.write(descriptor);
      }
      const record = Buffer.alloc(46);
      record.writeUInt32LE(0x02014b50, 0);
      record.writeUInt16LE(0x0314, 4); // made by Unix, zip 2.0: modes below
      record.writeUInt16LE(20, 6);
      record.writeUInt16LE(flags, 8);
      record.writeUInt16LE(method, 10);
      record.writeUInt16LE(time, 12);
      record.writeUInt16LE(date, 14);
      record.writeUInt32LE(crc >>> 0, 16);
      record.writeUInt32LE(compressed, 20);
      record.writeUInt32LE(size, 24);
      record.writeUInt16LE(path.length, 28);
      const unixMode = (isFile ? 0o100000 : 0o040000) | e.mode;
      record.writeUInt32LE(((unixMode << 16) | (isFile ? 0 : 0x10)) >>> 0, 38);
      record.writeUInt32LE(offset, 42);
      central.push(record, path);
      offset += 30 + path.length + (isFile ? compressed + 16 : 0);
      if (offset >= 2 ** 32) throw Error(`${file} would need zip64`);
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(list.length, 8);
    end.writeUInt16LE(list.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    await out.write(Buffer.concat([directory, end]));
  } finally {
    await out.close();
  }
}
