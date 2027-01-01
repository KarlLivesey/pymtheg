// SPDX-License-Identifier: MIT
/** `pymtheg plan …`: plan versions. Formatting only; logic is in
 * src/architecture/plan-versions-store.ts and plan-drift.ts. */
import { designWaits, graphWaits } from "./waiting.js";
import { nextUsage, planNext } from "./plan-next.js";
import { printPlanStatus, statusText } from "./plan-status.js";
import { answeredWords } from "../shared/answered-words.js";
import { identity } from "../shared/identity.js";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { useGraphRunner } from "../architecture/code-links.js";
import { plannedItemSchema } from "../architecture/plan-item-input.js";
import { projectRoot } from "../architecture/code-links-store.js";
import { otherPlansLine } from "../architecture/other-plans.js";
import { ticketPatterns } from "../project/ticket-addresses.js";
import { ticketAddress } from "../shared/ticket-address.js";
import { keepDesign, keptAside } from "../architecture/design-load.js";
import { chosenIn } from "../architecture/design-question.js";
import { planDrift } from "../architecture/plan-drift.js";
import { removePlanRecord } from "../architecture/plan-remove.js";
import {
  checkpointPage,
  restoreCheckpoint,
} from "../architecture/plan-restore.js";
import {
  changePlanVersion,
  planItemDetail,
  planVersionsPage,
  planVersionsSchema,
  PlanVersionError,
  type PlanVersionChange,
  type PlanVersionStatus,
} from "../architecture/plan-versions-store.js";
import { runGraphInWorker } from "./graph-runner.js";
import { takenLines } from "./questions.js";
import { takeAnswers } from "../architecture/questions-change.js";
import { initialiseForCliWrite } from "./main-trust.js";
import { leftOpenAtFinish, leftOpenText } from "../architecture/plan-finish.js";
import type { PlanRecordInput } from "../architecture/plan-records.js";
import type { DocumentRecords } from "../architecture/plan-from-document.js";
import {
  planConnectionKinds,
  planItemSchema,
  planKinds,
  type PlanConnectionKind,
  type PlanKind,
} from "../architecture/schema.js";

export const planUsage = `pymtheg plan SUBCOMMAND [--root DIRECTORY] [--json] [--no-sync]
  status [VERSION] [--to-build]          progress and items, optionally only those still to build
      [--limit N] [--offset N] [--snapshot KEY]
                                         1–1000 items (default 100), offset starts at 0
                                         later pages require the first page’s snapshot
      [--all]                            stream all matching items in one read instead of paging
${nextUsage}
  versions                               every version, newest first, with its item count
  item RECORD|TICKET [VERSION]           one record's note, connections, code links and versions;
                                         VERSION reads the record as that version shaped it
  drift                                  code connections the plan lacks, and planned ones the code lacks
  start ID [--title TEXT] [--note TEXT] [--from-document PATH]
                                         open a version
  add RECORD... [--group NAME]           plan records into the open version
  add --from-document PATH               plan a design document's headings with an ID
                                         of their own (## R1 Title) as records R1…, each
                                         linked to its heading; again after an edit,
                                         only changed headings are written
  add RECORD [--group NAME] [--title TEXT] [--kind KIND] [--note TEXT]
      [--expected-hash HASH]             contentHash from plan item RECORD --json
      [--status STATUS] [--acceptance TEXT] [--owner NAME] [--parent RECORD|none]
      [--requires parts|none] [--path PATH] [--symbol NAME] [--signature TEXT]
      [--connect KIND:RECORD]... [--disconnect KIND:RECORD]...
      [--ticket NAME]... [--no-ticket NAME]...
                                         create or change one record and plan it;
                                         --path, --symbol and --signature replace its location;
                                         --status accepted settles a decision or risk;
                                         --requires parts: only all its live parts build it,
                                         not its own code links;
                                         --ticket names a ticket in your tracker
  add --file FILE                        plan several records in one step: a JSON list of
                                         {item, expectedHash?, group?, title?, kind?, note?, status?, acceptance?,
                                         owner?, parent?, requires?, location?, functionDesign?, connections?,
                                         disconnect?, tickets?, dropTickets?}
                                         (MCP plan_versions items); connections may name
                                         records the same file creates
  drop|carry|replan RECORD [--reason TEXT]
  disable|select RECORD [--reason TEXT]  switch an optional record off for this version
                                         (shown, not counted, never blocks finish), or on
  remove RECORD                          delete a record nothing depends on (no connections,
                                         parts, document references, code links or finished
                                         version); earlier revisions keep it
  checkpoints [--limit N]                saved checkpoints of the plan and documents, newest first
  restore CHECKPOINT                     make an earlier checkpoint current again (ID or a prefix
                                         of 8+ characters), saved as a new checkpoint; refused
                                         while a record it would delete has a code link or is
                                         planned in the open version; versions and links stay
  keep saved|files|both [ID...]               after a record was changed twice, here and in the
                                         files (a pull, an editor): which text goes on; for
                                         each its own: keep saved R1 R4 files D2;
                                         --whole: the whole design of that side, where
                                         the two do not go together
  keep left-out                          what choices did not keep and no checkpoint has:
                                         entries of versions and code links
  finish NEXT_ID [--title TEXT] [--note TEXT] [--rest carry|drop]
                                         exit 1 while items are neither built, accepted, dropped nor carried;
                                         --rest carries or drops every item left, in the same change
`;
/** What planning a document's headings did, in one line. */
function documentText(r: DocumentRecords) {
  const part = (label: string, ids: readonly string[]) =>
    ids.length ? [`${label} ${ids.join(", ")}`] : [];
  const parts = [
    ...part("created", r.created),
    ...part(
      "renamed",
      r.renamed.map((x) => `${x.from} to ${x.to}`),
    ),
    ...part("updated", r.updated),
    ...part("linked", r.linked),
    ...(r.unchanged.length ? [`${r.unchanged.length} unchanged`] : []),
    ...(r.skipped ? [`${r.skipped} heading(s) without an ID skipped`] : []),
    ...(r.removed.length
      ? [
          `heading gone for ${r.removed.map((x) => x.item).join(", ")} (records kept)`,
        ]
      : []),
  ];
  return (
    `From ${r.document}: ${parts.join("; ") || "no headings with an ID"}.` +
    (r.privateText ? `\nWarning: ${r.privateText}` : "")
  );
}
const usage = (message: string) =>
  new PlanVersionError("invalid-input", message);

