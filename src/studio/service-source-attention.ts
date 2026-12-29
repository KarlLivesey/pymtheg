// SPDX-License-Identifier: MIT
// Source attention for plans that link source components: captures the linked
// files in bounded batches and reports planning issues against them, keeping
// each scope's findings when another scope is unavailable.
import { relative, resolve, sep } from "node:path";
import { loadConfig } from "../project/config.js";
import { staleSourcesAsync } from "../language/project.js";
import { hash, json } from "../shared/identity.js";
import type { SourceCatalogue } from "../architecture/source-contracts.js";
import { checkedByteLimit, checkedFileLimit } from "../shared/source-limits.js";
import { sourcePlanningIssues } from "../architecture/source-work.js";
import { StudioError } from "./errors.js";
import type { SourceCatalogues } from "./service-source-catalogue.js";
import * as sourceCatalogues from "./service-source-catalogue.js";

/** The design files that something was judged by, each with the digest of the
 * text that was read; null where there was none. */
export type DesignsRead = Record<string, string | null>;
/** Says in short how these designs are: another once one of them is. */
export const designsMark = (read: DesignsRead) =>
  hash(json(Object.entries(read).sort(([a], [b]) => (a < b ? -1 : 1))));

/** The records connected with designs. */
export type SourcePlans = Parameters<typeof sourcePlanningIssues>[0];
/** What was captured to judge records by. */
export interface Captured {
  files: ReadonlySet<string>;
  /** Of their text. */
  text: number;
  /** Of what was captured of them. */
  bytes: number;
}
/** The most that is captured to judge records by. */
const attentionBytes = 32 * 1024 * 1024;
/** Whether all of it fits in one check, and in what is captured at most: else
 * what is said rests on how it was divided. */
export const hasRoom = ({ files, text, bytes }: Captured) =>
  files.size <= checkedFileLimit &&
  text <= checkedByteLimit &&
  bytes <= attentionBytes;

