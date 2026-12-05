// SPDX-License-Identifier: MIT
/** Plan versions: named sets of planned changes on top of what is built.
 *
 * Versions live in the native plan document (`architecture/plan.json`, key
 * `versions`) next to the planning records they name, so every change is a
 * checkpoint of the same document and history comes from the existing
 * revision store. This module holds the data shapes and the pure state
 * transitions; `plan-versions-store.ts` reads and writes them.
 *
 * An entry's stored state is `planned`, `dropped` or `carried`; `built` is
 * stored only in a finished version, as the outcome. While a version is open,
 * built-ness is computed from code links (never claimed): see `entryProgress`. */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { CodeLinkState } from "./code-links-types.js";

export const planVersionsSchema = "pymtheg.plan-versions/v1" as const;

const entrySchema = z
  .object({
    /** Planning record ID as stored in the plan (`R1`, not `plan:R1`). */
    item: z.string().min(1).max(120),
    /** Free grouping label (a module or area); progress is also given per group. */
    group: z.string().max(120),
    state: z.enum(["planned", "dropped", "carried", "built"]),
    /** Why it was dropped or carried. */
    reason: z.string().max(4000).optional(),
    /** Code links the item already had when it entered the version, by link ID,
     * with a hash of their recorded fingerprint. Such a link counts towards
     * built only once its code changes (or a new link is added). */
    baseline: z.record(z.string(), z.string()).optional(),
    /** Finished versions: the code links that made the item built. */
    links: z.array(z.string()).optional(),
  })
  .strict();
const versionSchema = z
  .object({
    id: z.string().min(1).max(60),
    title: z.string().max(240),
    note: z.string().max(10000),
    status: z.enum(["open", "finished"]),
    /** Architecture revision the version started from ("" when none). */
    startedFrom: z.string().max(120),
    entries: z.array(entrySchema).max(10000),
  })
  .strict();
export const planVersionListSchema = z.array(versionSchema).max(1000);
export type PlanVersionEntry = z.infer<typeof entrySchema>;
export type PlanVersion = z.infer<typeof versionSchema>;

export type PlanVersionErrorCode =
  | "invalid-input"
  | "no-plan"
  | "no-open-version"
  | "version-open"
  | "version-exists"
  | "item-not-found"
  | "not-in-version"
  | "unfinished-items"
  | "conflict";
export class PlanVersionError extends Error {
  constructor(
    readonly code: PlanVersionErrorCode,
    message: string,
    readonly items: string[] = [],
  ) {
    super(message);
    this.name = "PlanVersionError";
  }
}

/** Versions stored in a parsed plan document; none when the key is absent. */
export function readPlanVersions(plan: { versions?: unknown }): PlanVersion[] {
  if (plan.versions === undefined) return [];
  const parsed = planVersionListSchema.safeParse(plan.versions);
  if (!parsed.success)
    throw new PlanVersionError(
      "invalid-input",
      `Plan versions not in the supported shape (${parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}). Nothing was changed by this request.`,
    );
  return parsed.data;
}

export function openVersion(versions: readonly PlanVersion[]) {
  const last = versions.at(-1);
  return last?.status === "open" ? last : null;
}

function requireOpen(versions: PlanVersion[]) {
  const open = openVersion(versions);
  if (!open)
    throw new PlanVersionError(
      "no-open-version",
      "No plan version is open. Start one first.",
    );
  return open;
}

/** Hash of a link's recorded fingerprint, so a later refresh is noticed. */
export function fingerprintHash(fingerprint: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(fingerprint))
    .digest("hex")
    .slice(0, 16);
}

/** One active code link of an item, as the code-link resolver sees it now. */
export interface ItemLink {
  id: string;
  state: CodeLinkState;
  fingerprint: string;
  identity: string;
  path: string;
  /** Current graph symbol for ok/changed/moved links; null otherwise. */
  graphId: string | null;
}

export function startVersion(
  versions: readonly PlanVersion[],
  input: { id: string; title?: string; note?: string; startedFrom: string },
): PlanVersion[] {
  if (openVersion(versions))
    throw new PlanVersionError(
      "version-open",
      `Version ${openVersion(versions)!.id} is still open. Finish it first; finishing starts the next version.`,
    );
  if (versions.some((v) => v.id === input.id))
    throw new PlanVersionError(
      "version-exists",
      `A version called ${input.id} already exists. Choose another name.`,
    );
  return [
    ...versions,
    {
      id: input.id,
      title: input.title ?? "",
      note: input.note ?? "",
      status: "open",
      startedFrom: input.startedFrom,
      entries: [],
    },
  ];
}

