// SPDX-License-Identifier: MIT
/** Guidance for the selected work, with waits from the entire version. */
import {
  checkPlanPage,
  PlanVersionError,
} from "../architecture/plan-versions.js";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { fitPlanPage, oversizedRead } from "./plan-response.js";
import type { PlanNext, WorkKind } from "../architecture/plan-next.js";

const instructions: Record<WorkKind, string> = {
  decide: "Review the decision and set status accepted with plan once agreed.",
  review: "Read item to review the record or resolve unverified links.",
  answer: "Review the question and the records that satisfy it.",
  design: "Review the design and plan its parts or the work that satisfies it.",
  evidence: "Supply evidence and check the work that supports it.",
  implement:
    "Implement the ready work and link its code with plan or requirement_links.",
};

export const answeredGuidance =
  "answered says what was answered about a decision that nobody has accepted yet: ask the person whether it holds, and never accept it yourself.";

function guidance(order: PlanNext, work?: WorkKind) {
  if (!order.version) return "No version is open. Start one with its items.";
  if (!(order.all ?? order).total)
    return "Nothing is left in this version. Use finish to start the next.";
  if (!order.total)
    return "No outstanding records match. Remove the filters to see the full version.";
  if (!order.ready && order.all?.ready)
    return "No matching record is ready. Inspect waitsFor and use next without work or owner filters to see ready work across the version.";
  const hint = order.ready
    ? work
      ? instructions[work]
      : "Start with ready rows. Follow work for each record. Accept agreed decisions with plan and link code for implementation work."
    : "No matching record is ready. Inspect waitsFor and restore excluded prerequisites or disconnect obsolete dependencies.";
  const there =
    order.elsewhere?.count || order.items.some(({ askedThere }) => askedThere)
      ? " A row with elsewhere looks built in another worktree of this machine: look at that branch first. If it has what is needed, merge it or say so to the person. Build it here only if it is not what is needed. askedThere names questions that were asked about it in another worktree and wait: read them before you decide the same thing yourself."
      : "";
  const answered = order.items.some(
    (row) => row.answered ?? row.waitsFor.some((wait) => wait.answered),
  )
    ? ` ${answeredGuidance}${order.items.some((row) => row.waitsFor.some((wait) => wait.answered)) ? " Of a record that is waited for, item says what was answered." : ""}`
    : "";
  return order.cyclesTotal
    ? hint +
        answered +
        there +
        " Check cycles across the version and change a connection or complete one member to break a cycle."
    : hint + answered + there;
}

export function nextView(
  { orderDigest: snapshot, ...order }: PlanNext,
  request: {
    version?: string | undefined;
    work?: WorkKind | undefined;
    owner?: string | undefined;
    offset: number;
    limit: number;
    snapshot?: string | undefined;
  },
  render: (body: Record<string, unknown>) => CallToolResult,
) {
  checkPlanPage(request.offset, request.snapshot, snapshot);
  if (request.version && request.version !== order.version)
    throw new PlanVersionError(
      "version-changed",
      "That version is not open. Read status for its history or use next without version for current work.",
    );
  return fitPlanPage(
    order.items,
    order.offset,
    order.total,
    (items, nextOffset) =>
      render({
        ...order,
        items,
        nextOffset,
        snapshot,
        nextPage:
          nextOffset === null
            ? null
            : {
                action: "next",
                version: order.version,
                work: request.work,
                owner: request.owner,
                limit: request.limit,
                offset: nextOffset,
                snapshot,
              },
        next: guidance(order, request.work),
      }),
    () =>
      oversizedRead(
        "next",
        order.items[0]
          ? {
              id: "plan:" + order.items[0].item,
              revision: order.revision,
            }
          : undefined,
      ),
  );
}
