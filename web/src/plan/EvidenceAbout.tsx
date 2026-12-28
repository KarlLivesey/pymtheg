// SPDX-License-Identifier: MIT
// Which saved version of the plan a record's evidence is about: the one that
// was seen when it was written, unless one says another.
import { moment } from "../home/moment";

export interface SavedVersion {
  id: string;
  label: string;
  created: string;
}

export function EvidenceAbout({
  value,
  revisions,
  waits,
  onKeep,
}: {
  value: string;
  revisions: readonly SavedVersion[];
  /** Why it cannot be changed now. */
  waits: string | undefined;
  onKeep: (next: string, was: string) => void;
}) {
  const isKnown = revisions.some(({ id }) => id === value);
  return (
    <label className="evidence-about" data-field="evidenceRevision">
      About the plan as it was{" "}
      <select
        className="in-place-choice"
        aria-label="Version its evidence is about"
        disabled={!!waits}
        title={waits}
        value={value}
        onChange={({ target }) => onKeep(target.value, value)}
      >
        {!value && <option value="">not said when</option>}
        {value && !isKnown && (
          <option value={value}>earlier, {value.slice(0, 8)}</option>
        )}
        {revisions.map(({ id, label, created }) => (
          <option key={id} value={id}>
            {moment(created)}: {label}
          </option>
        ))}
      </select>
    </label>
  );
}
