// SPDX-License-Identifier: MIT
import { isBuiltThere } from "../architecture/other-worktrees.js";
import {
  planBuildOrder,
  workKinds,
  type NextItem,
} from "../architecture/plan-next.js";
import {
  askedThere,
  elsewhereWords,
  unreadThere,
} from "../reporting/elsewhere-words.js";
import {
  checkPlanPage,
  PlanVersionError,
} from "../architecture/plan-versions.js";
import type { CodeLinkOptions } from "../architecture/code-links-types.js";
import { hashParts } from "../shared/identity.js";
import { pageOptions, pageText } from "./plan-page.js";

export const nextUsage = `  next [VERSION] [--ready|--waiting]     outstanding work in dependency order in the open version
      [--work KIND] [--owner NAME]       exact owner and suggested work (${workKinds.join(", ")})
      [--limit N] [--offset N] [--snapshot KEY]
                                         pages as for status, with waits across filters`;

/** Nothing holds it up but that it is built in another worktree. */
const isElsewhere = ({ waitsFor, waitsForThere, elsewhere = [] }: NextItem) =>
  !waitsFor.length && !waitsForThere && elsewhere.some(isBuiltThere);

export async function planNext(
  input: CodeLinkOptions,
  version: string | undefined,
  flags: Set<string>,
  values: Map<string, string>,
) {
  if (flags.has("--ready") && flags.has("--waiting"))
    throw new PlanVersionError(
      "invalid-input",
      "Choose either --ready or --waiting.",
    );
  const readiness = flags.has("--ready")
    ? "ready"
    : flags.has("--waiting")
      ? "waiting"
      : undefined;
  const work = workKinds.find((kind) => kind === values.get("--work"));
  if (values.has("--work") && !work)
    throw new PlanVersionError(
      "invalid-input",
      `--work must be one of: ${workKinds.join(", ")}`,
    );
  const owner = values.get("--owner");
  const { offset, limit } = pageOptions(values);
  const now = new Date();
  const { orderDigest, ...order } = await planBuildOrder({
    ...input,
    offset,
    limit,
    includeOrderDigest: true,
    withOthers: true,
    now,
    ...(readiness ? { readiness } : {}),
    ...(work ? { work } : {}),
    ...(owner ? { owner } : {}),
  });
  // Studio switches readiness within one order. CLI offsets belong to
  // the selected list, so the continuation must also pin that choice.
  const snapshot =
    readiness && orderDigest ? hashParts(orderDigest, readiness) : orderDigest;
  checkPlanPage(offset, values.get("--snapshot"), snapshot);
  if (version !== undefined && version !== order.version)
    throw new PlanVersionError(
      "version-changed",
      "That version is not open. Use plan status for its history or plan next without a version for current work.",
    );

  const data = { ...order, snapshot };
  if (!order.version)
    return {
      data,
      lines: ["No open version. Start one with: pymtheg plan start v1"],
    };
  const lines = [
    `Version ${order.version}: ${order.ready} of ${order.total} ${order.all ? "matching " : ""}items ready.`,
  ];
  if (order.all)
    lines.push(
      `Across the version: ${order.all.ready} of ${order.all.total} items ready.`,
    );
  if (order.cyclesTotal)
    lines.push(`Dependency cycles across the version: ${order.cyclesTotal}.`);
  for (const row of order.items) {
    lines.push(
      `  ${row.ready ? "READY    " : isElsewhere(row) ? "ELSEWHERE" : "WAITING  "} ${row.item} ${row.title} [${row.work}, ${row.owner}]${row.cycle ? " (in a cycle)" : ""}`,
    );
    for (const one of row.elsewhere ?? [])
      lines.push(`    ${elsewhereWords(one, now)}`);
    if (row.waitsForThere)
      lines.push(`    waits for ${askedThere(row.waitsForThere)}`);
    for (const wait of row.waitsFor)
      lines.push(
        `    waits for ${wait.item} ${wait.title} (${wait.because}${wait.outOfScope ? ", " + wait.outOfScope : ""})`,
      );
  }
  lines.push(...(order.heldThere?.unread ?? []).map(unreadThere));
  lines.push(
    ...pageText(
      [
        "next",
        order.version,
        ...(input.root ? ["--root", input.root] : []),
        ...(input.noSync ? ["--no-sync"] : []),
        ...(readiness ? ["--" + readiness] : []),
        ...(work ? ["--work", work] : []),
        ...(owner ? ["--owner", owner] : []),
      ],
      {
        offset,
        limit,
        count: order.items.length,
        total: order.total,
        nextOffset: order.nextOffset,
        snapshot: snapshot!,
      },
    ),
  );
  return { data, lines };
}