const recordOptions = [
  "--kind",
  "--status",
  "--acceptance",
  "--owner",
  "--parent",
  "--requires",
  "--path",
  "--symbol",
  "--signature",
];
const listOptions = ["--connect", "--disconnect", "--ticket", "--no-ticket"];

/** `plan add` options that write the record itself. */
function recordFields(
  values: Map<string, string>,
  lists: Map<string, string[]>,
): Omit<PlanRecordInput, "item"> {
  const kind = values.get("--kind");
  if (kind !== undefined && !planKinds.includes(kind as PlanKind))
    throw usage(`--kind must be one of: ${planKinds.join(", ")}`);
  const statuses = planItemSchema.shape.status.options;
  const status = values.get("--status");
  if (status !== undefined && !statuses.includes(status as never))
    throw usage(`--status must be one of: ${statuses.join(", ")}`);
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
  const requires = values.get("--requires");
  if (requires !== undefined && requires !== "parts" && requires !== "none")
    throw usage("--requires takes parts or none");
  const fields: Omit<PlanRecordInput, "item"> = {
    title: values.get("--title"),
    kind: kind as PlanKind | undefined,
    status: status as PlanRecordInput["status"],
    note: values.get("--note"),
    acceptance: values.get("--acceptance"),
    owner: values.get("--owner"),
    parent: parent === "none" ? null : parent,
    requires: requires === "none" ? null : requires,
    location: Object.keys(location).length ? location : undefined,
    connections: connections("--connect"),
    disconnect: connections("--disconnect"),
    tickets: lists.get("--ticket"),
    dropTickets: lists.get("--no-ticket"),
  };
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined),
  );
}

/** `plan add --file`: the records to plan, as MCP's `plan` action takes them. */
async function fileItems(values: Map<string, string>) {
  if (values.has("--group"))
    throw usage("plan add --file: give each record its own group in the file");
  const path = values.get("--file")!;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw usage(
      (error as NodeJS.ErrnoException).code === "ENOENT"
        ? `${path} was not found. plan add --file takes a JSON file listing the items to plan.`
        : `${path} is not a readable JSON file: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const items = z.array(plannedItemSchema).min(1).safeParse(parsed);
  if (!items.success)
    throw usage(
      `${path} must be a list of records: ${items.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".") || "(list)"}: ${i.message}`)
        .join("; ")}`,
    );
  return items.data;
}

/** Where there is no plan, those of the repository are named. */
const plansBeside = (args: readonly string[]) => {
  const at = args.indexOf("--root");
  return projectRoot(at < 0 ? undefined : args[at + 1])
    .then((root) => otherPlansLine(root).replace(/^(?=.)/, "\n"))
    .catch(() => "");
};

