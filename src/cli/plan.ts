// SPDX-License-Identifier: MIT
/** `pymtheg plan …`: plan versions. Formatting only; logic is in
 * src/architecture/plan-versions-store.ts and plan-drift.ts. */
import { useGraphRunner } from "../architecture/code-links.js";
import { planDrift } from "../architecture/plan-drift.js";
import {
  changePlanVersion,
  planItemDetail,
  planVersionStatus,
  planVersionsSchema,
  PlanVersionError,
  type PlanVersionChange,
  type PlanVersionStatus,
} from "../architecture/plan-versions-store.js";
import { runGraphInWorker } from "./graph-runner.js";
import type { PlanRecordInput } from "../architecture/plan-records.js";
import {
  planConnectionKinds,
  planKinds,
  type PlanConnectionKind,
  type PlanKind,
} from "../architecture/schema.js";

export const planUsage = `pymtheg plan SUBCOMMAND [--root DIRECTORY] [--json] [--no-sync]
  status [VERSION]                       the open (or named) version: progress and items
  item RECORD                            one record's note, connections, code links and versions
  drift                                  code connections the plan lacks, and planned ones the code lacks
  start ID [--title TEXT] [--note TEXT]  open a version
  add RECORD... [--group NAME]           plan records into the open version
  add RECORD [--group NAME] [--title TEXT] [--kind KIND] [--note TEXT]
      [--acceptance TEXT] [--owner NAME] [--parent RECORD|none]
      [--path PATH] [--symbol NAME] [--signature TEXT]
      [--connect KIND:RECORD]... [--disconnect KIND:RECORD]...
                                         create or change one record and plan it;
                                         --path, --symbol and --signature replace its location
  drop|carry|replan RECORD [--reason TEXT]
  finish NEXT_ID [--title TEXT] [--note TEXT]
                                         exit 1 while items are neither built, dropped nor carried
`;
const usage = (message: string) =>
  new PlanVersionError("invalid-input", message);

const recordOptions = [
  "--kind",
  "--acceptance",
  "--owner",
  "--parent",
  "--path",
  "--symbol",
  "--signature",
];
const listOptions = ["--connect", "--disconnect"];

/** `plan add` options that write the record itself. */
function recordFields(
  values: Map<string, string>,
  lists: Map<string, string[]>,
): Omit<PlanRecordInput, "item"> {
  const kind = values.get("--kind");
  if (kind !== undefined && !planKinds.includes(kind as PlanKind))
    throw usage(`--kind must be one of: ${planKinds.join(", ")}`);
  const connections = (option: string) =>
    lists.get(option)?.map((value) => {
      const at = value.indexOf(":");
      const [kindText, to] = [value.slice(0, at), value.slice(at + 1)];
      if (!to || !planConnectionKinds.includes(kindText as PlanConnectionKind))
        throw usage(
          `${option} takes KIND:RECORD, KIND one of: ${planConnectionKinds.join(", ")}`,
        );
      return { kind: kindText as PlanConnectionKind, to };
    });
  const location = {
    ...(values.has("--path") ? { path: values.get("--path")! } : {}),
    ...(values.has("--symbol") ? { symbol: values.get("--symbol")! } : {}),
    ...(values.has("--signature")
      ? { signature: values.get("--signature")! }
      : {}),
  };
  const parent = values.get("--parent");
  const fields: Omit<PlanRecordInput, "item"> = {
    title: values.get("--title"),
    kind: kind as PlanKind | undefined,
    note: values.get("--note"),
    acceptance: values.get("--acceptance"),
    owner: values.get("--owner"),
    parent: parent === "none" ? null : parent,
    location: Object.keys(location).length ? location : undefined,
    connections: connections("--connect"),
    disconnect: connections("--disconnect"),
  };
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined),
  );
}

