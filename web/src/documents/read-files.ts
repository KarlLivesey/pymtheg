// SPDX-License-Identifier: MIT
// The files somebody chose, as what is sent: which of a folder are taken, their
// texts, and those that stay out by name.
import { architectureLimits } from "../../../src/architecture/limits";
import {
  folderInventory,
  withImportInventory,
} from "../../../src/architecture/import-policy";
import { importSourceSchema } from "../../../src/architecture/schema";
import { decodeUtf8 } from "../../../src/shared/text";
import type { z } from "zod";
import { object } from "../ArchitectureViewData";
import { importAttachments } from "../importAttachments";

export type Source = z.infer<typeof importSourceSchema>;
export const noPatterns = { include: "", exclude: "" };
/** Which files of a folder are taken, one path or pattern a line. */
function patternsOf(written: typeof noPatterns) {
  const lines = (text: string) =>
      text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    include = lines(written.include),
    exclude = lines(written.exclude);
  const patterns = {
    ...(include.length ? { include } : {}),
    ...(exclude.length ? { exclude } : {}),
  };
  if (
    !importSourceSchema
      .pick({ include: true, exclude: true })
      .safeParse(patterns).success
  )
    throw Error(
      "Use at most 1,000 patterns per field and 4,096 characters per pattern.",
    );
  return patterns;
}

async function bytesOf(file: File, signal: AbortSignal) {
  const reader = new FileReader();
  const stop = () => reader.abort();
  signal.addEventListener("abort", stop);
  try {
    await new Promise<void>((resolve) => {
      reader.onloadend = () => resolve();
      reader.readAsArrayBuffer(file);
    });
    signal.throwIfAborted();
    if (reader.error) throw reader.error;
    if (!(reader.result instanceof ArrayBuffer))
      throw Error("It could not be read.");
    return reader.result;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** A file that stays out, and why. */
export interface LeftOut {
  path: string;
  why: string;
}
const tooLarge = "larger than 16 MiB";

/** What was read of the files: sent as it is, however often one decides
 * anew. */
export interface Read {
  body: { bundle: unknown } | { documents: { path: string; text: string }[] };
  archive?: string;
  leftOut: LeftOut[];
  texts: Map<string, string>;
}

const schemaOf = (value: unknown) =>
  object(value) ? String(value.schema) : "";
const isBundle = (schema: string) =>
    /^pymtheg\.architecture-bundle\/v[1-3]$/.test(schema),
  isArchive = (schema: string) =>
    /^pymtheg\.architecture-history\/v[1-4]$/.test(schema);

/** What of a folder is taken, or why it cannot be. */
export function folderOf(
  files: File[],
  root: string,
  source: Source | undefined,
  patterns: typeof noPatterns,
) {
  if (!files.length) return undefined;
  try {
    if (
      !root ||
      files.some((file) => !file.webkitRelativePath.startsWith(root + "/"))
    )
      throw Error("Choose one folder, or choose the files themselves.");
    const all = files.map((file) => ({
      file,
      path: file.webkitRelativePath.slice(root.length + 1),
    }));
    const written = source ? {} : patternsOf(patterns);
    // Of one that is brought anew a large file is kept by its name; of a new
    // one it stays out.
    const leftOut = source
        ? []
        : all.filter(
            ({ file }) => file.size > architectureLimits.documentBytes,
          ),
      taken = source
        ? all
        : all.filter(
            ({ file }) => file.size <= architectureLimits.documentBytes,
          );
    const inventory = folderInventory(
        taken.map(({ file, path }) => ({ path, bytes: file.size })),
        source?.selection,
        {
          ...written,
          ...(source?.include ? { include: source.include } : {}),
          ...(source?.exclude ? { exclude: source.exclude } : {}),
          ...(source?.attach ? { attach: source.attach } : {}),
          attachLarge:
            source?.kind === "folder" &&
            source.selection !== "project-documents",
        },
      ),
      included = new Set(inventory.included),
      attached = new Set(inventory.attachments);
    return {
      root,
      patterns: written,
      inventory,
      leftOut: leftOut.map(({ path }) => ({ path, why: tooLarge })),
      selected: taken.filter(({ path }) => included.has(path)),
      attachments: taken.filter(({ path }) => attached.has(path)),
    };
  } catch (error) {
    return {
      trouble: error instanceof Error ? error.message : String(error),
    };
  }
}
export type Folder = NonNullable<ReturnType<typeof folderOf>>;

/** Reads the files; those that cannot be read stay out by name. */
export async function readFiles({
  files,
  isFolder,
  folder,
  source,
  sourceId,
  signal,
  onLarge,
}: {
  files: File[];
  isFolder: boolean;
  folder: Folder | undefined;
  source: Source | undefined;
  /** What the source is to be called where it is new. */
  sourceId: string;
  signal: AbortSignal;
  /** How far the large files of a folder are read. */
  onLarge: (percent: number) => void;
}): Promise<Read> {
  let chosen = files.map((file) => ({ file, path: file.name }));
  const leftOut: LeftOut[] = [];
  if (isFolder) {
    if (!folder || "trouble" in folder)
      throw Error(folder?.trouble ?? "Choose a folder first.");
    chosen = folder.selected;
    leftOut.push(...folder.leftOut);
  } else {
    // One alone may be an archive, which is larger.
    if (files.length > 1)
      chosen = chosen.filter(({ file, path }) => {
        const fits = file.size <= architectureLimits.documentBytes;
        if (!fits) leftOut.push({ path, why: tooLarge });
        return fits;
      });
    if (
      chosen.length > architectureLimits.maxDocuments ||
      chosen.reduce((n, { file }) => n + file.size, 0) >
        architectureLimits.uploadBytes
    )
      throw Error("Choose at most 4,096 files of 140 MiB together.");
  }
  const texts = new Map<string, string>();
  let documents: { path: string; text: string }[] = [];
  for (const { file, path, bytes } of await Promise.all(
    chosen.map(async (one) => ({
      ...one,
      bytes: await bytesOf(one.file, signal),
    })),
  )) {
    let text: string;
    try {
      text = decodeUtf8(bytes, file.name);
    } catch {
      leftOut.push({ path, why: "no text in UTF-8" });
      continue;
    }
    documents.push({ path, text });
    texts.set(path, text);
  }
  // What is not among the files counts as gone when they are renewed.
  if (source && leftOut.length)
    throw Error(
      `${leftOut[0]!.path} cannot be read: it is ${leftOut[0]!.why}. What came from ${source.label} stays as it is until it can be, or is no longer among the files.`,
    );
  if (folder && !("trouble" in folder)) {
    const attachments = await importAttachments(
      folder.attachments,
      signal,
      onLarge,
    );
    signal.throwIfAborted();
    if (!documents.length && !attachments.length && !source)
      return { body: { documents }, leftOut, texts };
    documents = withImportInventory(
      documents,
      folder.root,
      folder.inventory.excluded,
      source?.id ?? sourceId,
      folder.inventory.excludedOmitted,
      attachments,
    );
  } else if (
    documents.length === 1 &&
    documents[0]!.path.toLowerCase().endsWith(".json")
  )
    try {
      const json = documents[0]!.text.replace(/^\uFEFF/, "");
      const value: unknown = JSON.parse(json);
      if (isBundle(schemaOf(value)))
        return { body: { bundle: value }, leftOut, texts };
      if (isArchive(schemaOf(value)))
        return { body: { documents }, archive: json, leftOut, texts };
    } catch {
      /* A document can be JSON that is not valid. */
    }
  return { body: { documents }, leftOut, texts };
}
