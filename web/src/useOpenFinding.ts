// SPDX-License-Identifier: MIT
// Which row of the findings is open: the one that was pressed or come to by
// the keys, or that of the finding the text went to. After another check it is
// the same finding that stays open (finding-list.ts), if it is still there.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  findingAt,
  sameFinding,
  type FindingGroup,
} from "../../src/reporting/finding-list";
import type { Span } from "../../src/shared/identity";
import type { SourceRange } from "./run-navigation";
import { isOneSided } from "./useDesignsSides";
import { useRowKeys } from "./ui/useRowKeys";

export function useOpenFinding(
  list: RefObject<HTMLElement | null>,
  groups: readonly FindingGroup[],
  {
    goneTo,
    file,
    follow,
    onLeave,
  }: {
    /** The one in the editor: the text goes along only within it. */
    file: string;
    /** Where the text went last; another object each time. */
    goneTo: SourceRange | null;
    /** Takes the text along; undefined where it is of another version. */
    follow: ((span: Span) => void) | undefined;
    /** Escape with no row open, or the last row went with the focus on it. */
    onLeave: () => void;
  },
) {
  const [open, setOpen] = useState<string | null>(null);
  const [last, setLast] = useState(groups);
  if (groups !== last) {
    setLast(groups);
    if (open) setOpen(sameFinding(open, last, groups));
  }
  const places = () => groups.flatMap((group) => group.places);
  // Asked for again it opens again. One that a filter hides opens once that has
  // given way to it.
  const [gone, setGone] = useState<{ to: SourceRange | null; in: unknown }>();
  if (goneTo !== gone?.to || (gone.in && gone.in !== groups)) {
    const span = goneTo?.finding;
    // A press can come when another check has ended and is not drawn yet.
    const all = places();
    const finding =
      span &&
      findingAt(
        all.map((place) => place.finding),
        span,
      );
    const place = finding && all.find((one) => one.finding === finding);
    if (place) setOpen(place.name);
    setGone({ to: goneTo, in: span && !place ? groups : undefined });
  }
  function select(name: string | null) {
    setOpen(name);
    const place = places().find((one) => one.name === name);
    // Without the text beside it, it opens alone: one is where one was there.
    if (place?.finding.span.file === file && !isOneSided())
      follow?.(place.finding.span);
  }
  const keys = useRowKeys(list, {
    open,
    onSelect: select,
    onLeave,
    follows: true,
  });
  useEffect(() => {
    if (gone?.to?.finding && !gone.in)
      list.current
        ?.querySelector(".is-open")
        ?.scrollIntoView({ block: "nearest" });
  }, [gone, list]);
  // Without the text beside it the key of the text goes through the rows.
  const stepRows = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "F8" || event.defaultPrevented) return;
    if (!isOneSided() || !list.current?.getClientRects().length) return;
    event.preventDefault();
    keys.step(event.shiftKey ? -1 : 1);
  });
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => stepRows(event);
    window.addEventListener("keydown", pressed);
    return () => window.removeEventListener("keydown", pressed);
  }, []);
  // What goes with the focus on it hands it on; after the last row it is not
  // lost to the page.
  const held = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const now = document.activeElement;
    const isGone = held.current?.isConnected === false;
    if (isGone && now === document.body && !keys.focus()) onLeave();
    if (list.current?.contains(document.activeElement))
      held.current = document.activeElement;
    else if (isGone) held.current = null;
  });
  return { open, select, keys };
}
