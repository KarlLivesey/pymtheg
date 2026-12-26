// SPDX-License-Identifier: MIT
// Declaration authoring queries: project type search pages, imported source
// validation and declaration previews with their type imports.
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ProjectIR } from "../semantic/core.js";
import { hash } from "../shared/identity.js";
import { loadConfig } from "../project/config.js";
import { queryDeclarationTypes } from "./declaration-type-runner.js";
import {
  declarationTypeQuerySchema,
  type DeclarationTypeInventory,
} from "./declaration-type-protocol.js";
import { declarationTypePage } from "./declaration-type-inventory.js";
import { declarationTypeSelectionsSchema } from "../editing/declaration-data.js";
import {
  previewDeclarationImports,
  normalizeDeclarationSymbols,
  DeclarationImportConflict,
} from "./declaration-imports.js";
import { StudioError } from "./errors.js";
import type { StudioFile } from "./protocol.js";

/** What the queries borrow from the Studio service that owns them. */
export interface DeclarationQueryHost {
  isClosed(): boolean;
  path(name: string, allowNew: boolean | "buffer"): Promise<string>;
  sourceFile(name: string, signal: AbortSignal): Promise<StudioFile>;
  inventory(signal: AbortSignal): Promise<{
    files: StudioFile[];
    warnings: string[];
    complete: boolean;
  }>;
  /** Registers a cancellable query so closing Studio aborts and awaits it. */
  track<T>(abort: AbortController, done: Promise<T>): Promise<T>;
}
export interface DeclarationQueries {
  readonly root: string;
  readonly host: DeclarationQueryHost;
  readonly inventories: Map<
    string,
    { base: string; directory: string; value: DeclarationTypeInventory }
  >;
}
export function createDeclarationQueries(
  root: string,
  host: DeclarationQueryHost,
): DeclarationQueries {
  return {
    root,
    host,
    inventories: new Map<
      string,
      { base: string; directory: string; value: DeclarationTypeInventory }
    >(),
  };
}
export async function typesForModel(
  queries: DeclarationQueries,
  ir: ProjectIR,
  buffers: Record<string, string>,
  raw: unknown,
  signal: AbortSignal,
) {
  const query = declarationTypeQuerySchema.parse(raw);
  if (query.inventoryId) {
    const prior = queries.inventories.get(query.inventoryId);
    if (!prior || prior.base !== ir.snapshot.id)
      throw new StudioError(
        409,
        "The project type list expired or belongs to an older check. Refresh it; your selections are retained.",
      );
    return {
      ...declarationTypePage(prior.value, query),
      directory: prior.directory,
    };
  }
  if (query.offset)
    throw new StudioError(400, "Continue type pages with their inventoryId.");
  const directory = relative(
    queries.root,
    resolve(queries.root, query.directory),
  )
    .split(sep)
    .join("/");
  if (
    directory === ".." ||
    directory.startsWith("../") ||
    isAbsolute(directory)
  )
    throw new StudioError(400, "Search a directory inside this project.");
  if (!query.refresh) {
    const cached = [...queries.inventories.values()]
      .reverse()
      .find(
        (item) =>
          item.base === ir.snapshot.id && item.directory === (directory || "."),
      );
    if (cached)
      return {
        ...declarationTypePage(cached.value, query),
        directory: cached.directory,
      };
  }
  const abort = new AbortController(),
    combined = AbortSignal.any([signal, abort.signal]);
  const done = (async () => {
    combined.throwIfAborted();
    if (queries.host.isClosed())
      throw new StudioError(503, "Studio is closing");
    const inventory = await queries.host.inventory(combined);
    const files = new Map(
      inventory.files.map((file) => [
        file.path,
        {
          file: file.path,
          ...(file.loaded === false ? {} : { text: file.text }),
        },
      ]),
    );
    for (const [file, text] of Object.entries({
      ...buffers,
      ...Object.fromEntries(ir.snapshot.sources.map((s) => [s.file, s.text])),
    })) {
      const path = relative(queries.root, file).split(sep).join("/");
      if (path === ".." || path.startsWith("../") || isAbsolute(path))
        throw new StudioError(400, "Type source is outside this project.");
      files.set(path, { file: path, text });
    }
    const inputs = [...files.values()].filter(
      (item) => !directory || item.file.startsWith(directory + "/"),
    );
    const value = await queryDeclarationTypes(
      queries.root,
      inputs,
      inventory.complete ? [] : inventory.warnings,
      combined,
    );
    combined.throwIfAborted();
    queries.inventories.set(value.id, {
      base: ir.snapshot.id,
      directory: directory || ".",
      value,
    });
    while (queries.inventories.size > 3)
      queries.inventories.delete(queries.inventories.keys().next().value!);
    return {
      ...declarationTypePage(value, query),
      directory: directory || ".",
    };
  })();
  return queries.host.track(abort, done);
}