/** Adds items to the open version as planned. An item already in it is
 * planned again (its group updated when given). `links` holds each item's
 * current active code links, recorded as the item's baseline. */
export function planItems(
  versions: readonly PlanVersion[],
  items: { item: string; group?: string | undefined }[],
  known: ReadonlySet<string>,
  links: ReadonlyMap<string, readonly ItemLink[]>,
): PlanVersion[] {
  const next = structuredClone(versions) as PlanVersion[];
  const open = requireOpen(next);
  const unknown = items.filter((i) => !known.has(i.item)).map((i) => i.item);
  if (unknown.length)
    throw new PlanVersionError(
      "item-not-found",
      `No planning record ${unknown.join(", ")}. Create the record first.`,
      unknown,
    );
  for (const { item, group } of items) {
    const existing = open.entries.find((e) => e.item === item);
    const baseline = Object.fromEntries(
      (links.get(item) ?? []).map((l) => [l.id, l.fingerprint]),
    );
    const entry: PlanVersionEntry = {
      item,
      // Planned again: the group it had in this or the latest earlier version.
      group:
        group ??
        existing?.group ??
        next
          .flatMap((v) => v.entries)
          .filter((e) => e.item === item)
          .at(-1)?.group ??
        "",
      state: "planned",
      ...(Object.keys(baseline).length ? { baseline } : {}),
    };
    if (existing) open.entries[open.entries.indexOf(existing)] = entry;
    else open.entries.push(entry);
  }
  return next;
}

export function setEntryState(
  versions: readonly PlanVersion[],
  item: string,
  state: "planned" | "dropped" | "carried",
  reason = "",
): PlanVersion[] {
  const next = structuredClone(versions) as PlanVersion[];
  const open = requireOpen(next);
  const entry = open.entries.find((e) => e.item === item);
  if (!entry)
    throw new PlanVersionError(
      "not-in-version",
      `${item} is not in version ${open.id}. Add it to the version first.`,
      [item],
    );
  entry.state = state;
  if (reason) entry.reason = reason;
  else delete entry.reason;
  return next;
}

export type EntryProgressState =
  | "planned"
  | "built"
  | "unverified"
  | "dropped"
  | "carried";
/** An open-version entry's state now. Built needs at least one active link
 * whose symbol is present (ok, changed or moved) and that is new or changed
 * since the item entered the version, and no link the graph cannot confirm.
 * A link that is missing, ambiguous or unverifiable makes the item
 * `unverified`, never built. */
export function entryProgress(
  entry: PlanVersionEntry,
  links: readonly ItemLink[],
): EntryProgressState {
  if (entry.state === "dropped" || entry.state === "carried")
    return entry.state;
  if (entry.state === "built") return "built";
  if (!links.length) return "planned";
  if (links.some((l) => !["ok", "changed", "moved"].includes(l.state)))
    return "unverified";
  // Compared with the code as it was when the item entered the version, not
  // with what the link recorded: a link still "changed" from an earlier
  // version is not new work.
  const fresh = links.some(
    (l) => !entry.baseline || entry.baseline[l.id] !== l.fingerprint,
  );
  return fresh ? "built" : "planned";
}

/** Finishes the open version and starts the next one from it. Every entry must
 * be built, dropped or carried; built entries record their links, carried
 * ones are planned again in the next version (with a fresh baseline). */
export function finishVersion(
  versions: readonly PlanVersion[],
  links: ReadonlyMap<string, readonly ItemLink[]>,
  next: { id: string; title?: string; note?: string; startedFrom: string },
): PlanVersion[] {
  const all = structuredClone(versions) as PlanVersion[];
  const open = requireOpen(all);
  const unfinished = open.entries
    .filter((e) => {
      const state = entryProgress(e, links.get(e.item) ?? []);
      return state === "planned" || state === "unverified";
    })
    .map((e) => e.item);
  if (unfinished.length)
    throw new PlanVersionError(
      "unfinished-items",
      `Version ${open.id} still has ${unfinished.length} item(s) neither built, dropped nor carried: ${unfinished.join(", ")}. Build them (and link the code), or mark them dropped or carried.`,
      unfinished,
    );
  const carried = open.entries.filter((e) => e.state === "carried");
  for (const entry of open.entries)
    if (entry.state === "planned") {
      entry.state = "built";
      entry.links = (links.get(entry.item) ?? []).map((l) => l.id);
      delete entry.baseline;
    }
  open.status = "finished";
  const started = startVersion(all, next);
  return planItems(
    started,
    carried.map((e) => ({ item: e.item, group: e.group })),
    new Set(carried.map((e) => e.item)),
    links,
  );
}
