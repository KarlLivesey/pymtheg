// SPDX-License-Identifier: MIT
// The text of a design and what its check found, side by side where there is
// room, with a line between them that one can move.
import { useState, type CSSProperties, type ReactNode } from "react";
import { Divider, useKeptWidth, type Widths } from "./ui/Divider";

const narrowest = 320;
/** The text keeps as much beside it. */
const roomFor = (area: Element | null) =>
  Math.max(narrowest, (area?.clientWidth ?? innerWidth) - narrowest);

export function WorkArea({
  text,
  results,
}: {
  text: ReactNode;
  results: ReactNode;
}) {
  const [area, setArea] = useState<HTMLElement | null>(null);
  const [half, setHalf] = useState(narrowest);
  const widths: Widths = {
    key: "pymtheg.results",
    narrowest,
    widest: () => roomFor(area),
  };
  const [width, setWidth] = useKeptWidth(widths);
  return (
    <div
      className="work-area"
      ref={(element) => {
        if (!element) return;
        setArea(element);
        const room = new ResizeObserver(() =>
          setHalf(Math.round(element.clientWidth / 2)),
        );
        room.observe(element);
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
        width={width ?? half}
        setWidth={setWidth}
      />
      {results}
    </div>
  );
}
