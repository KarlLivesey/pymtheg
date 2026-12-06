// SPDX-License-Identifier: MIT
import type {
  ArchitectureEntity,
  PlanItem,
  PlanLocation,
} from "../../src/architecture/schema";
import { RecordPicker } from "./RecordPicker";

/** Kinds that name code, or a store of data, usually say where they will live. */
const placedKinds = new Set([
  "module",
  "type",
  "interface",
  "function",
  "method",
  "field",
  "constant",
  "data-store",
]);

/** A record's place in the design: what it is part of, and where it will live. */
export function PlanStructureFields({
  item,
  entities,
  revision,
  onChange,
}: {
  item: PlanItem;
  entities: ArchitectureEntity[];
  revision: string;
  onChange: (next: (old: PlanItem) => PlanItem) => void;
}) {
  // Clearing a field removes it: optional record fields are absent, never undefined.
  const set =
    <K extends "parent" | "location">(key: K, value: PlanItem[K] | undefined) =>
    (old: PlanItem): PlanItem => {
      const next = { ...old };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    };
  const self = "plan:" + item.id;
  const parent = item.parent
    ? entities.find((e) => e.id === item.parent && !e.conflictOf)
    : undefined;
  const location = item.location ?? {};
  const setLocation = (key: keyof PlanLocation, value: string) => {
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(location))
      if (typeof v === "string" && k !== key) next[k] = v;
    if (value) next[key] = value;
    // A location needs at least one of path, symbol or signature.
    onChange(
      set(
        "location",
        Object.keys(next).length ? (next as PlanLocation) : undefined,
      ),
    );
  };
  return (
    <>
      <fieldset className="plan-parent">
        <legend>Part of</legend>
        <p>
          {item.parent
            ? parent
              ? `${parent.name} (${parent.kind.replaceAll("-", " ")})`
              : `${item.parent} (not found)`
            : "Not part of another record"}{" "}
          {item.parent && (
            <button
              type="button"
              className="text-link"
              onClick={() => onChange(set("parent", undefined))}
            >
              Not part of another record
            </button>
          )}
        </p>
        <RecordPicker
          label="Part of"
          scope="planning"
          revision={revision}
          exclude={[self]}
          placeholder="Search for the record this one is part of"
          onPick={(r) => onChange(set("parent", r.id))}
        />
      </fieldset>
      <details
        className="plan-location"
        open={placedKinds.has(item.kind) || !!item.location}
      >
        <summary>Where it will live in code</summary>
        <p className="muted">
          A plan, not a claim: what is built still comes from code links.
        </p>
        <div className="plan-form-grid">
          <label>
            Path
            <input
              className="text-input"
              aria-label="Location path"
              value={location.path ?? ""}
              placeholder="src/store/cart.ts"
              onChange={(e) => setLocation("path", e.target.value)}
            />
          </label>
          <label>
            Symbol
            <input
              className="text-input"
              aria-label="Location symbol"
              value={location.symbol ?? ""}
              placeholder="Cart.total"
              onChange={(e) => setLocation("symbol", e.target.value)}
            />
          </label>
        </div>
        <label>
          Signature
          <input
            className="text-input"
            aria-label="Location signature"
            value={location.signature ?? ""}
            maxLength={2000}
            placeholder="total(items: Item[]): number"
            onChange={(e) => setLocation("signature", e.target.value)}
          />
        </label>
      </details>
    </>
  );
}

/** What a stored record is part of, its parts, and where it will live. */
export function PlanStructureSummary({
  id,
  item,
  edges,
  byId,
  inspect,
}: {
  id: string;
  item: Record<string, unknown>;
  edges: readonly { from: string; to: string; kind: string }[];
  byId: Map<string, ArchitectureEntity>;
  inspect: (id: string) => Promise<void>;
}) {
  const parent = typeof item.parent === "string" ? item.parent : null;
  const parts = edges
    .filter((e) => e.kind === "part-of" && e.to === id)
    .map((e) => e.from);
  const location =
    item.location && typeof item.location === "object"
      ? (item.location as PlanLocation)
      : null;
  const name = (target: string) => byId.get(target)?.name ?? target;
  const open = (target: string) => (
    <button
      type="button"
      className="text-link"
      onClick={() => void inspect(target)}
    >
      {name(target)}
    </button>
  );
  if (!parent && !parts.length && !location) return null;
  return (
    <section aria-label="Place in the design">
      {parent && <p>Part of: {open(parent)}</p>}
      {!!parts.length && (
        <div>
          Parts:
          <ul>
            {parts.map((part) => (
              <li key={part}>{open(part)}</li>
            ))}
          </ul>
        </div>
      )}
      {location && (
        <p>
          Planned location:{" "}
          <code>
            {[location.path, location.symbol, location.signature]
              .filter(Boolean)
              .join(" · ")}
          </code>
        </p>
      )}
    </section>
  );
}