async function sourceAttentionCatalogue(
  sources: SourceCatalogues,
  plans: SourcePlans,
  signal: AbortSignal,
): Promise<{
  catalogue: SourceCatalogue | { unavailable: string };
  /** None where it has to be asked again, whatever they are then. */
  read?: DesignsRead;
  /** None where anything was not read whole: what is said then rests on what
   * else was read with it, or on what nobody watches. */
  captured?: Captured | undefined;
}> {
  const project = await sources.host.project();
  const files = [
    ...new Set(
      plans.flatMap((plan) =>
        plan.record.links
          .filter((link) => link.target.startsWith("source:"))
          .map((link) => link.target.slice(7, link.target.lastIndexOf("#"))),
      ),
    ),
  ].sort();
  const entries = new Map<string, SourceCatalogue["entries"][number]>();
  const dependencies = new Map<
    string,
    SourceCatalogue["dependencies"][number]
  >();
  const failures = new Map<string, string>(),
    missing = new Set<string>(),
    unstable = new Set<string>();
  const fileHashes = new Map<string, string>();
  const read: DesignsRead = {},
    absent = new Set<string>();
  const nameOf = (path: string) =>
    relative(sources.root, path).split(sep).join("/");
  const captured = new Map<string, number>();
  let retainedBytes = 0,
    followsLink = false;
  // A previously captured import can disappear without being a direct link.
  // Check its identity separately; failure to load a root is not evidence that
  // every recorded dependency is merely waiting for a syntax repair.
  const expectedFiles = new Set(
    plans.flatMap((plan) =>
      Object.keys(plan.record.sourceExpectations ?? {}).map((id) =>
        id.slice(7, id.lastIndexOf("#")),
      ),
    ),
  );
  const directFiles = new Set(files);
  for (const file of expectedFiles) {
    signal.throwIfAborted();
    if (directFiles.has(file)) continue;
    try {
      await sources.host.path(file);
    } catch (error) {
      if (error instanceof StudioError && error.status === 404)
        missing.add(file);
      else
        failures.set(
          file,
          error instanceof Error ? error.message : String(error),
        );
    }
  }
  const capture = async (batch: string[]): Promise<void> => {
    signal.throwIfAborted();
    const present: string[] = [];
    for (const file of batch) {
      try {
        await sources.host.path(file);
        present.push(file);
      } catch (error) {
        if (error instanceof StudioError && error.status === 404)
          missing.add(file);
        else
          failures.set(
            file,
            error instanceof Error ? error.message : String(error),
          );
      }
    }
    if (!present.length) return;
    try {
      const catalogue = await sourceCatalogues.capture(
        sources,
        signal,
        present[0],
        {
          project,
          additionalFiles: present.slice(1),
        },
      );
      const additions = catalogue.entries.filter(
        (entry) =>
          !entries.has(entry.id) ||
          entries.get(entry.id)!.sourceHash !== entry.sourceHash,
      );
      const newEdges = catalogue.dependencies
        .map((edge) => [json(edge), edge] as const)
        .filter(([key]) => !dependencies.has(key));
      const bytes =
        Buffer.byteLength(json(additions)) +
        newEdges.reduce((total, [key]) => total + Buffer.byteLength(key), 0);
      if (retainedBytes + bytes > attentionBytes) {
        for (const file of present)
          failures.set(
            file,
            "Source attention reached its 32 MiB evidence budget; narrow the selected plans.",
          );
        return;
      }
      retainedBytes += bytes;
      // Also those that declare nothing, and what an import did not find.
      for (const one of sources.files.get(catalogue.snapshotId) ?? []) {
        read[nameOf(one.file)] = one.hash;
        captured.set(nameOf(one.file), one.bytes);
        followsLink ||= one.followsLink;
      }
      for (const path of sources.absent.get(catalogue.snapshotId) ?? [])
        absent.add(nameOf(path));
      for (const entry of catalogue.entries) {
        if (
          fileHashes.has(entry.file) &&
          fileHashes.get(entry.file) !== entry.sourceHash
        )
          unstable.add(entry.file);
        fileHashes.set(entry.file, entry.sourceHash);
        entries.set(entry.id, entry);
      }
      for (const [key, edge] of newEdges) dependencies.set(key, edge);
      for (const file of catalogue.incompleteFiles)
        failures.set(file, "Source syntax is incomplete.");
      for (const diagnostic of catalogue.diagnostics)
        if (diagnostic.code !== "scope" && diagnostic.file !== ".")
          failures.set(diagnostic.file, diagnostic.message);
    } catch (error) {
      signal.throwIfAborted();
      if (present.length > 1) {
        const middle = Math.floor(present.length / 2);
        await capture(present.slice(0, middle));
        await capture(present.slice(middle));
      } else
        failures.set(
          present[0]!,
          error instanceof Error ? error.message : String(error),
        );
    }
  };
  for (let offset = 0; offset < files.length; offset += 32)
    await capture(files.slice(offset, offset + 32));
  for (const path of await staleSourcesAsync(
    [...fileHashes].map(([file, expected]) => ({
      file: resolve(sources.root, file),
      hash: expected,
    })),
    signal,
  ))
    unstable.add(relative(sources.root, path));
  if ((await loadConfig(sources.root)).hash !== project.configHash)
    return {
      catalogue: {
        unavailable:
          "Project configuration changed during source attention; retry the check.",
      },
    };
  for (const file of unstable)
    failures.set(file, "Source changed during this attention check; retry it.");
  const catalogue: SourceCatalogue = {
    schema: "pymtheg.source-contracts/v1",
    snapshotId: hash(
      json([...entries.values()].map((entry) => [entry.id, entry.snapshotId])),
    ),
    entries: [...entries.values()].map((entry) =>
      unstable.has(entry.file)
        ? { ...entry, modelStatus: "incomplete" }
        : entry,
    ),
    dependencies: [...dependencies.values()],
    missingFiles: [...missing],
    incompleteFiles: [...failures.keys()],
    diagnostics: [...failures].map(([file, message]) => ({
      file,
      code: "L003",
      message,
    })),
    meaning:
      "Source attention combines independently captured scopes. Each entry retains its snapshot; unavailable scopes do not erase other findings.",
  };
  // One that no capture has read is as the project had it before all of them:
  // changed since, it is read again.
  const before = new Map(project.files.map((file) => [file.path, file.hash]));
  for (const file of [...files, ...expectedFiles])
    read[file] ??= missing.has(file) ? null : (before.get(file) ?? "");
  for (const file of absent) read[file] ??= null;
  // Another while it was read: that is no way for it to be again.
  for (const file of unstable) read[file] = "unstable";
  // A symbolic link can lead elsewhere, and its file say what it said.
  const isSound =
    !failures.size &&
    !followsLink &&
    files.every((file) => captured.has(file) || missing.has(file));
  const all: Captured = {
    files: new Set(captured.keys()),
    text: [...captured.values()].reduce((sum, bytes) => sum + bytes, 0),
    bytes: retainedBytes,
  };
  return {
    catalogue,
    read,
    captured: isSound && hasRoom(all) ? all : undefined,
  };
}
export async function sourceAttention(
  sources: SourceCatalogues,
  plans: SourcePlans,
  signal: AbortSignal,
) {
  const { catalogue, read, captured } = await sourceAttentionCatalogue(
    sources,
    plans,
    signal,
  );
  return { issues: sourcePlanningIssues(plans, catalogue), read, captured };
}
