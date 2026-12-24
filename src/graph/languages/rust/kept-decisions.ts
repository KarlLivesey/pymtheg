// SPDX-License-Identifier: MIT
/**
 * The resolver's decisions of a source-only pass, for the pass with the
 * toolchain that follows it over the same sources.
 *
 * It would decide the same again. A decision rests on the parsed files, the
 * Cargo contexts and the dependencies' sources. What the toolchain adds is
 * none of it: its answers are fields of a link's data that the resolver does
 * not read, and the items it finds in macro calls are left out of the one
 * list of symbols that names, modules, globs, impls and traits are looked up
 * in (`indexSymbols`). Such an item has one link, which contains it.
 *
 * They wait in a file: whole or not there, named by everything they rest on,
 * so another version's, project's or source's is not found, and readable by
 * the user alone. It holds ids, names, conditions and reasons, as the store
 * does, and the paths of the dependencies' files. The pass that follows
 * removes it, the next index that of a run that was stopped between the two.
 * A run beside this one can take it away, never change it; the pass then
 * decides again itself.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { contentHash } from "../../identity.js";
import type {
  AddedLink,
  ContextFile,
  GraphFile,
  Json,
  LinkResolution,
} from "../../types.js";
import {
  readsHold,
  type DependencyReads,
  type DependencySources,
} from "./dependency-source.js";

/** What the resolver tells the analysis beside its decisions, by id. */
export interface Remarks {
  /** Why a link stays open. */
  unknown: Map<
    string,
    {
      targets?: string[];
      targetCount?: number;
      reason: string;
      files?: string[] | undefined;
      attributes?: string[] | undefined;
    }
  >;
  /** The opaque attributes a symbol is under. */
  presence: Map<string, string[]>;
  /** The conditions of a symbol or link, its places' included. */
  conditions: Map<string, string[]>;
  notes: Map<string, Record<string, Json>>;
  /** Links decided on the macro scope assumption. */
  assumedScope: Map<string, true>;
  /** Design B: every symbol's module-chain conditions (`test` included). */
  moduleChain: Map<string, string[]>;
}
export const noRemarks = (): Remarks => ({
  unknown: new Map(),
  presence: new Map(),
  conditions: new Map(),
  notes: new Map(),
  assumedScope: new Map(),
  moduleChain: new Map(),
});
export interface Decisions {
  resolutions: LinkResolution[];
  derived: AddedLink[];
}

const PREFIX = "decisions-";
/** Where decisions that rest on exactly this wait. */
export function decisionsPath(
  folder: string,
  version: string,
  projectId: string,
  files: readonly GraphFile[],
  contexts: readonly Pick<ContextFile, "path" | "status" | "text">[],
  sources: DependencySources,
): string {
  const key = contentHash(
    JSON.stringify([
      version,
      projectId,
      files.map(({ path, hash, result }) => [path, hash, result.status]),
      contexts.map(({ path, status, text }) => [path, status, text]),
      {
        ...sources,
        links: Object.entries(sources.links).map(([k, v]) => [k, ...v]),
      },
    ]),
  );
  return join(folder, `${PREFIX}${key}.jsonl`);
}

/** Removes a project's kept decisions, those of a run that ended early too. */
export function dropDecisions(folder: string): void {
  try {
    for (const name of readdirSync(folder))
      if (name.startsWith(PREFIX)) rmSync(join(folder, name), { force: true });
  } catch {
    /* none, or gone */
  }
}

const CHUNK = 1 << 20;
/** Writes them, a line each. Without them the next pass decides again. */
export function keepDecisions(
  path: string,
  { resolutions, derived }: Decisions,
  remarks: Remarks,
  reads: DependencyReads,
): void {
  const partial = `${path}.${randomUUID()}.partial`;
  dropDecisions(dirname(path));
  try {
    mkdirSync(dirname(path), { recursive: true });
    const file = openSync(partial, "w", 0o600);
    try {
      const digest = createHash("sha256");
      let text = "";
      const write = () => {
        digest.update(text);
        writeSync(file, text);
        text = "";
      };
      const line = (...parts: unknown[]) => {
        text += `${JSON.stringify(parts)}\n`;
        if (text.length >= CHUNK) write();
      };
      for (const read of reads) line("read", read);
      for (const decision of resolutions) line("decision", decision);
      for (const link of derived) line("link", link);
      for (const [name, entries] of Object.entries(remarks))
        for (const entry of entries as Map<string, unknown>) line(name, entry);
      write();
      line("end", digest.digest("hex"));
      writeSync(file, text);
    } finally {
      closeSync(file);
    }
    renameSync(partial, path);
  } catch {
    rmSync(partial, { force: true });
  }
}

function* linesOf(path: string): Generator<string> {
  const file = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    const decoder = new StringDecoder("utf8");
    let rest = "";
    for (;;) {
      const bytes = readSync(file, buffer);
      if (!bytes) return;
      const lines = (rest + decoder.write(buffer.subarray(0, bytes))).split(
        "\n",
      );
      rest = lines.pop()!;
      yield* lines;
    }
  } finally {
    closeSync(file);
  }
}

/**
 * The decisions kept at a path, with their remarks; undefined when there
 * are none, they are not as written, or a dependency's source has changed
 * since they were made.
 */
export function keptDecisions(
  path: string,
): (Decisions & { remarks: Remarks; reads: DependencyReads }) | undefined {
  const decisions: Decisions = { resolutions: [], derived: [] };
  const remarks = noRemarks();
  const reads: DependencyReads = new Map();
  const digest = createHash("sha256");
  try {
    for (const text of linesOf(path)) {
      const [name, value] = JSON.parse(text) as [string, never];
      if (name === "end")
        return value === digest.digest("hex") && readsHold(reads)
          ? { ...decisions, remarks, reads }
          : undefined;
      digest.update(`${text}\n`);
      if (name === "decision") decisions.resolutions.push(value);
      else if (name === "link") decisions.derived.push(value);
      else if (name === "read") reads.set(...(value as [string, string]));
      else
        (remarks[name as keyof Remarks] as Map<string, unknown>).set(
          ...(value as [string, unknown]),
        );
    }
  } catch {
    /* none, or not a whole one */
  }
  return undefined;
}
