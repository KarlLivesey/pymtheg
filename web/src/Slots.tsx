// SPDX-License-Identifier: MIT
// The two rows above every screen belong to the shell; what is in them
// belongs to the view that is shown. A view puts it there through a slot.
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** `where` is the row that says where one is; the rest is the row of tools:
 * the views of the place, its filter, the names of what that asks for, what can
 * be done there, and a menu, on a phone a sheet of groups. A phone has the menu, `more`, at the end of the
 * first row. `lower` is what stands at the lower edge for a while. */
export type SlotName =
  | "where"
  | "views"
  | "filter"
  | "names"
  | "actions"
  | "end"
  | "more"
  | "sheet"
  | "notices"
  | "lower"
  | "planNotice"
  | "anywhere";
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

/** The slots for a view that stays while it is hidden: empty meanwhile,
 * but for what the plan says of itself in another of its views, and what
 * has to be heard wherever one is. */
export function ShownSlots({
  shown,
  inPlan = false,
  children,
}: {
  shown: boolean;
  /** Another view of the plan is shown. */
  inPlan?: boolean;
  children: ReactNode;
}) {
  const slots = useContext(SlotsContext);
  const mine = useMemo<SlotElements>(() => {
    const anywhere = slots?.notices ?? null;
    return shown
      ? { ...slots, anywhere, planNotice: anywhere }
      : { anywhere, planNotice: inPlan ? anywhere : null };
  }, [shown, inPlan, slots]);
  return <SlotsContext value={mine}>{children}</SlotsContext>;
}