/** The tickets of a record, with their addresses where there are some. */
async function ticketLines(root: string, tickets: readonly string[]) {
  const patterns = await ticketPatterns(root);
  return tickets.map((ticket) => {
    const found = ticketAddress(ticket, patterns);
    return `  ticket: ${ticket}${found ? ` ${found.address}${found.from === "project" ? " (address from the project)" : ""}` : ""}`;
  });
}

export async function planCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  const sub = args[0] ?? "";
  /** What a refusal to name an unknown record adds, for this command. */
  let unknownRecordHint = "";
  useGraphRunner((request, own) =>
    runGraphInWorker(request, {
      signal: own ?? signal,
      progress: graphWaits("plan"),
    }),
  );
  designWaits("plan", signal);
  try {
    const positional: string[] = [];
    const flags = new Set<string>();
    const values = new Map<string, string>();
    const lists = new Map<string, string[]>();
    const next = sub === "next";
    const valueOptions = next
      ? ["--root", "--limit", "--offset", "--snapshot", "--work", "--owner"]
      : [
          "--root",
          "--title",
          "--note",
          "--group",
          "--reason",
          "--file",
          "--from-document",
          "--limit",
          ...(sub === "add" ? ["--expected-hash"] : []),
          ...(sub === "status" ? ["--offset", "--snapshot"] : []),
          "--rest",
          ...recordOptions,
        ];
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]!;
      if (!next && (arg === "--json" || arg === "--no-sync")) continue;
      if (
        (sub === "status" && (arg === "--all" || arg === "--to-build")) ||
        (sub === "keep" && arg === "--whole") ||
        (next && ["--ready", "--waiting", "--json", "--no-sync"].includes(arg))
      ) {
        if (flags.has(arg)) throw usage("Duplicate " + arg);
        flags.add(arg);
      } else if (!next && listOptions.includes(arg)) {
        if (args[i + 1] === undefined) throw usage("Missing " + arg);
        lists.set(arg, [...(lists.get(arg) ?? []), args[++i]!]);
      } else if (valueOptions.includes(arg)) {
        const value = args[++i];
        if (
          values.has(arg) ||
          value === undefined ||
          (next && (!value || value.startsWith("--")))
        )
          throw usage("Missing or duplicate " + arg);
        values.set(arg, value);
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
      if (positional.length !== 1)
        throw usage(`Use: ${identity.cli} plan ${sub} ${what}`);
      return positional[0]!;
    };
    let data: object;
    let lines: string[];
    if (sub === "status") {
      if (positional.length > 1) throw usage("plan status takes [VERSION]");
      await printPlanStatus(
        {
          ...common,
          ...(positional[0] ? { version: positional[0] } : {}),
          toBuildOnly: flags.has("--to-build"),
        },
        values,
        flags.has("--all"),
        json,
      );
      return 0;
    } else if (next) {
      if (positional.length > 1) throw usage("plan next takes [VERSION]");
      ({ data, lines } = await planNext(common, positional[0], flags, values));
    } else if (sub === "item") {
      if (positional.length < 1 || positional.length > 2)
        throw usage("plan item takes RECORD [VERSION]");
      const d = await planItemDetail({
        ...common,
        item: positional[0]!,
        ...(positional[1] ? { version: positional[1] } : {}),
      });
      data = d;
      lines = [
        `${d.record} ${d.kind} "${d.title}"`,
        ...(d.note ? [`  note: ${d.note}`] : []),
        ...Object.entries(d.functionDesign ?? {}).map(
          ([field, value]) => `  ${field}: ${value}`,
        ),
        ...(d.acceptance ? [`  acceptance: ${d.acceptance}`] : []),
        ...(d.answeredBy
          ? [
              d.answeredBy.length
                ? `  answered by: ${d.answeredBy.join(", ")}`
                : "  open: nothing that satisfies it is accepted or built yet",
            ]
          : []),
        `  owner: ${d.owner} · status: ${d.status}`,
        ...(d.answered ? [`  ${answeredWords(d.item, d.answered)}`] : []),
        ...(d.tickets
          ? await ticketLines(await projectRoot(common.root), d.tickets)
          : []),
        ...(d.previousDecision
          ? [
              `  Wording changed since ${d.previousDecision.status} at ${d.previousDecision.revision} (plan:${d.previousDecision.id}). Review it before accepting again.`,
            ]
          : []),
        ...(d.location
          ? [
              `  planned at: ${[d.location.path, d.location.symbol, d.location.signature].filter(Boolean).join(" · ")}`,
            ]
          : []),
        ...d.connections.map(
          (c) =>
            `  ${c.direction === "out" ? "->" : "<-"} ${c.kind} ${c.target}`,
        ),
        ...d.code.flatMap((c) => [
          `  code: ${c.identity} ${c.path} (${c.state})`,
          ...(c.doc
            ? [`    doc: ${c.doc.split("\n").join("\n         ")}`]
            : []),
        ]),
        ...d.versions.map(
          (v) =>
            `  ${v.version} (${v.status}): ${v.state}${v.reason ? ` (${v.reason})` : ""}`,
        ),
        ...d.changes.map((c) => `  ${c.change} ${c.created} "${c.label}"`),
        ...(d.changesTotal > d.changes.length
          ? [`  … ${d.changesTotal - d.changes.length} earlier changes`]
          : []),
      ];
    } else if (sub === "versions") {
      if (positional.length) throw usage("plan versions takes no arguments");
      // Every version, a page at a time; the count is read with the first.
      const versions: PlanVersionStatus["versions"] = [];
      let total = 0;
      for (let offset = 0; offset === 0 || offset < total; ) {
        const page = await planVersionsPage(common, offset, 1000);
        total = page.versionsTotal;
        versions.push(...page.versions);
        if (!page.versions.length) break;
        offset += page.versions.length;
      }
      data = { schema: planVersionsSchema, versions, versionsTotal: total };
      lines = versions.length
        ? versions.map(
            (v) =>
              `${v.id.padEnd(12)} ${v.status.padEnd(8)} ${String(v.items).padStart(5)} item(s)${v.title ? `  ${v.title}` : ""}`,
          )
        : ["No plan version yet. Start one with: plan start v1"];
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
    } else if (sub === "checkpoints") {
      if (positional.length) throw usage("plan checkpoints takes no arguments");
      const limit = Number(values.get("--limit") ?? 20);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
        throw usage("--limit must be a whole number from 1 to 100");
      const page = await checkpointPage(common, 0, limit);
      data = page;
      lines = page.items.length
        ? [
            ...page.items.map(
              (c) =>
                `${c.id.slice(0, 12)}  ${c.created}  ${c.id === page.current ? "current  " : ""}${c.label}`,
            ),
            ...(page.total > page.items.length
              ? [`${page.total - page.items.length} older not shown`]
              : []),
          ]
        : ["No checkpoints yet."];
    } else if (sub === "restore") {
      const restored = await restoreCheckpoint({
        ...common,
        checkpoint: one("CHECKPOINT"),
        source: "Restored by pymtheg plan",
      });
      data = restored;
      lines = [
        restored.unchanged
          ? `Checkpoint ${restored.restored} already matches the current plan; nothing was saved.`
          : `Restored ${restored.restored}; new checkpoint ${restored.checkpoint.slice(0, 12)}.`,
      ];
    } else if (sub === "keep" && positional.join() === "left-out") {
      const choices = await keptAside(await projectRoot(common.root));
      data = { schema: planVersionsSchema, leftOut: choices };
      lines = choices.length
        ? choices.flatMap(({ at, items }) => [
            `Not kept on ${at.slice(0, 16).replace("T", " ")} UTC:`,
            ...items.map(
              ({ side, said }) =>
                `  ${side === "saved" ? "saved here" : "in the files"}: ${said}`,
            ),
          ])
        : ["Every choice so far kept, or has in the history, all there was."];
    } else if (sub === "keep") {
      const chosen = chosenIn(positional);
      if (!chosen)
        throw usage(
          "plan keep takes saved, files or both, alone or each with the IDs it is for: plan keep saved R1 R4 files D2 both R12",
        );
      const { asked, lost, moved } = await keepDesign(
        await projectRoot(common.root),
        chosen.choose,
        { named: chosen.named.keys(), whole: flags.has("--whole") },
        undefined,
        signal,
      );
      data = { schema: planVersionsSchema, kept: asked, lost, moved };
      lines = asked
        ? [
            "Kept. The records and documents of the other side are in the history.",
            ...moved.map(
              ({ name, to, moves, mentions }) =>
                `The ${name} ${moves === "saved" ? "saved here" : "from the files"} is ${to} now, with its links and its place in the plan.${mentions.length ? ` The text of ${mentions.join(", ")} still says ${name}.` : ""}`,
            ),
            ...(lost.length
              ? [
                  "Not kept, and not in the history (again: pymtheg plan keep left-out):",
                ]
              : []),
            ...lost.map((said) => "  " + said),
          ]
        : ["Nothing was changed twice; there is nothing to choose."];
    } else if (sub === "remove") {
      const removed = await removePlanRecord({
        ...common,
        item: one("RECORD"),
        source: "Removed by pymtheg plan",
      });
      data = removed;
      lines = [
        `Removed ${removed.removed}; plan checkpoint ${removed.checkpoint.slice(0, 12)}.`,
      ];
    } else {
      let change: PlanVersionChange;
      // A design document's headings, planned as records (start and add).
      const fromDocument = values.has("--from-document")
        ? { fromDocument: values.get("--from-document")! }
        : {};
      if (sub === "start")
        change = {
          action: "start",
          id: one("ID"),
          ...text("--title"),
          ...text("--note"),
          ...fromDocument,
        };
      else if (sub === "add") {
        const expectedHash = values.get("--expected-hash");
        if (
          expectedHash !== undefined &&
          (positional.length !== 1 ||
            !plannedItemSchema.shape.expectedHash.safeParse(expectedHash)
              .success)
        )
          throw usage(
            "--expected-hash takes the contentHash of one record from plan item RECORD --json",
          );
        const record = recordFields(values, lists);
        if (values.has("--from-document") && !positional.length)
          change = { action: "plan", items: [], ...fromDocument };
        else if (values.has("--file")) {
          if (positional.length || Object.keys(record).length)
            throw usage(
              "plan add --file FILE takes its records from the file only",
            );
          change = { action: "plan", items: await fileItems(values) };
        } else {
          if (!positional.length)
            throw usage("plan add takes RECORD... or --file FILE");
          if (record.connections || typeof record.parent === "string")
            unknownRecordHint =
              " To create records that connect to each other in one step: plan add --file FILE.";
          if (Object.keys(record).length && positional.length !== 1)
            throw usage(
              "Record options change one record: plan add RECORD, or plan add --file FILE for several",
            );
          change = {
            action: "plan",
            items: positional.map((item) => ({
              item,
              group: values.get("--group"),
              expectedHash,
              ...record,
            })),
            ...fromDocument,
          };
        }
      } else if (
        sub === "drop" ||
        sub === "carry" ||
        sub === "replan" ||
        sub === "disable" ||
        sub === "select"
      )
        change = { action: sub, item: one("RECORD"), ...text("--reason") };
      else if (sub === "finish") {
        const rest = values.get("--rest");
        if (rest !== undefined && rest !== "carry" && rest !== "drop")
          throw usage("plan finish --rest takes carry or drop");
        change = {
          action: "finish",
          next: { id: one("NEXT_ID"), ...text("--title"), ...text("--note") },
          ...(rest ? { rest, ...text("--reason") } : {}),
        };
      } else throw usage(`Unknown plan subcommand "${sub}".\n${planUsage}`);
      // D22: a first change to a project never set up gets its trust answer.
      await initialiseForCliWrite(values.get("--root"), signal);
      // What other worktrees answered to questions asked here.
      const source = "Saved by pymtheg plan";
      const taken = await takeAnswers({ ...common, source });
      const s = await changePlanVersion({
        ...common,
        ...change,
        source,
      });
      // A finish says what it left open between the plan and the code.
      const left =
        change.action === "finish"
          ? await leftOpenAtFinish({ ...common, noSync: true })
          : null;
      const notice = left && leftOpenText(left);
      data = {
        ...s,
        ...(left ? { leftOpen: left } : {}),
        ...(taken.length ? { taken } : {}),
      };
      lines = [
        ...takenLines(taken),
        s.checkpoint
          ? `Saved; plan checkpoint ${s.checkpoint.slice(0, 12)}.`
          : "Saved.",
        ...(lists.has("--ticket") && s.checkpoint
          ? ["The ticket's name goes into Git with the plan."]
          : []),
        ...(notice ? [notice] : []),
        ...(s.privateConflicts ?? []).map((c) => "Conflict: " + c),
        ...(s.fromDocument ? [documentText(s.fromDocument)] : []),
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
    const code =
      error instanceof PlanVersionError ||
      typeof (error as { code?: unknown })?.code === "string"
        ? String((error as { code: string }).code)
        : "error";
    const message =
      (error instanceof Error ? error.message : String(error)) +
      (code === "item-not-found" ? unknownRecordHint : "") +
      (code === "no-plan" ? await plansBeside(args) : "");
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
            ...(error instanceof PlanVersionError && error.conflict
              ? { conflict: error.conflict }
              : {}),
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
