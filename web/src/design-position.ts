// SPDX-License-Identifier: MIT
import { z } from "zod";
import type { Address } from "./address";

const historyLimit = 50;
const offset = z.number().int().nonnegative();
const stop = z.object({
  id: z.string().startsWith("plan:").min(6).max(125),
  incoming: offset,
  outgoing: offset,
});

/** The route through the map, as the browser's history keeps it. Reads still
 * go to the current project; an older or malformed entry is ignored. */
const position = z.object({
  level: z.object({
    group: z
      .string()
      .max(4096)
      .regex(/^(?:$|design:files$|plan:|folder:)/),
    label: z.string(),
    offset,
    // A group to find in the overview, or the page that opened Design files.
    anchor: z
      .string()
      .max(4096)
      .regex(/^(plan|folder):/)
      .optional(),
    fromOffset: offset.optional(),
  }),
  network: z.boolean(),
  trail: z.array(stop).max(historyLimit),
  selectedId: z.string().nullable(),
});
export type Stop = z.infer<typeof stop>;
export type DesignPosition = z.infer<typeof position>;

/** The position an address names. The entry of the browser's history kept
 * the whole of it (`more`); a link names the group and the record. */
export function mapPosition(
  address: Address,
  more: unknown,
): DesignPosition | null {
  const saved = position.safeParse(more);
  if (saved.success) return saved.data;
  const { group = "", record, selected = null, page } = address;
  const linked = position.safeParse({
    level: {
      group,
      label: group ? group.replace(/^(plan|folder):/, "") : "All groups",
      offset: Number(page) || 0,
    },
    network: address.layout === "network",
    trail: record ? [{ id: record, incoming: 0, outgoing: 0 }] : [],
    selectedId: selected,
  });
  return linked.success ? linked.data : null;
}

export function mapAddress(at: DesignPosition): Address {
  const { level, network, trail, selectedId } = at;
  return {
    view: "plan",
    show: "map",
    group: level.group,
    record: trail.at(-1)?.id ?? "",
    page: level.offset ? String(level.offset) : "",
    layout: network ? "network" : "",
    selected: selectedId ?? "",
  };
}

export function followRecord(history: Stop[], id: string) {
  return [...history.slice(1 - historyLimit), { id, incoming: 0, outgoing: 0 }];
}
export function afterDesignEdit(
  position: DesignPosition | null,
  original: string,
  id: string,
  title: string,
): DesignPosition | null {
  if (!position) return null;
  const { level, selectedId, trail } = position;
  return {
    ...position,
    level:
      level.group === original
        ? { ...level, group: id, label: title }
        : level.anchor === original
          ? { ...level, anchor: id }
          : level,
    selectedId: selectedId === original ? id : selectedId,
    trail: trail.map((stop) => (stop.id === original ? { ...stop, id } : stop)),
  };
}
