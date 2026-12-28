// SPDX-License-Identifier: MIT
// What a record does not say yet and can: one menu, in place of an invitation
// for each.
import { Menu, type MenuAction } from "../ui/Menu";

export function AddToRecord({
  waits,
  items,
}: {
  /** Why nothing can be kept now. */
  waits: string | undefined;
  items: readonly (Pick<MenuAction, "label" | "onSelect"> | false)[];
}) {
  const offered = items.filter((item) => item !== false);
  if (!offered.length) return null;
  return (
    <div className="record-add">
      <Menu
        className="in-place-menu"
        label="Add…"
        ariaLabel="Add to this record"
        {...(waits ? { title: waits } : {})}
        disabled={!!waits}
        isLeft
        items={offered}
      />
    </div>
  );
}
