// SPDX-License-Identifier: MIT
import { compareText } from "../shared/order.js";
import { architectureLimits } from "./limits.js";
import type { ArchitectureCapacity, ArchitectureDocument } from "./schema.js";
import {
  projectDocumentationPath,
  documentationDirectory,
} from "../shared/document-selection.js";
/** Said of every plan, whatever is in it. */
export const claimsNotice =
  "Retained architecture records are claims; importing them does not prove the claims or that code implements them.";
/** Said of a plan that has documents alone. */
export const noRecordsNotice =
  "Documents retained; no supported catalogue or structured planning records were found.";
const generated = new Set(["node_modules", "target", "dist"]);
export function excludedDirectory(name: string) {
  return name.startsWith(".") || generated.has(name);
}
export function textDocument(path: string) {
  return (
    !path.split("/").at(-1)!.startsWith(".") &&
    /\.(md|rst|json|txt|dot|svg|html|pym)$/i.test(path)
  );
}
/** Patterns are relative POSIX paths: literal files/directories, *, ** and ?. */
export interface DocumentSelection {
  include?: readonly string[];
  exclude?: readonly string[];
  file?: (path: string) => boolean;
  directory?: (path: string) => boolean;
  signal?: AbortSignal;
  /** Keep a file over the document limit as an attachment (path, size and
   * SHA-256, streamed) instead of refusing the import. */
  attachLarge?: boolean;
  /** Keep files matching these patterns as attachments whatever their size
   * or type (generated exports); excluded files stay out. */
  attach?: readonly string[];
}
/** A large file a folder import keeps by reference: its content stays in the
 * source folder, never in the design store, and is never parsed. */
export interface ImportAttachment {
  path: string;
  bytes: number;
  sha256: string;
}
export type SkipReason =
  | "unsupported-type"
  | "excluded"
  | "too-large"
  | "outside-selection"
  | "generated-private"
  | "symbolic-link"
  | "special-file";
