// SPDX-License-Identifier: MIT
// The text of a design and what its check found, side by side where there is
// room, with a line between them that one can move.
import { useState, type CSSProperties, type ReactNode } from "react";
import type { Side } from "../../src/studio/designs-layout";
import { Divider, useKeptWidth, type Widths } from "./ui/Divider";

const narrowest = 320;
/** The text keeps as much beside it. */
const roomFor = (area: Element | null) =>
  Math.max(narrowest, (area?.clientWidth ?? innerWidth) - narrowest);

export function WorkArea({
  side,
  text,
  results,
}: {
  /** The one that is seen; the other stays as it is, out of sight. */
  side: Side | "both";
  text: ReactNode;
  results: ReactNode;
}) {
  const [area, setArea] = useState<HTMLElement | null>(null);
  // As wide as the page shows them while none was chosen: that is the
  // stylesheet's to say.
  const [shown, setShown] = useState(narrowest);
  const widths: Widths = {
    key: "pymtheg.results",
    narrowest,
    widest: () => roomFor(area),
  };
  const [width, setWidth] = useKeptWidth(widths);
  return (
    <div
      className="work-area"
      data-side={side}
      ref={(element) => {
        if (!element) return;
        setArea(element);
        const pane = element.lastElementChild!;
        const room = new ResizeObserver(() =>
          setShown(Math.round(pane.getBoundingClientRect().width)),
        );
        room.observe(pane);
        return () => room.disconnect();
      }}
      style={
        width === null
          ? undefined
          : ({ "--results": `${width}px` } as CSSProperties)
      }
    >
      {text}
      <Divider
        label="Width of the results"
        widths={widths}
        width={width ?? shown}
        setWidth={setWidth}
      />
      {results}
    </div>
  );
}
