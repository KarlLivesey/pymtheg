// SPDX-License-Identifier: MIT
import {
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readSync,
  writeFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { userCacheDirectory } from "../project/local-trust.js";
import { join } from "node:path";
import { checkPlanPage } from "../architecture/plan-versions.js";
import { identity } from "../shared/identity.js";
import {
  PlanVersionError,
  planVersionStatus,
  type PlanVersionStatusInput,
  type PlanVersionItem,
  type PlanVersionStatus,
} from "../architecture/plan-versions-store.js";

function itemText(i: PlanVersionItem) {
  return (
    `  ${i.state.toUpperCase().padEnd(10)} ${i.item} ${i.title}${i.group ? ` [${i.group}]` : ""}${i.reason ? ` (${i.reason})` : ""}${i.unchangedSincePlanned ? " (linked code unchanged since planned: built once it changes)" : ""}` +
    i.links
      .map((l) => `\n    -> ${l.identity} ${l.path} (${l.state})`)
      .join("") +
    (i.missingParts?.length
      ? `\n    waits on parts: ${i.missingParts.map((p) => `${p.item} (${p.state})`).join(", ")}${(i.missingPartsTotal ?? 0) > i.missingParts.length ? `, … (${i.missingPartsTotal})` : ""}`
      : i.requires && i.state === "planned"
        ? "\n    requires parts, and has no live part to build it"
        : "") +
    (i.proposal?.status === "proposed"
      ? `\n    proposed link: ${i.proposal.symbol.kind} ${i.proposal.symbol.identity} ${i.proposal.symbol.path}${i.proposal.symbol.line === null ? "" : ":" + i.proposal.symbol.line} (accept: pymtheg link add ${i.item} ${i.proposal.symbol.graphId})`
      : i.proposal
        ? `\n    ${i.proposal.status === "present" ? "planned location present" : "no link proposed"}: ${i.proposal.reason}`
        : "")
  );
}

function statusHeading(s: PlanVersionStatus): string[] {
  const v = s.version;
  if (!v) return ["No plan version yet. Start one with: plan start v1"];
  const p = v.progress;
  const lines = [
    `Version ${v.id}${v.title ? ` "${v.title}"` : ""} (${v.status}): ${p.built} of ${p.total} built, ${p.accepted} accepted, ${p.dropped} dropped, ${p.carried} carried, ${p.planned + p.unverified} to build${p.disabled ? `, ${p.disabled} optional disabled` : ""}`,
  ];
  for (const g of v.groups)
    if (g.group)
      lines.push(
        `  group ${g.group}: ${g.progress.built}/${g.progress.total} built${g.progress.accepted ? `, ${g.progress.accepted} accepted` : ""}`,
      );
  return lines;
}

function statusNotes(s: PlanVersionStatus): string[] {
  const lines: string[] = [];
  const v = s.version;
  if (v?.missingCodeTotal) {
    lines.push(`Planned code no longer there (${v.missingCodeTotal}):`);
    for (const m of v.missingCode)
      lines.push(
        `  MISSING    ${m.item} ${m.title}` +
          m.links.map((l) => `\n    -> ${l.identity} ${l.path}`).join(""),
      );
    if (v.missingCodeTotal > v.missingCode.length)
      lines.push(`  … ${v.missingCodeTotal - v.missingCode.length} more`);
  }
  if (s.graph?.staleFiles.length)
    lines.push(
      `Stale files (graph not synced): ${s.graph.staleFiles.join(", ")}`,
    );
  return lines;
}

export function statusText(s: PlanVersionStatus): string[] {
  return [
    ...statusHeading(s),
    ...(s.version?.items.map(itemText) ?? []),
    ...statusNotes(s),
  ];
}

function pageNumber(
  values: Map<string, string>,
  flag: string,
  fallback: number,
  minimum: number,
  maximum: number,
) {
  const raw = values.get(flag);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(n) ||
    n < minimum ||
    n > maximum
  )
    throw new PlanVersionError(
      "invalid-input",
      `${flag} must be a whole number from ${minimum} to ${maximum}.`,
    );
  return n;
}

// Quote path and version arguments in a copyable shell command.
const quote = (arg: string) =>
  /^[a-zA-Z0-9_./:-]+$/.test(arg)
    ? arg
    : "'" + arg.replaceAll("'", "'\\''") + "'";

