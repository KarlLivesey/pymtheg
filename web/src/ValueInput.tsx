// SPDX-License-Identifier: MIT
// Recursive value controls shared by trials, replay copies and scenario examples.
import { useId, useRef, type ReactNode } from "react";
import type { ValueShape } from "../../src/studio/shapes";
import { integerLessThan } from "../../src/editing/numeric-range";
import { mapInputEntries } from "../../src/behaviour/map-input";
import { object as record } from "./app-helpers";

export function initialValue(shape: ValueShape): unknown {
  switch (shape.kind) {
    case "bool":
      return false;
    case "int":
    case "nat":
      if (shape.range) {
        if (integerLessThan("0", shape.range.min)) return shape.range.min;
        if (integerLessThan(shape.range.max, "0")) return shape.range.max;
      }
      return "0";
    case "string":
      return "";
    case "unit":
    case "resource":
    case "unsupported":
      return null;
    case "list":
    case "set":
    case "map":
      return [];
    case "record":
      return Object.fromEntries(
        shape.fields.map((f) => [f.name, initialValue(f.shape)]),
      );
    case "tagged": {
      const v = shape.variants[0];
      return v
        ? {
            tag: v.tag,
            ...(v.payload ? { value: initialValue(v.payload) } : {}),
          }
        : null;
    }
  }
}
/** Availability of value controls, never a semantic correctness judgement. */
export function canEnterValue(shape: ValueShape, value: unknown): boolean {
  switch (shape.kind) {
    case "unsupported":
    case "resource":
      return false;
    case "record":
      return (
        record(value) &&
        shape.fields.every((f) => canEnterValue(f.shape, value[f.name]))
      );
    case "list":
    case "set":
      return (
        Array.isArray(value) &&
        value.every((item) => canEnterValue(shape.item, item))
      );
    case "map":
      return (
        mapInputEntries(value, shape.key.kind === "string")?.every(
          ([key, item]) =>
            canEnterValue(shape.key, key) && canEnterValue(shape.value, item),
        ) ?? false
      );
    case "tagged": {
      const variant = record(value)
        ? shape.variants.find((v) => v.tag === value.tag)
        : undefined;
      return (
        !!variant &&
        (!variant.payload ||
          canEnterValue(
            variant.payload,
            record(value) ? value.value : undefined,
          ))
      );
    }
    default:
      return true;
  }
}
type ValueInputProps = {
  shape: ValueShape;
  value: unknown;
  label: string;
  bound?: string | undefined;
  fields?: { path: string; bounds: Record<string, string> } | undefined;
  onChange: (v: unknown) => void;
};

/** A label around several controls would rename or activate the first one. */
export function ValueField({
  caption,
  ...input
}: ValueInputProps & { caption: ReactNode }) {
  const { kind } = input.shape;
  const content = (
    <>
      {caption}
      <ValueInput {...input} />
    </>
  );
  if (kind === "bool" || kind === "int" || kind === "nat" || kind === "string")
    return <label>{content}</label>;
  return (
    <div className="value-group" role="group" aria-label={input.label}>
      {content}
    </div>
  );
}

