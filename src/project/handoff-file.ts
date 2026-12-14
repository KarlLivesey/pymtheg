// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { architectureLimits } from "../architecture/limits.js";
import { identity } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import { sourceChunks } from "../shared/source-read.js";
import { compareHandoff, inventory, type HandoffInventory } from "./handoff.js";

const schema = "pymtheg.handoff/v1";
const header = JSON.stringify({ schema });
const groups = ["models", "scenarios", "designFiles"] as const;
const limit = architectureLimits.archiveBytes;
const lineLimit = 4 * 1024 * 1024;

export async function writeHandoff(
  directory: string,
  file: string,
  signal: AbortSignal,
) {
  const root = await realpath(directory);
  const destination = join(await realpath(dirname(file)), basename(file));
  const local = relative(root, destination);
  if (
    local === ".pymtheg" ||
    local.startsWith(".pymtheg" + sep) ||
    destination.endsWith(identity.extension)
  )
    throw Error(
      "Choose a manifest file outside .pymtheg with a non-model extension.",
    );
  const source = await inventory(root, signal);
  const counts = { models: 0, scenarios: 0, designFiles: 0 };
  const handle = await open(file, "wx", 0o600).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST")
        throw Error("Manifest already exists. Choose a new file.");
      throw error;
    },
  );
  let bytes = 0;
  try {
    let batch = header + "\n";
    async function flush() {
      signal.throwIfAborted();
      bytes += Buffer.byteLength(batch);
      if (bytes > limit) throw Error("Handoff manifest exceeds 64 MiB.");
      await handle.writeFile(batch);
      batch = "";
    }
    for (const group of groups) {
      const digest = createHash("sha256");
      for await (const entry of source[group]) {
        const line = JSON.stringify(entry) + "\n";
        if (line.length > lineLimit) throw Error("Handoff entry is too long.");
        digest.update(line);
        batch += line;
        if (++counts[group] % 64 === 0) await flush();
      }
      batch += JSON.stringify({ group, digest: digest.digest("hex") }) + "\n";
    }
    await flush();
    signal.throwIfAborted();
  } catch (error) {
    await handle.close();
    await unlink(file);
    throw error;
  }
  await handle.close();
  return { file, bytes, ...counts };
}

async function* readLines(file: string, signal: AbortSignal) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let pending = "";
  for await (const bytes of sourceChunks(file, signal, limit)) {
    const lines = (pending + decoder.decode(bytes, { stream: true })).split(
      "\n",
    );
    pending = lines.pop()!;
    for (const raw of lines) {
      // A text checkout may turn the writer's LF into CRLF.
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line.length >= lineLimit) throw Error("Handoff entry is too long.");
      yield line;
    }
    if (pending.length > lineLimit) throw Error("Handoff entry is too long.");
  }
  if (pending || decoder.decode()) throw Error("Incomplete handoff manifest.");
}

/** Consume one section at a time. Names are compared as data and never
 * resolved as file names. The section digest detects lost or edited rows. */
async function* section(
  lines: ReturnType<typeof readLines>,
  group: keyof HandoffInventory,
) {
  const digest = createHash("sha256");
  let previous: string | undefined;
  for (;;) {
    const next = await lines.next();
    if (next.done) throw Error(`Missing end of ${group} in handoff manifest.`);
    const line = next.value;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      throw Error(`Invalid JSON in handoff manifest (${group}).`);
    }
    if (typeof row !== "object" || !row) throw Error("Invalid handoff entry.");
    if ("group" in row) {
      if (line !== JSON.stringify({ group, digest: digest.digest("hex") }))
        throw Error(`Invalid or incomplete ${group} in handoff manifest.`);
      return;
    }
    if (
      !(
        "path" in row &&
        typeof row.path === "string" &&
        "hash" in row &&
        typeof row.hash === "string" &&
        /^[a-f0-9]{64}$/.test(row.hash)
      )
    )
      throw Error(`Invalid entry in handoff manifest (${group}).`);
    const { path, hash } = row;
    if (
      line !== JSON.stringify({ path, hash }) ||
      (previous !== undefined && compareText(previous, path) >= 0)
    )
      throw Error(`Invalid, duplicate or out-of-order entry in ${group}.`);
    previous = path;
    digest.update(line).update("\n");
    yield { path, hash };
  }
}

export async function checkHandoff(
  file: string,
  directory: string,
  signal: AbortSignal,
) {
  const lines = readLines(file, signal);
  try {
    if ((await lines.next()).value !== header)
      throw Error(`Expected a ${schema} manifest.`);
    const result = await compareHandoff(
      {
        models: section(lines, "models"),
        scenarios: section(lines, "scenarios"),
        designFiles: section(lines, "designFiles"),
      },
      directory,
      signal,
    );
    if (!(await lines.next()).done)
      throw Error("Unexpected data after handoff manifest.");
    return result;
  } finally {
    await lines.return();
  }
}
