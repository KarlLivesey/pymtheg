// SPDX-License-Identifier: MIT
// Where a new record goes, and choosing another place: its group and whether it
// is in the open version. Nothing is to be chosen where none is open.
import { useId } from "react";
import type { NewPlace } from "../../../src/architecture/draft";
import { versionName } from "../../../src/shared/project-sentence";
import type { WhereNew } from "./useWhereNew";

export function WhereNewGoes({
  where: { version, groups, group: besideIt },
  place: { isPlanned, group = besideIt },
  onChange,
  inForm = false,
}: {
  where: WhereNew;
  place: Pick<NewPlace, "isPlanned" | "group">;
  onChange: (change: Pick<Partial<NewPlace>, "isPlanned" | "group">) => void;
  /** Among other fields with a label each, not in a line of words. */
  inForm?: boolean;
}) {
  const list = useId();
  if (!version) return null;
  const inGroup = isPlanned && (
    <label>
      {inForm ? "Group" : "in "}
      <input
        className={inForm ? "text-input" : undefined}
        aria-label="Group"
        list={list}
        placeholder={group === undefined ? "…" : "no group"}
        maxLength={120}
        value={group ?? ""}
        onChange={({ target }) => onChange({ group: target.value })}
      />
    </label>
  );
  const inVersion = (
    <select
      aria-label="Version"
      value={isPlanned ? "open" : ""}
      onChange={({ target }) => onChange({ isPlanned: !!target.value })}
    >
      <option value="open">{versionName(version)}</option>
      <option value="">No version yet</option>
    </select>
  );
  return (
    <>
      {inForm ? (
        <>
          <label>Version{inVersion}</label>
          {inGroup}
        </>
      ) : (
        <>
          {inGroup}
          {inVersion}
        </>
      )}
      <datalist id={list}>
        {groups.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>
  );
}
