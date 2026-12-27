// SPDX-License-Identifier: MIT
import { z } from "zod";
import type { Address } from "./address";

const offset = z.number().int().nonnegative();
const planRecord = z.string().startsWith("plan:").min(6).max(125);
const stop = z.object({ id: planRecord, incoming: offset, outgoing: offset });

/** Where one is on the map, as the browser's history keeps it. Reads still
 * go to the current project; an older or malformed entry is ignored. */
const position = z.object({
  /** The record one looks at, with the pages of what goes with it. */
  stop: stop.nullable(),
  /** Or the declaration of the design files. */
  declaration: z.string().nullable(),
});
export type Stop = z.infer<typeof stop>;
export type DesignPosition = z.infer<typeof position>;

export const wholeMap: DesignPosition = { stop: null, declaration: null };
export const atRecord = (id: string): DesignPosition => ({
  stop: { id, incoming: 0, outgoing: 0 },
  declaration: null,
});

/** The position an address names. The entry of the browser's history kept
 * the pages, too (`more`). An older link can name the record whose parts it
 * showed. */
export function mapPosition(address: Address, more: unknown): DesignPosition {
  const saved = position.safeParse(more);
  if (saved.success) return saved.data;
  const { group, selected } = address;
  const { record = planRecord.safeParse(selected).success ? selected : group } =
    address;
  if (planRecord.safeParse(record).success) return atRecord(record!);
  return { stop: null, declaration: selected || null };
}

export function mapAddress({ stop: at, declaration }: DesignPosition): Address {
  return {
    view: "plan",
    show: "map",
    record: at?.id ?? "",
    selected: declaration ?? "",
  };
}