function report(
  status: PlanVersionStatus,
  offset: number,
  expected: string | undefined,
) {
  checkPlanPage(offset, expected, status.snapshot);
  const v = status.version;
  return {
    ...status,
    command: "status",
    exitCode: 0,
    version: v && { ...v, toBuildTruncated: v.toBuild.length < v.toBuildTotal },
  };
}

export async function printPlanStatus(
  input: PlanVersionStatusInput,
  values: Map<string, string>,
  all: boolean,
  json: boolean,
) {
  const expected = values.get("--snapshot");
  if (all && (values.has("--limit") || values.has("--offset")))
    throw new PlanVersionError(
      "invalid-input",
      "Use --all alone or select a page with --offset and --limit.",
    );
  const options = { ...input, includeSnapshot: true };
  if (all) return printAll(options, expected, json);
  const offset = pageNumber(values, "--offset", 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = pageNumber(values, "--limit", 100, 1, 1000);
  const status = await planVersionStatus({ ...options, offset, limit });
  const result = report(status, offset, expected);
  if (json) {
    process.stdout.write(JSON.stringify(result) + "\n");
    return;
  }
  const lines = statusText(status);
  const v = status.version;
  if (v) {
    const range = v.items.length
      ? `${offset + 1}–${offset + v.items.length}`
      : "0";
    lines.push(`Showing ${range} of ${v.itemsTotal} items.`);
    if (v.nextOffset !== null) {
      const next = [
        identity.cli,
        "plan",
        "status",
        ...(input.version ? [input.version] : []),
        ...(input.root ? ["--root", input.root] : []),
        ...(input.noSync ? ["--no-sync"] : []),
        ...(input.toBuildOnly ? ["--to-build"] : []),
        "--limit",
        String(limit),
        "--offset",
        String(v.nextOffset),
        "--snapshot",
        result.snapshot!,
      ];
      lines.push("Next page: " + next.map(quote).join(" "));
    }
  }
  process.stdout.write(lines.join("\n") + "\n");
}

/** One synchronous read transaction judges every row once. Spool its rows
 * privately until the totals are known, then release the database before
 * waiting for stdout. Only a buffer of output is held in memory. */
async function printAll(
  input: PlanVersionStatusInput,
  expected: string | undefined,
  json: boolean,
) {
  // The system temporary folder may be RAM-backed.
  const cache = userCacheDirectory();
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(cache, "plan-status-"));
  const path = join(dir, "items");
  let fd: number | undefined;
  try {
    const file = openSync(path, "wx+", 0o600);
    fd = file;
    if (process.platform !== "win32") unlinkSync(path);
    let buffer = "",
      separator = "";
    const status = await planVersionStatus(input, (row) => {
      buffer += json ? separator + JSON.stringify(row) : itemText(row) + "\n";
      separator = ",";
      if (buffer.length >= 65536) {
        writeFileSync(file, buffer);
        buffer = "";
      }
    });
    if (buffer) writeFileSync(file, buffer);
    const result = report(status, 0, expected);
    if (!result.version) {
      process.stdout.write(
        (json ? JSON.stringify(result) : statusText(status).join("\n")) + "\n",
      );
      return;
    }
    // Keep the ordinary JSON shape, inserting the rows as version.items.
    const write = (part: string | Buffer) =>
      new Promise<void>((resolve) => {
        process.stdout.write(part, () => resolve());
      });
    if (json) {
      const outer = JSON.stringify({ ...result, version: undefined });
      const version = JSON.stringify({ ...result.version, items: undefined });
      await write(
        outer.slice(0, -1) +
          ',"version":' +
          version.slice(0, -1) +
          ',"items":[',
      );
    } else await write(statusHeading(status).join("\n") + "\n");
    const chunk = Buffer.allocUnsafe(65536);
    let position = 0;
    while (!process.stdout.destroyed) {
      const count = readSync(file, chunk, 0, chunk.length, position);
      if (!count) break;
      await write(chunk.subarray(0, count));
      position += count;
    }
    if (!process.stdout.destroyed) {
      if (json) await write("]}}\n");
      else for (const line of statusNotes(status)) await write(line + "\n");
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}