function statusText(s: PlanVersionStatus): string[] {
  const v = s.version;
  if (!v) return ["No plan version yet. Start one with: plan start v1"];
  const p = v.progress;
  const lines = [
    `Version ${v.id}${v.title ? ` "${v.title}"` : ""} (${v.status}): ${p.built} of ${p.total} built, ${p.dropped} dropped, ${p.carried} carried, ${p.planned + p.unverified} to build`,
  ];
  for (const g of v.groups)
    if (g.group)
      lines.push(
        `  group ${g.group}: ${g.progress.built}/${g.progress.total} built`,
      );
  for (const i of v.items)
    lines.push(
      `  ${i.state.toUpperCase().padEnd(10)} ${i.item} ${i.title}${i.group ? ` [${i.group}]` : ""}${i.reason ? ` (${i.reason})` : ""}` +
        i.links
          .map((l) => `\n    -> ${l.identity} ${l.path} (${l.state})`)
          .join(""),
    );
  if (v.missingCodeTotal) {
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

export async function planCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  const sub = args[0] ?? "";
  useGraphRunner((request, own) =>
    runGraphInWorker(request, { signal: own ?? signal }),
  );
  try {
    const positional: string[] = [];
    const values = new Map<string, string>();
    const lists = new Map<string, string[]>();
    const valueOptions = [
      "--root",
      "--title",
      "--note",
      "--group",
      "--reason",
      ...recordOptions,
    ];
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--json" || arg === "--no-sync") continue;
      if (listOptions.includes(arg)) {
        if (args[i + 1] === undefined) throw usage("Missing " + arg);
        lists.set(arg, [...(lists.get(arg) ?? []), args[++i]!]);
      } else if (valueOptions.includes(arg)) {
        if (values.has(arg) || args[i + 1] === undefined)
          throw usage("Missing or duplicate " + arg);
        values.set(arg, args[++i]!);
      } else if (arg.startsWith("--"))
        throw usage("Unknown plan option " + arg);
      else positional.push(arg);
    }
    const common = {
      ...(values.has("--root") ? { root: values.get("--root")! } : {}),
      noSync: args.includes("--no-sync"),
      signal,
    };
    const text = (name: string) =>
      values.has(name) ? { [name.slice(2)]: values.get(name)! } : {};
    const one = (what: string) => {
      if (positional.length !== 1) throw usage(`plan ${sub} takes ${what}`);
      return positional[0]!;
    };
    let data: object;
    let lines: string[];
    if (sub === "status") {
      if (positional.length > 1) throw usage("plan status takes [VERSION]");
      const s = await planVersionStatus({
        ...common,
        ...(positional[0] ? { version: positional[0] } : {}),
      });
      data = s;
      lines = statusText(s);
    } else if (sub === "item") {
      const d = await planItemDetail({ ...common, item: one("RECORD") });
      data = d;
      lines = [
        `${d.record} ${d.kind} "${d.title}"`,
        ...(d.note ? [`  note: ${d.note}`] : []),
        ...(d.acceptance ? [`  acceptance: ${d.acceptance}`] : []),
        `  owner: ${d.owner} · status: ${d.status}`,
        ...(d.location
          ? [
              `  planned at: ${[d.location.path, d.location.symbol, d.location.signature].filter(Boolean).join(" · ")}`,
            ]
          : []),
        ...d.connections.map(
          (c) =>
            `  ${c.direction === "out" ? "->" : "<-"} ${c.kind} ${c.target}`,
        ),
        ...d.code.map((c) => `  code: ${c.identity} ${c.path} (${c.state})`),
        ...d.versions.map(
          (v) =>
            `  ${v.version} (${v.status}): ${v.state}${v.reason ? ` (${v.reason})` : ""}`,
        ),
      ];
    } else if (sub === "drift") {
      if (positional.length) throw usage("plan drift takes no arguments");
      const d = await planDrift(common);
      data = d;
      lines = [
        `${d.compared} planned connection(s) between built records compared.`,
        ...d.unplanned.map(
          (u) =>
            `UNPLANNED   ${u.from} - ${u.to} (${u.via.map((v) => `${v.from} ${v.kind} ${v.to}`).join("; ")})`,
        ),
        ...d.missing.map(
          (m) =>
            `MISSING     ${m.from} ${m.kind} ${m.to}${m.codeKinds ? ` (the code shows: ${m.codeKinds.join(", ") || "other links"})` : ""}`,
        ),
        ...d.unconfirmed.map(
          (m) => `UNCONFIRMED ${m.from} ${m.kind} ${m.to}: ${m.reason}`,
        ),
      ];
    } else {
      let change: PlanVersionChange;
      if (sub === "start")
        change = {
          action: "start",
          id: one("ID"),
          ...text("--title"),
          ...text("--note"),
        };
      else if (sub === "add") {
        if (!positional.length) throw usage("plan add takes RECORD...");
        const record = recordFields(values, lists);
        if (Object.keys(record).length && positional.length !== 1)
          throw usage("Record options change one record: plan add RECORD");
        change = {
          action: "plan",
          items: positional.map((item) => ({
            item,
            group: values.get("--group"),
            ...record,
          })),
        };
      } else if (sub === "drop" || sub === "carry" || sub === "replan")
        change = { action: sub, item: one("RECORD"), ...text("--reason") };
      else if (sub === "finish")
        change = {
          action: "finish",
          next: { id: one("NEXT_ID"), ...text("--title"), ...text("--note") },
        };
      else throw usage(`Unknown plan subcommand "${sub}".\n${planUsage}`);
      const s = await changePlanVersion({ ...common, ...change });
      data = s;
      lines = [
        s.checkpoint
          ? `Saved; plan checkpoint ${s.checkpoint.slice(0, 12)}.`
          : "Saved.",
        ...statusText(s),
      ];
    }
    process.stdout.write(
      json
        ? JSON.stringify({ ...data, command: sub, exitCode: 0 }) + "\n"
        : lines.join("\n") + "\n",
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code =
      error instanceof PlanVersionError ||
      typeof (error as { code?: unknown })?.code === "string"
        ? String((error as { code: string }).code)
        : "error";
    const exitCode = signal.aborted ? 130 : code === "unfinished-items" ? 1 : 3;
    if (json)
      process.stdout.write(
        JSON.stringify({
          schema: planVersionsSchema,
          command: sub || null,
          status: "error",
          exitCode,
          error: {
            code,
            message,
            ...(error instanceof PlanVersionError && error.items.length
              ? { items: error.items }
              : {}),
          },
        }) + "\n",
      );
    else process.stderr.write(`Plan error [${code}]: ${message}\n`);
    return exitCode;
  }
}
