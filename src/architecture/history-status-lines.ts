// SPDX-License-Identifier: MIT
import type { historyStatus } from "./history-status.js";

export type HistoryStatus = Awaited<ReturnType<typeof historyStatus>>;

export function historyStatusLines(result: HistoryStatus) {
  const { retainedBytes, softBytes, hardBytes } = result;
  const bytes = (n: number) =>
    `${n.toLocaleString("en-GB")} ${n === 1 ? "byte" : "bytes"}`;
  function limit(name: string, value: number | null) {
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
  const lines = [
    result.storageVersion === null
      ? "No local planning database."
      : `Retained history uses ${bytes(retainedBytes)} (storage format ${result.storageVersion}).`,
    limit("Soft", softBytes),
    limit("Hard", hardBytes),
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