export interface SkippedDocuments {
  total: number;
  pathLimit: number;
  counts: Partial<Record<SkipReason, number>>;
  paths: {
    path: string;
    reason: SkipReason;
    kind: "file" | "directory" | "entry";
  }[];
  truncated: number;
}
/** Directory skips count the directory itself; descendants are not inspected. */
export function skippedDocuments(): SkippedDocuments {
  return { total: 0, pathLimit: 100, counts: {}, paths: [], truncated: 0 };
}
export function recordSkipped(
  summary: SkippedDocuments,
  path: string,
  reason: SkipReason,
  kind: "file" | "directory" | "entry" = "file",
) {
  summary.total++;
  summary.counts[reason] = (summary.counts[reason] ?? 0) + 1;
  if (summary.paths.length < summary.pathLimit)
    summary.paths.push({ path, reason, kind });
  else summary.truncated++;
}
/** Excluded-path labels an import ledger lists; further exclusions are only counted. */
export const exclusionSample = 1000;
export interface ExclusionLedger {
  labels: Set<string>;
  /** Exclusion entries not listed (an entry may repeat a listed directory label). */
  omitted: number;
}
export function exclusionLedger(): ExclusionLedger {
  return { labels: new Set(), omitted: 0 };
}
export function recordExclusion(ledger: ExclusionLedger, label: string) {
  if (ledger.labels.has(label)) return;
  if (ledger.labels.size < exclusionSample) ledger.labels.add(label);
  else ledger.omitted++;
}
function compilePattern(pattern: string) {
  const normalized = pattern.replace(/^\.\//, "").replace(/\/$/, "");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.split("/").includes("..")
  )
    throw Error("Import patterns must be nonempty relative paths without '..'");
  let expression = "";
  for (let i = 0; i < normalized.length; i++) {
    const character = normalized[i]!;
    if (character === "*" && normalized[i + 1] === "*") {
      i++;
      if (normalized[i + 1] === "/") {
        expression += "(?:.*/)?";
        i++;
      } else expression += ".*";
    } else if (character === "*") expression += "[^/]*";
    else if (character === "?") expression += "[^/]";
    else expression += character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^(?:" + expression + ")(?:/.*)?$");
}

/** Compile and validate every pattern once per import, even if a file
 * matches the first one or a folder is empty. */
export function folderSelector(options: DocumentSelection) {
  const excluded = options.exclude?.map(compilePattern);
  const included = options.include?.map(compilePattern);
  const attached = options.attach?.map(compilePattern);
  return (
    path: string,
    defaultSelected = true,
  ): "document" | "attachment" | SkipReason => {
    if (excluded?.some((pattern) => pattern.test(path))) return "excluded";
    // Named attachments can be outside the text selection or of any type.
    if (attached?.some((pattern) => pattern.test(path))) return "attachment";
    if (!textDocument(path)) return "unsupported-type";
    const selected = included
      ? included.some((pattern) => pattern.test(path))
      : defaultSelected && options.file?.(path) !== false;
    return selected ? "document" : "outside-selection";
  };
}
/** Private/runtime paths vary by transport and never belong to imported content. */
function sourceExclusions(paths: readonly string[]) {
  return [...new Set(paths)]
    .filter(
      (path) =>
        !path.split("/").some((part) => part.startsWith(".")) &&
        !path.endsWith(" (generated/private directory)"),
    )
    .sort(compareText);
}

function checkDocumentCount(count: number) {
  if (count >= architectureLimits.maxDocuments)
    throw Error(
      "Select at most 4,095 documents. One more document records the import inventory.",
    );
}

/** Check selected text before reading it. Attachments stay in the source folder. */
export function checkFolderSelection(count: number, bytes: number) {
  if (bytes > architectureLimits.snapshotBytes)
    throw Error(
      "The selected documents exceed the 128 MiB import limit. Select fewer or smaller documents.",
    );
  checkDocumentCount(count);
}
export function checkAttachment(path: string, bytes: number, count: number) {
  if (bytes > architectureLimits.attachmentBytes)
    throw Error(
      `${path} is larger than the 1 GiB limit for an attachment; exclude it to import the rest.`,
    );
  if (count >= architectureLimits.maxDocuments)
    throw Error("Architecture import attachment limit exceeded");
}

export function folderInventory(
  entries: readonly { path: string; bytes: number }[],
  selection: "all-text" | "project-documents" = "all-text",
  options: DocumentSelection = {},
) {
  const select = folderSelector(options);
  const included: string[] = [],
    attachments: string[] = [],
    excluded = exclusionLedger();
  const skipped = skippedDocuments();
  let bytes = 0;
  for (const entry of [...entries].sort((a, b) =>
    compareText(a.path, b.path),
  )) {
    const parts = entry.path.split("/"),
      blocked = parts.slice(0, -1).findIndex(excludedDirectory);
    if (blocked >= 0) {
      recordSkipped(skipped, entry.path, "generated-private");
      recordExclusion(
        excluded,
        parts.slice(0, blocked + 1).join("/") +
          " (generated/private directory)",
      );
      continue;
    }
    const choice = select(
      entry.path,
      selection !== "project-documents" || projectDocumentationPath(entry.path),
    );
    if (
      choice === "attachment" ||
      (choice === "document" &&
        options.attachLarge &&
        entry.bytes > architectureLimits.documentBytes)
    ) {
      checkAttachment(entry.path, entry.bytes, attachments.length);
      attachments.push(entry.path);
      continue;
    }
    if (choice !== "document") {
      recordSkipped(skipped, entry.path, choice);
      // The saved ledger predates detailed reasons: preserve its scope-first
      // directory collapse and format label independently of the new report.
      const outsideFolder =
        options.include === undefined &&
        selection === "project-documents" &&
        parts.length > 1 &&
        !documentationDirectory(entry.path);
      recordExclusion(
        excluded,
        outsideFolder
          ? parts[0] + " (outside selected documentation scope)"
          : entry.path + " (outside text-document import formats)",
      );
      continue;
    }
    if (entry.bytes > architectureLimits.documentBytes) {
      recordSkipped(skipped, entry.path, "too-large");
      // Upload preflight remains fail-closed; callers can render its discovery summary.
      throw Object.assign(
        Error(entry.path + " exceeds the 16 MiB document limit"),
        { skipped },
      );
    }
    bytes += entry.bytes;
    included.push(entry.path);
  }
  checkFolderSelection(included.length, bytes);
  return {
    included,
    attachments,
    excluded: [...excluded.labels],
    excludedOmitted: excluded.omitted,
    bytes,
    skipped,
  };
}
/** First unused inventory name for an encoded source path without .json. */
export function availableInventoryPath(
  base: string,
  used: ReadonlySet<string>,
) {
  let path = base + ".json",
    suffix = 2;
  while (used.has(path)) path = `${base}-${suffix++}.json`;
  return path;
}
export function withImportInventory(
  documents: ArchitectureDocument[],
  source: string,
  excluded: readonly string[],
  sourceId: string = source,
  /** Exclusions beyond the listed sample (see `exclusionSample`). */
  excludedOmitted = 0,
  attachments: readonly ImportAttachment[] = [],
) {
  checkDocumentCount(documents.length);
  const used = new Set(documents.map((d) => d.path));
  const base = `.pymtheg-imports/${encodeURIComponent(sourceId)}`;
  if (base.length + 5 > 4096)
    throw Error("Source identifier is too long for an inventory path");
  const path = availableInventoryPath(base, used);
  return [
    ...documents,
    {
      path,
      text: JSON.stringify(
        {
          schema: "pymtheg.import/v1",
          source,
          included: documents.map((d) => d.path).sort(compareText),
          // Folder pickers may omit hidden paths. Runtime/generated state is not
          // documentation drift; the preview still exposes its full discovery list.
          excluded: sourceExclusions(excluded),
          ...(excludedOmitted ? { excludedOmitted } : {}),
          ...(attachments.length
            ? {
                attachments: [...attachments].sort((a, b) =>
                  compareText(a.path, b.path),
                ),
              }
            : {}),
        },
        null,
        2,
      ),
    },
  ];
}

/** A browser folder name cannot relocate a previously recorded project
 * location. A recorded machine path (from an import before locations were
 * kept relative) is not kept: the design text is committed to Git. */
export function preserveInventoryLocation(
  current: readonly ArchitectureDocument[],
  incoming: ArchitectureDocument[],
  sourceId: string,
) {
  const path = `.pymtheg-imports/${encodeURIComponent(sourceId)}.json`;
  const prior = current.find((d) => d.path === path),
    next = incoming.find((d) => d.path === path);
  if (!prior || !next) return incoming;
  try {
    const old: unknown = JSON.parse(prior.text),
      fresh: unknown = JSON.parse(next.text);
    const record = (v: unknown): v is Record<string, unknown> =>
      !!v && typeof v === "object" && !Array.isArray(v);
    if (
      !record(old) ||
      !record(fresh) ||
      old.schema !== "pymtheg.import/v1" ||
      fresh.schema !== old.schema ||
      typeof old.source !== "string" ||
      typeof fresh.source !== "string"
    )
      return incoming;
    const absolute = (path: string) =>
      path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
    const preserveSource = !absolute(fresh.source) && !absolute(old.source);
    const strings = (value: unknown): value is string[] =>
      Array.isArray(value) && value.every((entry) => typeof entry === "string");
    const normalizedFresh = {
      ...fresh,
      source: preserveSource ? old.source : fresh.source,
      ...(strings(fresh.excluded)
        ? { excluded: sourceExclusions(fresh.excluded) }
        : {}),
    };
    const normalizedOld = {
      ...old,
      ...(strings(old.excluded)
        ? { excluded: sourceExclusions(old.excluded) }
        : {}),
    };
    const text =
      JSON.stringify(normalizedFresh) === JSON.stringify(normalizedOld)
        ? prior.text
        : JSON.stringify(normalizedFresh, null, 2);
    return incoming.map((d) => (d.path === path ? { ...d, text } : d));
  } catch {
    /* Invalid inventory stays visible to the ordinary importer. */
  }
  return incoming;
}

/** Byte estimates in the CLI and Studio use the same units and signs. */
export function capacitySummary(capacity: ArchitectureCapacity) {
  const lines = (["live", "retained"] as const).map((key) => {
    const { used, limit, net, remaining } = capacity[key];
    const use =
      key === "live"
        ? `Live documents use ${used} of ${limit} bytes.`
        : `Retained history uses ${used} bytes. The disk has ${capacity.diskAvailableBytes} bytes available for growth.`;
    const change = `${use} Net change ${net > 0 ? "+" : ""}${net} bytes`;
    if (remaining >= 0) return `${change}, ${remaining} left.`;
    if (key === "retained" && capacity.blockedBy) return `${change}.`;
    return `${change}, ${-remaining} over the limit.`;
  });
  const { softBytes, hardBytes, retained, diskAvailableBytes } = capacity;
  const projected = retained.used + retained.net;
  const bytes = (n: number) => `${n} ${n === 1 ? "byte" : "bytes"}`;
  if (softBytes !== null)
    lines.push(
      `History soft limit ${bytes(softBytes)}. ${hardBytes === null ? "No hard limit configured." : `Hard limit ${bytes(hardBytes)}.`}`,
    );
  if (capacity.reclaimedBytes)
    lines.push(
      `The net change includes ${bytes(capacity.reclaimedBytes)} saved by lossless compression.`,
    );
  if (!capacity.blockedBy) {
    if (softBytes !== null && projected >= softBytes)
      lines.push(
        "History is at or above the soft limit. Saves try compression and keep all revisions.",
      );
    return lines;
  }

  const charge = {
    live: "live documents",
    checkpoint: "the document content and checkpoint",
    records: "the index records and their history",
  }[capacity.blockedBy];
  lines.push(`Import blocked. There is insufficient space for ${charge}.`);
  if (capacity.live.remaining < 0)
    lines.push("Reduce the size of the live documents and preview again.");
  // The retained budget uses the lower ceiling. Both can be exceeded.
  if (hardBytes !== null && projected > hardBytes)
    lines.push(
      `History would exceed the hard limit by ${bytes(projected - hardBytes)}. Reduce the import or raise history.hardBytes in .pymtheg/settings.json.`,
    );
  if (retained.net > diskAvailableBytes)
    lines.push(
      `Disk space is short by ${bytes(retained.net - diskAvailableBytes)}. Free up space on the project volume and preview again.`,
    );
  return lines;
}