export async function validateSources(
  queries: DeclarationQueries,
  value: unknown,
  rawBuffers: unknown,
  signal: AbortSignal,
) {
  const abort = new AbortController(),
    combined = AbortSignal.any([signal, abort.signal]);
  const done = (async () => {
    combined.throwIfAborted();
    if (queries.host.isClosed())
      throw new StudioError(503, "Studio is closing");
    if (!Array.isArray(value) || value.length > 2048)
      throw new StudioError(400, "Invalid imported source expectations.");
    const buffers =
      rawBuffers && typeof rawBuffers === "object" && !Array.isArray(rawBuffers)
        ? (rawBuffers as Record<string, unknown>)
        : {};
    let totalBytes = 0;
    const supplied = new Map<string, string>();
    for (const [name, text] of Object.entries(buffers)) {
      if (typeof text !== "string")
        throw new StudioError(400, "Source buffers must be text.");
      totalBytes += Buffer.byteLength(text);
      if (totalBytes > 8 * 1024 * 1024)
        throw new StudioError(413, "Source buffers exceed 8 MiB.");
      supplied.set(await queries.host.path(name, "buffer"), text);
    }
    const seen = new Set<string>();
    for (const item of value as unknown[]) {
      combined.throwIfAborted();
      const raw = item as { file?: unknown; hash?: unknown } | null;
      if (
        !raw ||
        typeof raw !== "object" ||
        typeof raw.file !== "string" ||
        typeof raw.hash !== "string" ||
        !/^[a-f0-9]{64}$/.test(raw.hash)
      )
        throw new StudioError(400, "Invalid imported source expectation.");
      const file = await queries.host.path(raw.file, "buffer");
      if (seen.has(file))
        throw new StudioError(400, "Each imported source must occur once.");
      seen.add(file);
      const text = supplied.get(file);
      const actual =
        text === undefined
          ? await queries.host.sourceFile(raw.file, combined)
          : { hash: hash(text), text };
      totalBytes += Buffer.byteLength(actual.text);
      if (totalBytes > 40 * 1024 * 1024)
        throw new StudioError(
          413,
          "Imported source validation exceeds its byte budget.",
        );
      if (actual.hash !== raw.hash)
        throw new StudioError(
          409,
          "An imported type source changed after this preview. Check the current source, refresh the type choices and preview again.",
        );
    }
    return { valid: true };
  })();
  return queries.host.track(abort, done);
}

export async function previewForModel(
  queries: DeclarationQueries,
  ir: ProjectIR,
  buffers: Record<string, string>,
  file: string,
  value: unknown,
  sourceHash: string,
  selections: unknown,
  signal: AbortSignal,
) {
  const path = await queries.host.path(file, true);
  const resolveSymbol = async (id: string) => {
    const split = id.lastIndexOf("#");
    if (split < 1 || !/^\w+$/.test(id.slice(split + 1)))
      throw new StudioError(
        400,
        "Choose a type by its file and symbol identity.",
      );
    return (
      (await queries.host.path(id.slice(0, split), "buffer")) + id.slice(split)
    );
  };
  const normalized = await normalizeDeclarationSymbols(value, resolveSymbol);
  const selected = [];
  for (const item of declarationTypeSelectionsSchema.parse(selections))
    selected.push({
      ...item,
      file: await queries.host.path(item.file, "buffer"),
      symbolId: await resolveSymbol(item.symbolId),
    });
  const abort = new AbortController(),
    combined = AbortSignal.any([signal, abort.signal]);
  combined.throwIfAborted();
  if (queries.host.isClosed()) throw new StudioError(503, "Studio is closing");
  const done = previewDeclarationImports({
    ir,
    root: queries.root,
    file: path,
    value: normalized,
    sourceHash,
    selections: selected,
    buffers,
    sourcePolicy: (await loadConfig(queries.root)).config.sources ?? {},
    signal: combined,
  });
  try {
    return await queries.host.track(abort, done);
  } catch (error) {
    throw new StudioError(
      error instanceof DeclarationImportConflict ? 409 : 400,
      error instanceof Error ? error.message : String(error),
    );
  }
}
