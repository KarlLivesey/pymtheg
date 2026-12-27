// SPDX-License-Identifier: MIT
// Why code is as it is: of a symbol in Code, and of the code a record is
// linked to, below its link.
import { useState } from "react";
import type { NodeDetail } from "../../../src/studio/code-graph-detail";
import { aboutOf } from "./asked-about";
import { useWhy, WhyPart } from "./WhyPart";

export function WhyOfSymbol({
  id,
  detail: { name, file },
  round,
}: {
  id: string;
  detail: NodeDetail;
  round: string;
}) {
  const [again, setAgain] = useState(0);
  const read = useWhy(id, `${round} ${again}`);
  return (
    <WhyPart
      read={read}
      title={name}
      about={read.value ? aboutOf(read.value) : { of: "file", path: file }}
      onAgain={() => setAgain((n) => n + 1)}
    />
  );
}

export function WhyOfLink({
  symbol,
  name,
  record,
  round,
}: {
  symbol: string;
  name: string;
  /** The record it is linked to: what one asks here is asked of that. */
  record: string;
  round: number;
}) {
  const [again, setAgain] = useState(0);
  const read = useWhy(symbol, round + again);
  return (
    <div className="why-below">
      <WhyPart
        read={read}
        title={name}
        about={{ of: "record", id: record }}
        heading={null}
        onAgain={() => setAgain((n) => n + 1)}
      />
    </div>
  );
}