export function ValueInput({
  shape,
  value,
  label,
  bound,
  fields,
  onChange,
}: ValueInputProps) {
  if (shape.kind === "unsupported")
    return (
      <p role="alert">
        {shape.label}. You can still check this source or try another entry.
      </p>
    );
  if (shape.kind === "resource")
    return (
      <p className="muted">
        A {shape.label} handle is created by its declared contract.
      </p>
    );
  if (shape.kind === "unit")
    return <span className="muted">unit — no payload</span>;
  if (shape.kind === "bool")
    return (
      <select
        aria-label={label}
        value={String(value === true)}
        onChange={(e) => onChange(e.target.value === "true")}
      >
        <option value="false">false</option>
        <option value="true">true</option>
      </select>
    );
  if (shape.kind === "int" || shape.kind === "nat" || shape.kind === "string")
    return (
      <TextInput
        shape={shape}
        value={value}
        label={label}
        bound={shape.kind === "string" ? undefined : bound}
        onChange={onChange}
      />
    );
  if (shape.kind === "record")
    return (
      <div className="record-value">
        {shape.fields.map((field) => {
          const nested = fields && {
            ...fields,
            path: `${fields.path}.${field.name}`,
          };
          return (
            <ValueField
              key={field.name}
              bound={nested?.bounds[nested.path]}
              fields={nested}
              caption={
                <>
                  {field.name} <small>{field.shape.label}</small>
                </>
              }
              shape={field.shape}
              value={
                record(value) ? value[field.name] : initialValue(field.shape)
              }
              label={`${label} / ${field.name}`}
              onChange={(v) =>
                onChange({ ...(record(value) ? value : {}), [field.name]: v })
              }
            />
          );
        })}
      </div>
    );
  if (shape.kind === "list" || shape.kind === "set")
    return (
      <CollectionInput<unknown>
        kind={shape.kind}
        bound={bound}
        label={label}
        values={Array.isArray(value) ? value : []}
        initial={() => initialValue(shape.item)}
        onChange={onChange}
      >
        {(item, name, update) => (
          <ValueInput
            shape={shape.item}
            label={name}
            value={item}
            onChange={update}
          />
        )}
      </CollectionInput>
    );
  if (shape.kind === "map") {
    const entries = mapInputEntries(value, shape.key.kind === "string");
    if (!entries)
      return (
        <p role="alert">
          Use key and value pairs for {label} in Advanced scope JSON.
        </p>
      );
    return (
      <CollectionInput<[unknown, unknown]>
        kind="map"
        bound={bound}
        label={label}
        values={entries}
        initial={() => [initialValue(shape.key), initialValue(shape.value)]}
        onChange={onChange}
      >
        {([key, item], name, update) => (
          <div className="record-value">
            <ValueField
              caption="Key"
              shape={shape.key}
              value={key}
              label={`${name} / key`}
              onChange={(next) => update([next, item])}
            />
            <ValueField
              caption="Value"
              shape={shape.value}
              value={item}
              label={`${name} / value`}
              onChange={(next) => update([key, next])}
            />
          </div>
        )}
      </CollectionInput>
    );
  }
  if (shape.kind !== "tagged") return <p>Unsupported value shape.</p>;
  const tag =
    typeof value === "string"
      ? value
      : record(value) && typeof value.tag === "string"
        ? value.tag
        : (shape.variants[0]?.tag ?? "");
  const variant = shape.variants.find((v) => v.tag === tag);
  return (
    <div className="tagged-value">
      <select
        aria-label={`${label} / outcome`}
        value={tag}
        onChange={(e) => {
          const next = shape.variants.find((v) => v.tag === e.target.value)!;
          onChange({
            tag: next.tag,
            ...(next.payload ? { value: initialValue(next.payload) } : {}),
          });
        }}
      >
        {shape.variants.map((v) => (
          <option key={v.tag}>{v.tag}</option>
        ))}
      </select>
      {variant?.payload && (
        <ValueInput
          shape={variant.payload}
          bound={variant.inheritsBound ? bound : undefined}
          value={record(value) ? value.value : initialValue(variant.payload)}
          label={`${label} / ${tag}`}
          onChange={(next) => onChange({ tag, value: next })}
        />
      )}
    </div>
  );
}

function integerHint(shape: ValueShape, text: string, bound?: string) {
  if (shape.kind !== "nat" && shape.kind !== "int") return;
  const range = shape.range;
  const complete = /^-?\d+$/.test(text);
  if (!range) {
    if (bound === undefined) return;
    const invalid = complete && integerLessThan(bound, text);
    return {
      invalid,
      message: invalid
        ? `Too large. Enter at most ${bound}`
        : `At most ${bound}`,
    };
  }
  const { min } = range;
  const max =
    bound !== undefined && integerLessThan(bound, range.max)
      ? bound
      : range.max;
  if (integerLessThan(max, min))
    return {
      invalid: true,
      message: `No value fits. Minimum ${min} exceeds bound ${max}.`,
    };
  const invalid =
    complete && (integerLessThan(text, min) || integerLessThan(max, text));
  const limits = min === max ? min : `${min} to ${max}`;
  return {
    invalid,
    message: invalid ? `Out of range. Enter ${limits}` : `Enter ${limits}`,
  };
}

