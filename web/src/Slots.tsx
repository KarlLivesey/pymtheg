// SPDX-License-Identifier: MIT
// The two rows above every screen belong to the shell; what is in them
// belongs to the view that is shown. A view puts it there through a slot.
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** `where` is the row that says where one is; the rest is the row of tools:
 * the views of the place, its filter, what can be done there, and a menu. */
export type SlotName =
  | "where"
  | "run"
  | "views"
  | "filter"
  | "actions"
  | "end"
  | "notices";
export type SlotElements = Partial<Record<SlotName, HTMLElement | null>>;

/** Null while the view is kept but not shown: its slots are empty then. */
export const SlotsContext = createContext<SlotElements | null>(null);

export function Slot({
  name,
  children,
}: {
  name: SlotName;
  children: ReactNode;
}) {
  const element = useContext(SlotsContext)?.[name];
  return element ? createPortal(children, element) : null;
}

/** The slots for a view that stays while it is hidden: empty meanwhile. */
export function ShownSlots({
  shown,
  children,
}: {
  shown: boolean;
  children: ReactNode;
}) {
  const slots = useContext(SlotsContext);
  return <SlotsContext value={shown ? slots : null}>{children}</SlotsContext>;
}
