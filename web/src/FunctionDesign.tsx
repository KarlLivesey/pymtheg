// SPDX-License-Identifier: MIT
import {
  functionDesignOf,
  type FunctionDesign,
} from "../../src/architecture/function-design";
import { planTextLimit, type PlanItem } from "../../src/architecture/schema";
import "./function-design.css";

const fields = [
  ["why", "Why it exists", "What problem does this solve?"],
  ["inputs", "Inputs", "Names, types and required conditions"],
  ["outputs", "Outputs", "Results, types and side effects"],
  ["failures", "What can go wrong", "Errors and when they occur"],
  ["recovery", "Recovery", "How the function or caller responds"],
] as const;

export function FunctionDesignFields({
  item,
  onChange,
}: {
  item: PlanItem;
  onChange: (value: FunctionDesign | undefined) => void;
}) {
  const design = functionDesignOf(item);
  if (!design && item.kind !== "function" && item.kind !== "method")
    return null;
  if (!design && item.functionDesign !== undefined)
    return (
      <p>
        Existing custom functionDesign data is preserved. View it in the
        structured record.
      </p>
    );
  function edit(key: keyof FunctionDesign, value: string) {
    const next = { ...design };
    if (value) next[key] = value;
    else delete next[key];
    onChange(Object.keys(next).length ? next : undefined);
  }
  return (
    <div className="function-design">
      {fields.map(([key, label, hint]) => (
        <label key={key}>
          {label}
          <textarea
            rows={2}
            maxLength={planTextLimit}
            placeholder={hint}
            value={design?.[key] ?? ""}
            onChange={(e) => edit(key, e.target.value)}
          />
        </label>
      ))}
    </div>
  );
}

export function FunctionDesignSummary({
  design,
}: {
  design: FunctionDesign | undefined;
}) {
  if (!design) return null;
  return (
    <div className="function-design">
      {fields.map(
        ([key, label]) =>
          design[key]?.trim() && (
            <div
              key={key}
              className={key === "why" ? "function-purpose" : undefined}
            >
              <h3>{label}</h3>
              <div className="design-note">{design[key]}</div>
            </div>
          ),
      )}
    </div>
  );
}
