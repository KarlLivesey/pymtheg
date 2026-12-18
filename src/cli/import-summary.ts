// SPDX-License-Identifier: MIT
import { capacitySummary } from "../architecture/import-policy.js";
import type { ArchitectureCapacity } from "../architecture/schema.js";
import type {
  ImportAttachment,
  SkippedDocuments,
} from "../architecture/import-policy.js";
interface ImportSummary {
  committed: boolean;
  capacity?: ArchitectureCapacity | null;
  unchanged?: boolean;
  revision?: string;
  message?: string;
  changes: { added: string[]; changed: string[]; removed: string[] };
  conflicts?: { path: string; reason: string }[];
  warnings?: string[];
  skipped?: SkippedDocuments;
  attachments?: ImportAttachment[];
  newlyBrokenAuthoredLinks?: { name: string; target: string }[];
  /** The store and the shared design files on different revisions. */
  designFiles?: { message?: string | undefined };
  [key: string]: unknown;
}
/** Human import view; JSON remains available for full machine-readable detail. */
export function renderImportSummary(value: ImportSummary): string {
  const lines = [
    value.committed
      ? "Architecture import saved."
      : value.unchanged
        ? "Architecture already matches this source."
        : "Architecture import preview — no changes saved.",
  ];
  if (value.revision) lines.push("Revision: " + value.revision);
  if (value.capacity) lines.push(...capacitySummary(value.capacity));
  if (value.message) lines.push(value.message);
  if (value.designFiles)
    lines.push("Design files: " + value.designFiles.message);
  for (const [label, rows] of [
    ["Added", value.changes.added],
    ["Changed", value.changes.changed],
    ["Removed", value.changes.removed],
  ] as const) {
    lines.push(`${label}: ${rows.length}`);
    for (const path of rows.slice(0, 20)) lines.push("  " + path);
    if (rows.length > 20)
      lines.push(
        `  … ${rows.length - 20} more; use --format json for all paths.`,
      );
  }
  const attachments = value.attachments ?? [];
  if (attachments.length) {
    lines.push(
      `Attachments: ${attachments.length} files kept by path, size and SHA-256 (not stored or parsed):`,
    );
    for (const row of attachments.slice(0, 20))
      lines.push(`  ${row.path} — ${row.bytes} bytes, sha256 ${row.sha256}`);
    if (attachments.length > 20)
      lines.push(`  … ${attachments.length - 20} more; use --format json.`);
  }
  if (value.skipped) {
    const skipped = value.skipped;
    lines.push(
      `Skipped: ${skipped.total} entries (directory counts exclude uninspected descendants; path limit ${skipped.pathLimit}).`,
    );
    for (const [reason, count] of Object.entries(skipped.counts))
      lines.push(`  ${reason}: ${count}`);
    for (const row of skipped.paths)
      lines.push(`  ${row.path} — ${row.reason} (${row.kind})`);
    if (skipped.truncated)
      lines.push(`  … ${skipped.truncated} paths omitted.`);
  }
  for (const row of value.conflicts ?? [])
    lines.push(`Conflict: ${row.path} — ${row.reason}`);
  for (const row of value.newlyBrokenAuthoredLinks ?? [])
    lines.push(`Plan link needs repair: ${row.name} → ${row.target}`);
  for (const warning of value.warnings ?? []) lines.push("Notice: " + warning);
  if (value.conflicts?.length)
    lines.push(
      "Resolve each document conflict in Studio or supply --resolutions FILE.json.",
    );
  return lines.join("\n") + "\n";
}