function TextInput({ shape, value, label, bound, onChange }: ValueInputProps) {
  const hint = useId();
  const text =
    typeof value === "string" || typeof value === "number" ? String(value) : "";
  const numeric = shape.kind !== "string";
  const guidance = integerHint(shape, text, bound);
  const input = (
    <input
      className="text-input"
      aria-label={label}
      aria-describedby={guidance ? hint : undefined}
      aria-invalid={guidance?.invalid || undefined}
      ref={(input) =>
        input?.setCustomValidity(guidance?.invalid ? guidance.message : "")
      }
      value={text}
      onChange={(e) => onChange(e.target.value)}
      required={numeric}
      inputMode={numeric ? "numeric" : undefined}
      pattern={
        numeric ? (shape.kind === "nat" ? "[0-9]+" : "-?[0-9]+") : undefined
      }
    />
  );
  if (!guidance) return input;
  return (
    <span className="bounded-number">
      {input}
      <small id={hint} aria-live="polite">
        {guidance.message}
      </small>
    </span>
  );
}

/** Focus the next editable value, never the Remove button that took its place. */
export function useValueFocus() {
  const target = useRef<number | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  function focus(index: number) {
    target.current = index;
  }
  function afterRemove(index: number, remaining: number) {
    if (remaining) focus(Math.min(index, remaining - 1));
    else add.current?.focus();
  }
  function attach(index: number, element: HTMLDivElement | null) {
    if (!element || target.current !== index) return;
    target.current = null;
    const field = element.querySelector<HTMLElement>(
      "input, select, .list-value button[aria-disabled=false]",
    );
    (field ?? element.querySelector("strong") ?? add.current)?.focus();
  }
  return { add, focus, afterRemove, attach };
}

function CollectionInput<T>({
  kind,
  bound,
  label,
  values,
  initial,
  onChange,
  children,
}: {
  kind: "list" | "set" | "map";
  bound: string | undefined;
  label: string;
  values: T[];
  initial: () => T;
  onChange: (next: T[]) => void;
  children: (value: T, label: string, update: (next: T) => void) => ReactNode;
}) {
  const item = { list: "item", set: "element", map: "entry" }[kind];
  const plural = kind === "map" ? "entries" : item + "s";
  const summary = useId();
  const { add, afterRemove, attach } = useValueFocus();
  const atBound = bound !== undefined && values.length >= Number(bound);
  const full = atBound || values.length >= 50;
  return (
    <div className="list-value">
      <p className="muted" id={summary} aria-live="polite">
        {values.length === 0
          ? `Empty ${kind}`
          : `${values.length} ${values.length === 1 ? item : plural}`}
        {bound !== undefined && ` · at most ${bound}`}
        {full && !atBound && " · form limit of 50 reached"}
        {kind === "set" && ". Enter each element once."}
        {kind === "map" && ". Enter each key once."}
      </p>
      {values.map((value, i) => (
        <div className="value-row" key={i} ref={(row) => attach(i, row)}>
          {children(value, `${label} / ${item} ${i + 1}`, (next) =>
            onChange(values.map((old, j) => (i === j ? next : old))),
          )}
          <button
            type="button"
            className="text-link"
            aria-label={`Remove ${label} ${item} ${i + 1}`}
            onClick={() => {
              const next = values.toSpliced(i, 1);
              afterRemove(i, next.length);
              onChange(next);
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        ref={add}
        type="button"
        className="button secondary"
        aria-describedby={summary}
        aria-disabled={full}
        onClick={() => {
          if (!full) onChange([...values, initial()]);
        }}
      >
        Add {kind} {item}
      </button>
    </div>
  );
}
