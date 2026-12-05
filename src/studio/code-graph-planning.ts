// SPDX-License-Identifier: MIT
// Planning from Studio's code graph. A planned item is an ordinary planning
// record, written the way Studio's planning form writes it (savePlanItem),
// and added to the open plan version (changePlanVersion), so it appears in
// the design documents and the MCP design tools alike. Nothing here is a
// second model.
import { nativePlanPath } from "../architecture/import-merge.js";
import { newPlanItem } from "../architecture/planning.js";
import {
  changePlanVersion,
  planVersionStatus,
  requirePlanSnapshot,
} from "../architecture/plan-versions-store.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import type { PlanItem } from "../architecture/schema.js";
import { StudioError, type StudioService } from "./service.js";
import * as studio from "./service.js";

type Kind = PlanItem["kind"];
type Connection = PlanItem["links"][number];
const KINDS: readonly Kind[] = [
  "component",
  "requirement",
  "decision",
  "test",
  "risk",
  "milestone",
];
const CONNECTIONS: readonly Connection["kind"][] = [
  "depends-on",
  "supports",
  "implements",
  "satisfies",
  "tests",
];

export interface PlanHere {
  title: string;
  kind: Kind;
  note: string;
  acceptance: string;
  /** The version group, e.g. the folder the item was planned in. */
  group: string;
  connect?: { kind: Connection["kind"]; to: string } | undefined;
}
export interface PlanEdit {
  item: string;
  note?: string | undefined;
  acceptance?: string | undefined;
  connect?: { kind: Connection["kind"]; to: string } | undefined;
}

const text = (value: unknown, name: string, max: number, required = false) => {
  if (value === undefined && !required) return undefined;
  if (
    typeof value !== "string" ||
    value.length > max ||
    (required && !value.trim())
  )
    throw new StudioError(
      400,
      `${name} is required (at most ${max} characters)`,
    );
  return value;
};
const connection = (value: unknown) => {
  if (value === undefined || value === null) return undefined;
  const v = value as { kind?: unknown; to?: unknown };
  if (
    !CONNECTIONS.includes(v.kind as Connection["kind"]) ||
    typeof v.to !== "string" ||
    !/^R?[\w.-]{1,120}$/.test(v.to)
  )
    throw new StudioError(400, "Choose a planned item and how they connect");
  return { kind: v.kind as Connection["kind"], to: v.to.replace(/^plan:/, "") };
};

export function planHereInput(raw: unknown): PlanHere {
  const v = (raw ?? {}) as Record<string, unknown>;
  if (!KINDS.includes(v.kind as Kind))
    throw new StudioError(400, "Choose what kind of item this is");
  return {
    title: text(v.title, "A title", 240, true)!.trim(),
    kind: v.kind as Kind,
    note: text(v.note, "The note", 20000) ?? "",
    acceptance: text(v.acceptance, "Done when", 20000) ?? "",
    group: text(v.group, "The group", 240) ?? "",
    connect: connection(v.connect),
  };
}

export function planEditInput(raw: unknown): PlanEdit {
  const v = (raw ?? {}) as Record<string, unknown>;
  return {
    item: text(v.item, "The planned item", 120, true)!.replace(/^plan:/, ""),
    note: text(v.note, "The note", 20000),
    acceptance: text(v.acceptance, "Done when", 20000),
    connect: connection(v.connect),
  };
}

/** A new planned item, added to the open version (a first version is started). */
export async function planHere(
  service: StudioService,
  input: PlanHere,
  signal: AbortSignal,
): Promise<{ item: string; version: string }> {
  const index = (await studio.architectureOverview(service))?.index;
  const used = new Set(index?.entities.map((e) => e.id) ?? []);
  let n = 1;
  while (used.has(`plan:R${n}`)) n++;
  const id = `R${n}`;
  service.initializeOnFirstWrite = true;
  await studio.savePlanItem(
    service,
    index?.id ?? "",
    {
      ...newPlanItem(id),
      kind: input.kind,
      title: input.title,
      detail: input.note,
      acceptance: input.acceptance,
      links: input.connect
        ? [{ kind: input.connect.kind, target: "plan:" + input.connect.to }]
        : [],
    },
    `Plan ${input.kind} ${id} from the code graph`,
    signal,
  );
  const root = service.root;
  const current = await planVersionStatus({ root, noSync: true });
  let version = current.version;
  if (version?.status !== "open") {
    const started = await changePlanVersion({
      root,
      noSync: true,
      action: "start",
      id: `v${current.versions.length + 1}`,
    });
    version = started.version;
  }
  await changePlanVersion({
    root,
    noSync: true,
    action: "plan",
    items: [{ item: id, ...(input.group ? { group: input.group } : {}) }],
  });
  return { item: id, version: version!.id };
}

/** A planned item's note, its acceptance, or one more planned connection. */
export async function editPlanned(
  service: StudioService,
  input: PlanEdit,
  signal: AbortSignal,
): Promise<{ item: string }> {
  const { snapshot } = await requirePlanSnapshot({
    root: service.root,
    noSync: true,
  });
  const record = snapshot.plan.items.find((i) => i.id === input.item);
  if (!record)
    throw new PlanVersionError(
      "item-not-found",
      `No planning record ${input.item}.`,
      [input.item],
    );
  const links = [...record.links];
  if (
    input.connect &&
    !links.some(
      (l) =>
        l.kind === input.connect!.kind &&
        l.target === "plan:" + input.connect!.to,
    )
  )
    links.push({
      kind: input.connect.kind,
      target: "plan:" + input.connect.to,
    });
  await studio.savePlanItem(
    service,
    snapshot.revision,
    {
      ...record,
      ...(input.note !== undefined ? { detail: input.note } : {}),
      ...(input.acceptance !== undefined
        ? { acceptance: input.acceptance }
        : {}),
      links,
    },
    `Edit planned ${record.kind} ${record.id} from the code graph`,
    signal,
    { document: nativePlanPath, originalId: record.id },
  );
  return { item: record.id };
}
