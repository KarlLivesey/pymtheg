// SPDX-License-Identifier: MIT
// Planning from Studio's code graph. A new planned item is an ordinary
// planning record of the code kind it will be (module, type, function, …),
// created in the open plan version by changePlanVersion; a planned item's
// note and connections are edited as Studio's planning form edits a record
// (savePlanItem). The design documents and the MCP design tools see the same
// records; nothing here is a second model.
import { personInStudio } from "../architecture/recent-saves.js";
import { z } from "zod";
import { nextRecordId } from "../architecture/planning.js";
import {
  changePlanVersion,
  planToChange,
  planVersionStatus,
  saveRecords,
} from "../architecture/plan-versions-store.js";
import { nativePlanEditBase } from "../architecture/plan-snapshot.js";
import { planDrift } from "../architecture/plan-drift.js";
import { driftHints } from "../architecture/plan-drift-hints.js";
import { planRecords } from "../architecture/plan-records.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import {
  planConnectionKinds,
  planItemSchema,
  planKindSchema,
  planTextLimit,
  type PlanItem,
} from "../architecture/schema.js";
import { StudioError, type StudioService } from "./service.js";
import * as studio from "./service.js";
import * as queries from "./service-architecture-queries.js";

type Kind = PlanItem["kind"];
const connectionSchema = z.object({
  kind: z.enum(planConnectionKinds),
  to: planItemSchema.shape.id,
});
type Connection = z.infer<typeof connectionSchema>;

export interface PlanHere {
  title: string;
  kind: Kind;
  note: string;
  acceptance: string;
  /** The version group, e.g. the folder the item was planned in. */
  group: string;
  /** Where it was planned: the folder or file viewed (its planned place). */
  path?: string | undefined;
  /** The planned item it is part of, when planned inside one. */
  parent?: string | undefined;
  connect?: Connection | undefined;
}
export interface PlanEdit {
  item: string;
  note?: string | undefined;
  /** The note as the form showed it: a note given with it is written only
   * if the record still has that note, so a stale form never reverts a
   * newer one. */
  noteBase?: string | undefined;
  acceptance?: string | undefined;
  /** The acceptance as the form showed it (as `noteBase`). */
  acceptanceBase?: string | undefined;
  connect?: Connection | undefined;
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
      required
        ? `${name} is required (at most ${max} characters)`
        : `${name} must be text of at most ${max} characters.`,
    );
  return value;
};
const connection = (value: unknown) => {
  if (value === undefined || value === null) return undefined;
  const parsed = connectionSchema.safeParse(value);
  // The picker sends bare IDs. Never strip a second prefix and link to a
  // different record when creating the item.
  if (!parsed.success || parsed.data.to.startsWith("plan:"))
    throw new StudioError(400, "Choose a planned item and how they connect");
  return parsed.data;
};

export function planHereInput(raw: unknown): PlanHere {
  const v = (raw ?? {}) as Record<string, unknown>;
  const kind = planKindSchema.safeParse(v.kind);
  if (!kind.success)
    throw new StudioError(400, "Choose what kind of item this is");
  return {
    title: text(v.title, "A title", 240, true)!.trim(),
    kind: kind.data,
    note: text(v.note, "The note", planTextLimit) ?? "",
    acceptance: text(v.acceptance, "Done when", planTextLimit) ?? "",
    group: text(v.group, "The group", 240) ?? "",
    path: text(v.path, "The place", 4096) || undefined,
    parent:
      text(v.parent, "The planned item it is part of", 120)?.replace(
        /^plan:/,
        "",
      ) || undefined,
    connect: connection(v.connect),
  };
}

export function planEditInput(raw: unknown): PlanEdit {
  const v = (raw ?? {}) as Record<string, unknown>;
  return {
    item: text(v.item, "The planned item", 120, true)!.replace(/^plan:/, ""),
    note: text(v.note, "The note", planTextLimit),
    noteBase: text(v.noteBase, "The note", planTextLimit),
    acceptance: text(v.acceptance, "Done when", planTextLimit),
    acceptanceBase: text(v.acceptanceBase, "Done when", planTextLimit),
    connect: connection(v.connect),
  };
}

/** A new planned item, added to the open version (a first version is started). */
export async function planHere(
  service: StudioService,
  input: PlanHere,
  signal: AbortSignal,
): Promise<{ item: string; version: string }> {
  const view = await queries.architectureView(service.architecture);
  const id = nextRecordId((id) => !!view?.entity("plan:" + id));
  const root = service.root;
  // The record and its place in the open version, in one plan checkpoint;
  // a first version is started with it when none is open.
  const item = {
    item: id,
    title: input.title,
    kind: input.kind,
    note: input.note,
    acceptance: input.acceptance,
    ...(input.group ? { group: input.group } : {}),
    ...(input.parent ? { parent: input.parent } : {}),
    ...(input.path ? { location: { path: input.path } } : {}),
    ...(input.connect
      ? { connections: [{ kind: input.connect.kind, to: input.connect.to }] }
      : {}),
  };
  // Studio never indexes on a click: the plan is read and written against
  // the graph as last indexed, without walking and hashing the project.
  // A project with no planning records yet has no version: start the first.
  const current = await planVersionStatus({
    root,
    storedGraph: true,
    limit: 1,
  }).catch((error: unknown) => {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return { version: null, versionsTotal: 0 };
    throw error;
  });
  const open = current.version?.status === "open" ? current.version : null;
  const result = open
    ? await changePlanVersion({
        root,
        storedGraph: true,
        source: personInStudio,
        signal,
        action: "plan",
        items: [item],
      })
    : await changePlanVersion({
        root,
        storedGraph: true,
        source: personInStudio,
        signal,
        action: "start",
        // Versions are paged; their total numbers the next one.
        id: `v${current.versionsTotal + 1}`,
        items: [item],
      });
  return { item: id, version: result.version!.id };
}

