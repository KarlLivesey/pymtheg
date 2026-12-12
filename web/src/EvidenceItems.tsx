// SPDX-License-Identifier: MIT
import { useRef } from "react";
import { displayProjectPaths } from "../../src/shared/display-paths";
import { useAnalysisPage } from "./AnalysisList";

export function EvidenceItems({
  rows,
  kind,
  propertyId,
  projectRoot,
  initialRow = 0,
  side,
}: {
  rows: string[];
  kind: "Assumptions" | "Obligations";
  propertyId: string;
  projectRoot: string;
  initialRow?: number;
  side?: "Previous" | "Current" | undefined;
}) {
  const list = useRef<HTMLDivElement>(null);
  const pageSize = kind === "Assumptions" ? 30 : 20;
  const { page, pager, start } = useAnalysisPage({
    rows,
    pageSize,
    initialRow,
    label: `${side ? side + " " : ""}${kind} for ${displayProjectPaths(propertyId, projectRoot)}`,
    onMove: () => list.current?.scrollIntoView({ block: "start" }),
  });
  return (
    <div ref={list} className="evidence-items">
      {pager}
      <ul className={kind === "Obligations" ? "obligations" : undefined}>
        {page.map((item, i) => (
          <li key={start + i}>{displayProjectPaths(item, projectRoot)}</li>
        ))}
      </ul>
    </div>
  );
}
