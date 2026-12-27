// SPDX-License-Identifier: MIT
// Why code is as it is: of a symbol in Code, and of the code a record is
// linked to, below its link.
import { useState } from "react";
import type { NodeDetail } from "../../../src/studio/code-graph-detail";
import { useWhy, WhyPart } from "./WhyPart";

export function WhyOfSymbol({
  id,
  detail: { name, file, line, source },
  round,
}: {
  id: string;
  detail: NodeDetail;
  round: string;
}) {
  const [again, setAgain] = useState(0);
  const read = useWhy(id, `${round} ${again}`);
  // A line is found again by its words.
  const text = source?.text.split("\n", 1)[0]!.trim().slice(0, 500);
  return (
    <WhyPart
      read={read}
      title={name}
      about={{
        of: "file",
        path: file,
        ...(line ? { line, ...(text ? { text } : {}) } : {}),
      }}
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
