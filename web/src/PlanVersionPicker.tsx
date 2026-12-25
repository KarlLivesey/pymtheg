// SPDX-License-Identifier: MIT
import { useId, useState, type RefObject } from "react";
import { GraphReadError } from "./GraphReadError";
import type { PlanVersionStatus } from "../../src/architecture/plan-version-status";
import { usePanelRead } from "./usePanelRead";
import { Button } from "./ui/Button";

type VersionPage = Pick<PlanVersionStatus, "versions" | "versionsTotal">;
type Choice = Pick<VersionPage["versions"][number], "id" | "title" | "status">;

/** Paging through the choices leaves the selected version in place. */
export function PlanVersionPicker({
  plan,
  selected,
  select,
  label,
  showId = false,
  onChoose,
}: {
  plan: VersionPage & { version: Choice | null };
  selected: string;
  select: RefObject<HTMLSelectElement | null>;
  label: string;
  showId?: boolean;
  onChoose: (id: string) => void;
}) {
  function describe(v: Choice) {
    const name = showId && v.title ? `${v.id} — ${v.title}` : v.title || v.id;
    return `${name} (${v.status})`;
  }
  const id = useId();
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
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        ref={select}
        value={selected}
        onChange={(e) => onChoose(e.target.value)}
      >
        {!choices.some((v) => v.id === selected) && (
          <option value={selected}>
            {current?.id === selected ? describe(current) : selected}
          </option>
        )}
        {choices.map((v) => (
          <option key={v.id} value={v.id}>
            {describe(v)}
          </option>
        ))}
      </select>
      {total > size && (
        <>
          <Button disabled={!offset} onClick={() => browse(offset - size)}>
            Newer versions
          </Button>
          <Button
            disabled={!page || offset + size >= total}
            onClick={() => browse(offset + size)}
          >
            Older versions
          </Button>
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
