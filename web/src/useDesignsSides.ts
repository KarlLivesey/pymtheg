// SPDX-License-Identifier: MIT
// Which side of Designs is seen, the text or the results, where the window has
// no room for both. The rules are in designs-layout.ts.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  designsLayout,
  sideFor,
  type Side,
  type SideAsked,
} from "../../src/studio/designs-layout";

/** Whether the text and the results take turns now. */
export const isOneSided = () => designsLayout(innerWidth).sides === "one";

const sideOf = (element: Element | null): Side | null =>
  element?.closest(".source-pane, .tools-filter")
    ? "text"
    : element?.closest(".analysis-pane")
      ? "results"
      : null;

export function useDesignsSides() {
  const [layout, setLayout] = useState(() => designsLayout(innerWidth));
  const [side, setSide] = useState<Side>("results");
  const [isListOpen, setListOpen] = useState(false);
  // The side one worked in last: a menu or a dialog may have the focus now.
  const worked = useRef<Side | null>(null);
  /** Where one was in the results: gone back to, they are at that again. */
  const left = useRef<HTMLElement | null>(null);
  const seen = useRef(layout);
  useEffect(() => {
    const focused = ({ target }: FocusEvent) => {
      const at = sideOf(target as Element);
      worked.current = at ?? worked.current;
      if (at === "results") left.current = target as HTMLElement;
    };
    const resized = () => {
      const next = designsLayout(innerWidth),
        before = seen.current;
      if (next.sides === before.sides && next.list === before.list) return;
      seen.current = next;
      setLayout(next);
      if (next.list === "beside") setListOpen(false);
      if (next.sides === "one" && before.sides === "both")
        setSide(
          sideFor({
            narrowed: {
              isFindingOpen: !!document.querySelector(".finding-detail"),
              hadFocus: worked.current,
            },
          }),
        );
    };
    document.addEventListener("focusin", focused);
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("focusin", focused);
      window.removeEventListener("resize", resized);
    };
  }, []);
  const isBack = layout.sides === "one" && side === "results";
  useLayoutEffect(() => {
    const place = left.current;
    if (!isBack || !place?.isConnected) return;
    // Who pressed Results stays on it: the row is only brought into view.
    if (document.activeElement?.closest(".tools"))
      place.scrollIntoView({ block: "center" });
    else place.focus();
  }, [isBack]);
  const ask = useCallback((asked: SideAsked) => setSide(sideFor(asked)), []);
  return {
    /** The one that is seen; both where there is room. */
    side: layout.sides === "one" ? side : ("both" as const),
    setSide,
    ask,
    isListBehind: layout.list === "behind",
    isListOpen,
    setListOpen,
  };
}
export type DesignsSides = ReturnType<typeof useDesignsSides>;
