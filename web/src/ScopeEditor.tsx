// SPDX-License-Identifier: MIT
import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ValueShape } from "../../src/studio/shapes";
import type { SymbolView } from "../../src/studio/protocol";
import { object as record } from "./app-helpers";
import { domainSource, nestedDomains } from "./scenario-domains";
import { initialValue, ValueInput } from "./ValueInput";

// Guided edits preserve the other examples, including nested records.
const ExampleValue = memo(function ExampleValue({
  name,
  index,
  shape,
  bound,
  fieldBounds,
  value,
  replace,
}: {
  name: string;
  index: number;
  shape: ValueShape;
  bound: string | undefined;
  fieldBounds: Record<string, string> | undefined;
  value: unknown;
  replace: (index: number, value: unknown) => void;
}) {
  return (
    <ValueInput
      shape={shape}
      bound={bound}
      fields={fieldBounds && { path: name, bounds: fieldBounds }}
      value={value}
      label={`${name} example ${index + 1}`}
      onChange={(next) => replace(index, next)}
    />
  );
});

function Domain({
  name,
  shape,
  bound,
  fieldBounds,
  domains,
  update,
  kind,
}: {
  name: string;
  shape: ValueShape;
  bound: string | undefined;
  fieldBounds?: Record<string, string> | undefined;
  domains: unknown;
  update: (name: string, values: unknown[] | undefined) => void;
  kind: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const focusExample = useRef<number | null>(null);
  const addExample = useRef<HTMLButtonElement>(null);
  const raw = record(domains) ? domains[name] : undefined;
  const values: unknown[] | undefined = Array.isArray(raw) ? raw : undefined;
  const active = values !== undefined;
  const full = active && values.length >= 100;
  const onChange = (next: unknown[] | undefined) => update(name, next);
  // An unchanged example must still edit the latest array and scope.
  const latest = useRef({ values, onChange });
  useLayoutEffect(() => {
    latest.current = { values, onChange };
  });
  const replace = useCallback((index: number, value: unknown) => {
    const current = latest.current;
    if (current.values) current.onChange(current.values.with(index, value));
  }, []);
  const source = domainSource(domains, name, shape, bound, fieldBounds);
  const parts = nestedDomains(name, shape, bound, fieldBounds);
  const boundedTag =
    shape.kind === "tagged"
      ? shape.variants.find((variant) => variant.inheritsBound)?.tag
      : undefined;
  return (
    <fieldset className="domain-card">
      <legend>
        {name}{" "}
        <span>
          {shape.label}
          {bound !== undefined && (
            <>
              {" "}
              · {boundedTag && `${boundedTag} `}at most {bound}
            </>
          )}
        </span>
      </legend>
      <p>
        {active
          ? "Explore these values."
          : source === "supplied"
            ? "Using nested examples."
            : typeof source === "object"
              ? source.problem
              : "Use every value allowed by the declared finite type."}
      </p>
      <label className="domain-toggle">
        <input
          type="checkbox"
          checked={active}
          onChange={(e) =>
            onChange(e.target.checked ? [initialValue(shape)] : undefined)
          }
        />
        Choose specific {kind}
      </label>
      {!active && parts.length > 0 && (
        <>
          <button
            type="button"
            className="text-link"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Hide" : "Choose"} examples by{" "}
            {shape.kind === "record" ? "field" : "payload"} for {name}
          </button>
          {expanded && (
            <>
              <p>
                {shape.kind === "record"
                  ? "Explore every combination of field values. Use whole records to keep values together."
                  : "Explore each outcome, including those without a payload."}
              </p>
              {parts.map((part) => (
                <Domain
                  key={part.name}
                  {...part}
                  fieldBounds={fieldBounds}
                  domains={domains}
                  update={update}
                  kind={kind}
                />
              ))}
            </>
          )}
        </>
      )}
      {active && (
        <>
          <div className="domain-values">
            {values.map((value, index) => (
              <div
                className="domain-example"
                key={index}
                ref={(row) => {
                  if (!row || focusExample.current !== index) return;
                  focusExample.current = null;
                  const field = row.querySelector<HTMLElement>(
                    "input, select, .list-value button[aria-disabled=false]",
                  );
                  (field ?? row.querySelector("strong"))?.focus();
                }}
              >
                <div className="example-heading">
                  <strong tabIndex={-1}>Example {index + 1}</strong>
                  <button
                    type="button"
                    className="text-link"
                    aria-label={`Duplicate ${name} example ${index + 1}`}
                    disabled={full}
                    onClick={() => {
                      focusExample.current = index + 1;
                      onChange(values.toSpliced(index + 1, 0, value));
                    }}
                  >
                    Duplicate
                  </button>
                  <button
                    type="button"
                    className="text-link"
                    aria-label={`Remove ${name} example ${index + 1}`}
                    onClick={() => {
                      const next = values.toSpliced(index, 1);
                      if (next.length) {
                        focusExample.current = Math.min(index, next.length - 1);
                      } else addExample.current?.focus();
                      onChange(next);
                    }}
                  >
                    Remove
                  </button>
                </div>
                <ExampleValue
                  name={name}
                  index={index}
                  shape={shape}
                  bound={bound}
                  fieldBounds={fieldBounds}
                  value={value}
                  replace={replace}
                />
              </div>
            ))}
          </div>
          <button
            ref={addExample}
            type="button"
            className="button secondary"
            disabled={full}
            onClick={() => {
              focusExample.current = values.length;
              onChange([...values, initialValue(shape)]);
            }}
          >
            Add example for {name}
          </button>
          {values.length === 0 && (
            <p role="alert">
              Choose at least one value, or turn off the explicit set.
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}

// Editing the seed, limits or scenario name leaves every example unchanged.
export const ScopeEditor = memo(function ScopeEditor({
  parsed,
  entry,
  operations,
  value,
  onChange,
}: {
  parsed: Record<string, unknown> | string;
  entry: SymbolView | undefined;
  operations: SymbolView[];
  value: string;
  onChange: (value: string | Record<string, unknown>) => void;
}) {
  const [advanced, setAdvanced] = useState(false);
  const invalid = typeof parsed === "string";
  const scope = invalid ? {} : parsed;
  const update = (
    group: "inputs" | "results",
    name: string,
    values: unknown[] | undefined,
  ) => {
    const old = record(scope[group]) ? scope[group] : {},
      next = { ...old };
    if (values === undefined) delete next[name];
    else next[name] = values;
    const result = { ...scope };
    if (Object.keys(next).length) result[group] = next;
    else delete result[group];
    onChange(result);
  };
  const domain = (
    group: "inputs" | "results",
    name: string,
    shape: ValueShape,
    bound?: string,
  ) => {
    const fieldBounds =
      group === "inputs" ? entry?.callable?.fieldBounds : undefined;
    return (
      <Domain
        key={group + name}
        domains={scope[group]}
        fieldBounds={fieldBounds}
        name={name}
        shape={shape}
        bound={bound}
        kind={group === "inputs" ? "inputs" : "outcomes"}
        update={(path, values) => update(group, path, values)}
      />
    );
  };
  return (
    <section className="scope-builder" aria-label="Scenario values">
      <h3>What should this scenario explore?</h3>
      {!entry && (
        <p>
          Check the source and select an entry to see its inputs and outcomes.
        </p>
      )}
      {entry?.kind === "machine" && (
        <>
          <p>
            This machine already declares its finite state ranges. Change those
            in the source to model a different system size.
          </p>
          <dl>
            {Object.entries(entry.machineDomains ?? {}).map(([name, bound]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{bound}</dd>
              </div>
            ))}
          </dl>
          {!invalid && entry.machineDomains && (
            <button
              type="button"
              className="text-link"
              onClick={() => {
                const next = {
                  assumptions: [],
                  ...scope,
                  domains: entry.machineDomains,
                };
                onChange(JSON.stringify(next, null, 2));
                setAdvanced(true);
              }}
            >
              Use source domains
            </button>
          )}
        </>
      )}
      {!invalid && entry?.callable && (
        <>
          <h4>Inputs to {entry.name}</h4>
          {entry.callable.parameters.length === 0 ? (
            <p className="muted">This flow has no input parameters.</p>
          ) : (
            entry.callable.parameters.map((p) =>
              domain("inputs", p.name, p.shape, p.bound),
            )
          )}
          <h4>External outcomes</h4>
          {operations.length === 0 ? (
            <p className="muted">
              No abstract operation results need to be chosen.
            </p>
          ) : (
            operations.map((op) =>
              op.callable?.protocol ? (
                <p key={op.id}>
                  <strong>{op.name}</strong>: outcomes come from its provider
                  protocol.
                </p>
              ) : (
                op.callable &&
                domain(
                  "results",
                  op.name,
                  op.callable.result,
                  op.callable.resultBound,
                )
              ),
            )
          )}
          <label>
            Maximum model states
            <input
              className="text-input"
              aria-label="Maximum model states"
              type="number"
              min="1"
              max="100000"
              value={
                typeof scope.maxStates === "number" ? scope.maxStates : 5000
              }
              onChange={(e) =>
                onChange(
                  JSON.stringify(
                    { ...scope, maxStates: Number(e.target.value) },
                    null,
                    2,
                  ),
                )
              }
            />
          </label>
          <p className="muted">
            Exhausting this construction budget is reported as incomplete. It
            never means the smaller model passed.
          </p>
        </>
      )}
      {invalid && <p role="alert">{parsed}</p>}
      <button
        type="button"
        className="text-link"
        onClick={() => setAdvanced((v) => !v)}
      >
        {advanced ? "Hide advanced scope" : "Advanced scope JSON"}
      </button>
      {(advanced || invalid) && (
        <label>
          Finite scope JSON
          <textarea
            aria-label="Finite scope JSON"
            className="scope-editor"
            value={value}
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
      )}
    </section>
  );
});
