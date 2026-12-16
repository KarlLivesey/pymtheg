// SPDX-License-Identifier: MIT
import { z } from "zod";

const historyLimit = 50;
const offset = z.number().int().nonnegative();
const stop = z.object({
  id: z.string().startsWith("plan:").min(6).max(125),
  incoming: offset,
  outgoing: offset,
});

/** Only the route through the graph survives a reload. Reads still go to
 * the current project. Ignore an older or malformed history entry. */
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

const entry = z.object({ designPosition: position });
export function restoredDesignPosition(): DesignPosition | null {
  const saved = entry.safeParse(history.state);
  return saved.success ? saved.data.designPosition : null;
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
