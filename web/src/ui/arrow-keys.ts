// SPDX-License-Identifier: MIT

/** The arrow keys go through these, around at the ends; Home and End to the
 * first and the last. A field in which such a key has a meaning keeps it; a
 * choice among these is opened by Space, or by an arrow with Alt, and the arrows
 * alone go past it. */
export function stepWithArrows(
  event: Pick<KeyboardEvent, "key" | "target" | "altKey" | "preventDefault">,
  all: readonly HTMLElement[],
) {
  const from = event.target as HTMLElement;
  if (from.matches("textarea, input:not([type=checkbox])")) return;
  if (from.matches("select") && event.altKey) return;
  const at = all.indexOf(document.activeElement as HTMLElement),
    last = all.length - 1;
  const next = {
    ArrowDown: at < last ? at + 1 : 0,
    ArrowUp: at > 0 ? at - 1 : last,
    Home: 0,
    End: last,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  all[next]?.focus();
}
