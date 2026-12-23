// SPDX-License-Identifier: MIT
/** Drift as a person or agent acts on it: each item names its records by
 * title and says what to do next, and `change` is the record edit that
 * would make the plan say what the code does (connect what is unplanned,
 * disconnect what is missing, connect the other way where the code runs
 * that way). It is offered, never applied: the user decides whether the
 * code or the plan is right. Unconfirmed items are not in it: the code
 * cannot tell yet. MCP and Studio present it (`plan-drift-view.ts`,
 * `server-code-graph.ts`). */
import type { PlanDrift } from "./plan-drift.js";

const bare = (id: string) => id.replace(/^plan:/, "");

export interface PlanChangeItem {
  item: string;
  connections?: { kind: string; to: string }[];
  disconnect?: { kind: string; to: string }[];
}

export function driftHints(drift: PlanDrift, titles: Record<string, string>) {
  const name = (id: string) =>
    titles[id] ? `${bare(id)} (${titles[id]})` : bare(id);
  const change = new Map<string, PlanChangeItem>();
  const add = (
    from: string,
    list: "connections" | "disconnect",
    kind: string,
    to: string,
  ) => {
    const key = bare(from);
    let entry = change.get(key);
    if (!entry) change.set(key, (entry = { item: key }));
    const listed = (entry[list] ??= []);
    if (!listed.some((c) => c.kind === kind && c.to === bare(to)))
      listed.push({ kind, to: bare(to) });
  };
  const unplanned = drift.unplanned.map((u) => {
    const kinds = u.kinds.length ? u.kinds : ["depends-on"];
    for (const kind of kinds) add(u.from, "connections", kind, u.to);
    const via = u.via
      .map((v) => `${v.from} ${v.kind} ${v.to} in ${v.path}`)
      .join("; ");
    return {
      ...u,
      next: `The code connects ${name(u.from)} to ${name(u.to)} (${via}) but the plan does not. If the design should say so, plan the connection (${kinds.join(", ")}; it is in the offered change); if not, change the code.`,
    };
  });
  const missing = drift.missing.map((m) => {
    add(m.from, "disconnect", m.kind, m.to);
    if (m.codeRunsOtherWay) add(m.to, "connections", m.kind, m.from);
    const planned = `Planned: ${name(m.from)} ${m.kind} ${name(m.to)}.`;
    return {
      ...m,
      next: m.codeRunsOtherWay
        ? `${planned} The code has it the other way (${bare(m.to)} ${m.kind} ${bare(m.from)}). If the code is right, fix the plan: disconnect this and connect the other way (in the offered change); otherwise change the code.`
        : m.codeKinds?.length
          ? `${planned} The code connects them only by ${m.codeKinds.join(", ")}. Plan the kind the code shows instead (disconnect this, in the offered change, then connect that kind), or build the planned connection.`
          : `${planned} Both records have code and no code connects them. Build the connection, or disconnect it from the plan if it is not wanted (in the offered change).`,
    };
  });
  const unconfirmed = drift.unconfirmed.map((u) => ({
    ...u,
    next: u.notByCode
      ? `Planned: ${name(u.from)} ${u.kind} ${name(u.to)}. No code connects them, and a dependency need not be a code connection, so the code neither confirms nor contradicts it. Keep it if the design needs it. Not in the offered change.`
      : u.byInterface
        ? `Planned: ${name(u.from)} ${u.kind} ${name(u.to)}. ${u.reason.charAt(0).toUpperCase() + u.reason.slice(1)}: which code runs is known only as it runs, so no index will confirm it. Look at that call and decide whether it meets the plan. Not in the offered change.`
        : `Planned: ${name(u.from)} ${u.kind} ${name(u.to)}. ${u.reason.charAt(0).toUpperCase() + u.reason.slice(1)} could be it, so the code neither confirms nor contradicts it. Read that code (its callers or callees); drift confirms it once the graph resolves the link. Not in the offered change.`,
  }));
  const partial =
    drift.unplannedTotal > drift.unplanned.length ||
    drift.missingTotal > drift.missing.length;
  return {
    unplanned,
    missing,
    unconfirmed,
    /** The record edit offered; empty when nothing can be offered. */
    change: [...change.values()],
    /** It covers only the listed items (the lists are paged). */
    partial,
  };
}
