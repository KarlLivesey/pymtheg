// SPDX-License-Identifier: MIT
import type { compactHistory } from "./history-maintenance.js";
import type { estimatePruning } from "./history-prune.js";
import type { historyStatus } from "./history-status.js";

export type HistoryStatus = Awaited<ReturnType<typeof historyStatus>>;

const bytes = (n: number) =>
  `${n.toLocaleString("en-GB")} ${n === 1 ? "byte" : "bytes"}`;

export function historyLimitMessage(used: number, hard: number) {
  return (
    `After compression, this save would bring retained history to ${bytes(used)}, ` +
    `${bytes(used - hard)} over the configured history hard limit of ${bytes(hard)}. ` +
    "Nothing was saved. Raise history.hardBytes in .pymtheg/settings.json or preview pruning with pymtheg history prune --keep N."
  );
}

function limit(name: string, value: number | null, retainedBytes: number) {
  if (value === null) return `No ${name.toLowerCase()} limit configured.`;
  const difference = value - retainedBytes;
  const balance =
    difference > 0
      ? `${bytes(difference)} left`
      : difference < 0
        ? `${bytes(-difference)} over`
        : "at limit";
  return `${name} limit: ${bytes(value)} (${balance}).`;
}

export function historyProjectionLines(
  result: Awaited<ReturnType<typeof compactHistory | typeof estimatePruning>>,
) {
  const lines: string[] = [];
  if ("keep" in result && result.boundary) {
    const { newestRemoved, oldestKept } = result.boundary;
    const name = ({ id, label }: typeof oldestKept) =>
      `${JSON.stringify(label)} (${id.slice(0, 12)})`;
    lines.push(
      `The newest revision to remove is ${name(newestRemoved)}.`,
      `The oldest revision to keep is ${name(oldestKept)}.`,
    );
  }
  if ("upgradePending" in result && result.upgradePending)
    return [
      "Back up before applying. The database upgrade can also change the retained total.",
    ];
  const { projection } = result;
  if (!projection) return lines;
  const action = "keep" in result ? "pruning" : "compression";
  const { retainedBytes, softBytes, hardBytes } = projection;
  return [
    ...lines,
    `After ${action}, history would use ${bytes(retainedBytes)}.`,
    limit("Soft", softBytes, retainedBytes),
    ...(hardBytes === null ? [] : [limit("Hard", hardBytes, retainedBytes)]),
  ];
}

export function historyStatusLines(result: HistoryStatus) {
  const { retainedBytes, softBytes, hardBytes } = result;
  const lines = [
    result.storageVersion === null
      ? "No local planning database."
      : `Retained history uses ${bytes(retainedBytes)} (storage format ${result.storageVersion}).`,
    limit("Soft", softBytes, retainedBytes),
    limit("Hard", hardBytes, retainedBytes),
    `SQLite can reuse ${bytes(result.reusableBytes)} inside the database.`,
    `The disk has ${bytes(result.diskAvailableBytes)} available for growth.`,
  ];
  if (result.upgradePending)
    lines.push(
      "Usage may change on upgrade. Back up the project before opening it for writing.",
    );
  if (softBytes !== null && retainedBytes >= softBytes)
    lines.push(
      "Saves try lossless compression at the soft limit. Preview savings with pymtheg history compact.",
    );
  if (hardBytes !== null && retainedBytes >= hardBytes)
    lines.push(
      "Saves over the hard limit after compression roll back. Raise history.hardBytes or preview pruning with pymtheg history prune --keep N.",
    );
  return lines;
}
