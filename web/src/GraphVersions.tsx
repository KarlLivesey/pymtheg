// SPDX-License-Identifier: MIT
import { useState, type RefObject } from "react";
import { GraphReadError } from "./GraphReadError";
import type { PlanStatus } from "./code-graph-plan";
import { usePanelRead } from "./usePanelRead";

type VersionPage = Pick<PlanStatus, "versions" | "versionsTotal">;

/** Browsing a page of choices leaves the graph at its selected version. */
export function GraphVersions({
  plan,
  selected,
  select,
  onChoose,
}: {
  plan: PlanStatus;
  selected: string;
  select: RefObject<HTMLSelectElement | null>;
  onChoose: (id: string) => void;
}) {
  const [offset, setOffset] = useState(0);
  const size = plan.versions.length;
  const read = usePanelRead<VersionPage>(
    offset ? "code-graph/versions?offset=" + offset : "",
    plan.versionsTotal,
  );
  const page = offset ? read.data : plan;
  const choices = page?.versions ?? [];
  const current = plan.versions.find((v) => v.id === selected) ?? plan.version;
  const total = page?.versionsTotal ?? plan.versionsTotal;
  function browse(start: number) {
    setOffset(start);
    select.current?.focus();
  }
  return (
    <>
      <label>
        As of{" "}
        <select
          ref={select}
          value={selected}
          onChange={(e) => onChoose(e.target.value)}
        >
          {!choices.some((v) => v.id === selected) && (
            <option value={selected}>
              {current?.id === selected ? current.title || selected : selected}
            </option>
          )}
          {choices.map((v) => (
            <option key={v.id} value={v.id}>
              {v.title || v.id} ({v.status})
            </option>
          ))}
        </select>
      </label>
      {total > size && (
        <>
          <button disabled={!offset} onClick={() => browse(offset - size)}>
            Newer versions
          </button>
          <button
            disabled={!page || offset + size >= total}
            onClick={() => browse(offset + size)}
          >
            Older versions
          </button>
          <span role="status">
            {page
              ? `${offset + 1}–${offset + choices.length} of ${total}`
              : read.error
                ? ""
                : "Loading versions…"}
          </span>
          <GraphReadError
            error={read.error}
            label="Retry versions"
            retry={read.retry}
          />
        </>
      )}
    </>
  );
}