/** A planned item's note, its acceptance, or one more planned connection. */
export async function editPlanned(
  service: StudioService,
  input: PlanEdit,
  signal: AbortSignal,
): Promise<{ item: string }> {
  const { revision, record, pages } = await nativePlanEditBase(
    { root: service.root, noSync: true },
    input.item,
  );
  if (!record || !pages.length)
    throw new PlanVersionError(
      "item-not-found",
      `No planning record ${input.item}.`,
      [input.item],
    );
  if (pages.length > 1)
    throw new StudioError(
      409,
      "Choose a particular conflicting definition before editing this ID.",
    );
  // A field written from a form that showed an older value would undo a
  // change made elsewhere meanwhile: refuse, and save nothing.
  if (
    (input.note !== undefined &&
      input.noteBase !== undefined &&
      input.noteBase !== record.detail) ||
    (input.acceptance !== undefined &&
      input.acceptanceBase !== undefined &&
      input.acceptanceBase !== record.acceptance)
  )
    throw new StudioError(
      409,
      `${record.id} was changed elsewhere since this form opened, so nothing was saved. Open it again to see the current text, then make your change.`,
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
    revision,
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
    { document: pages[0]!, originalId: record.id },
    personInStudio,
  );
  return { item: record.id };
}

const driftConnection = connectionSchema.strict();
const driftChangeSchema = z
  .object({
    /** The plan revision the drift was read at. */
    revision: z.string().min(1),
    items: z
      .array(
        z
          .object({
            item: z.string().min(1).max(120),
            connections: z.array(driftConnection).max(200).optional(),
            disconnect: z.array(driftConnection).max(200).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();

/** The record edit drift offered (`plan-drift-hints.ts`), made as the user
 * confirmed it: only against the plan revision the drift was read at, and
 * only while the drift read now still offers every edit, so a plan or code
 * changed since is refused (409), never overwritten. It changes record
 * connections only, not plan versions. Answers with the drift left. */
export async function applyDriftChange(
  service: StudioService,
  raw: unknown,
  signal: AbortSignal,
) {
  const parsed = driftChangeSchema.safeParse(raw);
  if (!parsed.success)
    throw new StudioError(400, "Choose the offered plan change to apply.");
  const input = {
    root: service.root,
    access: service.architecture,
    source: personInStudio,
    signal,
  };
  const { root, snapshot } = await planToChange(input);
  if (snapshot.revision !== parsed.data.revision)
    throw new StudioError(
      409,
      "The plan changed since this drift was read; nothing was changed. Read the drift again.",
    );
  // The code may have changed (and been indexed) since the drift was read,
  // with the plan unchanged: each offered edit must still be one the drift
  // offers now, or the plan would be changed to match code that is gone.
  const now = driftHints(
    await planDrift({ root, storedGraph: true, limit: 1000 }),
    {},
  ).change;
  const offeredNow = new Set(
    now.flatMap((c) => [
      ...(c.connections ?? []).map((x) => `${c.item} + ${x.kind} ${x.to}`),
      ...(c.disconnect ?? []).map((x) => `${c.item} - ${x.kind} ${x.to}`),
    ]),
  );
  const stale = parsed.data.items.some(
    (c) =>
      (c.connections ?? []).some(
        (x) => !offeredNow.has(`${c.item} + ${x.kind} ${x.to}`),
      ) ||
      (c.disconnect ?? []).some(
        (x) => !offeredNow.has(`${c.item} - ${x.kind} ${x.to}`),
      ),
  );
  if (stale)
    throw new StudioError(
      409,
      "The code changed since this drift was read; nothing was changed. Read the drift again.",
    );
  const next = planRecords(
    snapshot.plan.items,
    parsed.data.items,
    snapshot.revision,
  );
  await saveRecords(
    input,
    root,
    snapshot,
    next,
    `Plan connections from drift (${parsed.data.items.length} records)`,
    () => {},
  );
  const after = await planDrift({ root, storedGraph: true, limit: 1 });
  return {
    applied: parsed.data.items.length,
    driftAfter: {
      unplanned: after.unplannedTotal,
      missing: after.missingTotal,
      unconfirmed: after.unconfirmedTotal,
    },
  };
}
