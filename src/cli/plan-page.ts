// SPDX-License-Identifier: MIT
import { PlanVersionError } from "../architecture/plan-versions.js";
import { identity } from "../shared/identity.js";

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

export function pageOptions(values: Map<string, string>) {
  const offset = pageNumber(values, "--offset", 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = pageNumber(values, "--limit", 100, 1, 1000);
  return { offset, limit };
}

export function pageText(
  args: string[],
  {
    offset,
    limit,
    count,
    total,
    nextOffset,
    snapshot,
  }: {
    offset: number;
    limit: number;
    count: number;
    total: number;
    nextOffset: number | null;
    snapshot: string;
  },
) {
  const range = count ? `${offset + 1}–${offset + count}` : "0";
  const lines = [`Showing ${range} of ${total} items.`];
  if (nextOffset !== null) {
    const next = [
      identity.cli,
      "plan",
      ...args,
      "--limit",
      String(limit),
      "--offset",
      String(nextOffset),
      "--snapshot",
      snapshot,
    ];
    lines.push("Next page: " + next.map(quote).join(" "));
  }
  return lines;
}
