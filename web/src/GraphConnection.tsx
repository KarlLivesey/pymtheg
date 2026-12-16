// SPDX-License-Identifier: MIT
import { useRef, useState } from "react";
import type { PlanVersionItem } from "../../src/architecture/plan-versions-store";
import { planConnectionKinds } from "../../src/architecture/schema";
import { RecordPicker } from "./RecordPicker";
import { isComposing } from "./search-keys";

export interface Choice {
  kind: string;
  to: string;
  /** A record chosen by search can be outside the current level. */
  picked?: string;
}

export const connectionInput = ({ kind, to }: Choice) =>
  to ? { connect: { kind, to } } : {};

export function Connect({
  items,
  value,
  onChange,
  self,
  disabled,
  missing = false,
}: {
  disabled: boolean;
  missing?: boolean;
  self?: string;
  items: PlanVersionItem[];
  value: Choice;
  onChange: (value: Choice) => void;
}) {
  const [searching, setSearching] = useState(false);
  const select = useRef<HTMLSelectElement>(null);
  // A search left open on submit must not reclaim focus after the save.
  if (disabled && searching) setSearching(false);
  // A record linked to several children still has just one ID.
  const choices = new Map(items.map((i) => [i.item, i.title]));
  if (value.picked && !choices.has(value.to))
    choices.set(value.to, value.picked);
  return (
    <div className="code-graph-connect">
      <select
        disabled={disabled}
        aria-label="How it connects"
        value={value.kind}
        onChange={(e) => onChange({ ...value, kind: e.target.value })}
      >
        {planConnectionKinds.map((kind) => (
          <option key={kind} value={kind}>
            {kind.replaceAll("-", " ")}
          </option>
        ))}
      </select>
      <select
        ref={select}
        disabled={disabled}
        aria-label="Planned record it connects to"
        value={value.to}
        onChange={(e) => onChange({ kind: value.kind, to: e.target.value })}
      >
        <option value="">(nothing)</option>
        {missing && (
          <option disabled value={value.to}>
            {value.to} (unavailable)
          </option>
        )}
        {[...choices].map(([id, title]) => (
          <option key={id} value={id}>
            {id} {title}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="text-link"
        disabled={disabled}
        aria-expanded={searching}
        onClick={() => setSearching(!searching)}
      >
        {searching ? "Close search" : "Search all planning records"}
      </button>
      {searching && (
        <div
          className="code-graph-target-search"
          onKeyDown={(e) => {
            if (isComposing(e)) return;
            if (e.key === "Enter" && e.target instanceof HTMLInputElement)
              e.preventDefault();
            if (e.key === "Escape") {
              setSearching(false);
              select.current?.focus();
            }
          }}
        >
          <RecordPicker
            autoFocus
            label="Search planning records"
            scope="planning"
            exclude={self ? ["plan:" + self] : []}
            onPick={(record) => {
              const to = record.id.replace(/^plan:/, "");
              onChange({ kind: value.kind, to, picked: record.name || to });
              setSearching(false);
              select.current?.focus();
            }}
          />
        </div>
      )}
    </div>
  );
}
