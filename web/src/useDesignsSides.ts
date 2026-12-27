// SPDX-License-Identifier: MIT
// Where one is in Designs: the side that is seen where the window has no room
// for both, the view of the results, and the text or its blocks. The rules are
// in designs-layout.ts.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  designsLayout,
  placeAfter,
  type DesignPlace,
  type PlaceAsked,
  type Side,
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
  const [place, setPlace] = useState<DesignPlace>({
    side: "results",
    view: "findings",
    form: "text",
  });
  const { side } = place;
  const [isListOpen, setListOpen] = useState(false);
  // The side one worked in last: a menu or a dialog may have the focus now.
  const worked = useRef<Side | null>(null);
  /** Where one was in the results: gone back to, they are at that again. */
  const left = useRef<HTMLElement | null>(null);
  const isReturn = useRef(false);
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
      if (next.sides === "one" && before.sides === "both") {
        isReturn.current = true;
        setPlace((now) =>
          placeAfter(
            now,
            {
              narrowed: {
                isFindingOpen: !!document.querySelector(".finding-detail"),
                hadFocus: worked.current,
              },
            },
            next.sides,
          ),
        );
      }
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
    const row = left.current;
    if (!isBack || !isReturn.current || !row?.isConnected) return;
    // Who pressed Results stays on it: the row is only brought into view.
    if (document.activeElement?.closest(".tools"))
      row.scrollIntoView({ block: "center" });
    else row.focus();
  }, [isBack]);
  /** The only way from one place in Designs to another. */
  const ask = useCallback((asked: PlaceAsked) => {
    // Asked for one thing in the results, one is not led to what one left.
    isReturn.current =
      asked === "results" || (typeof asked === "object" && "was" in asked);
    // The list was open to go somewhere: one is there.
    if (typeof asked !== "object" || !("behind" in asked)) setListOpen(false);
    setPlace((now) => placeAfter(now, asked, designsLayout(innerWidth).sides));
  }, []);
  return {
    /** The one that is seen; both where there is room. */
    side: layout.sides === "one" ? side : ("both" as const),
    view: place.view,
    form: place.form,
    ask,
    isListBehind: layout.list === "behind",
    isListOpen,
    setListOpen,
  };
}
export type DesignsSides = ReturnType<typeof useDesignsSides>;
