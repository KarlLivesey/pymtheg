// SPDX-License-Identifier: MIT
// The parameterised machine form: fixed sizes (`machine Pool(workers: Nat
// = 3)`) and the "repeat for each" index binders of an event or safety rule
// (`event start(w in workers)`).
import { Button } from "./ui/Button";

type Binder = { name: string; size: string };

export function MachineForEach({
  label,
  value,
  sizes,
  onChange,
}: {
  /** "Event 2" or "Safety rule 1": prefixes every control's label. */
  label: string;
  value: Binder[] | undefined;
  /** Declared size names. */
  sizes: string[];
  onChange: (value: Binder[] | undefined) => void;
}) {
  const binders = value ?? [];
  const set = (next: Binder[]) => onChange(next.length ? next : undefined);
  if (!sizes.length && !binders.length) return null;
  return (
    <div className="machine-for-each">
      {binders.map((binder, index) => (
        <div className="machine-update" key={index}>
          <label>
            {label} repeats for each
            <input
              maxLength={120}
              value={binder.name}
              placeholder="For example, w"
              onChange={(e) =>
                set(
                  binders.map((b, i) =>
                    i === index ? { ...b, name: e.target.value } : b,
                  ),
                )
              }
            />
          </label>
          <label>
            {label} index {index + 1} ranges over
            <select
              aria-label={`${label} index ${index + 1} ranges over`}
              value={binder.size}
              onChange={(e) =>
                set(
                  binders.map((b, i) =>
                    i === index ? { ...b, size: e.target.value } : b,
                  ),
                )
              }
            >
              <option value="">Choose size</option>
              {binder.size && !sizes.includes(binder.size) && (
                <option value={binder.size}>
                  {binder.size} (no longer declared)
                </option>
              )}
              {sizes.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="button"
            onClick={() => set(binders.filter((_, i) => i !== index))}
          >
            Remove {label} index {index + 1}
          </Button>
        </div>
      ))}
      <Button
        type="button"
        disabled={binders.length >= 4 || !sizes.length}
        onClick={() =>
          set([
            ...binders,
            { name: ["w", "a", "b", "c"][binders.length]!, size: sizes[0]! },
          ])
        }
      >
        Repeat {label} for each copy
      </Button>
    </div>
  );
}

type Size = { name: string; value: string };
/** The optional "How many copies?" section: named fixed sizes. */
export function MachineSizes({
  value,
  onChange,
  focus,
}: {
  value: Size[];
  onChange: (value: Size[]) => void;
  /** Focus the control with this data-machine-focus after the change. */
  focus: (target: string) => void;
}) {
  const nextName = (names: string[], base: string) => {
    let index = 2;
    if (!names.includes(base)) return base;
    while (names.includes(base + index)) index++;
    return base + index;
  };
  return (
    <>
      <h3>How many copies?</h3>
      <p>
        Optional. Name a size, such as <code>workers</code> set to 3, to keep
        one value per worker and write each event once for every worker. Sizes
        are fixed for each check.
      </p>
      {value.map((size, index) => (
        <div className="machine-update" key={index}>
          <label>
            Size {index + 1} name
            <input
              data-machine-focus={`size-${index}`}
              maxLength={120}
              value={size.name}
              onChange={(e) =>
                onChange(
                  value.map((s, i) =>
                    i === index ? { ...s, name: e.target.value } : s,
                  ),
                )
              }
            />
          </label>
          <label>
            Size {index + 1} count
            <input
              maxLength={30}
              inputMode="numeric"
              value={size.value}
              onChange={(e) =>
                onChange(
                  value.map((s, i) =>
                    i === index ? { ...s, value: e.target.value } : s,
                  ),
                )
              }
            />
          </label>
          <Button
            type="button"
            onClick={() => {
              focus("add-size");
              onChange(value.filter((_, i) => i !== index));
            }}
          >
            Remove size {index + 1}
          </Button>
        </div>
      ))}
      <Button
        type="button"
        data-machine-focus="add-size"
        disabled={value.length >= 10}
        onClick={() => {
          focus(`size-${value.length}`);
          onChange([
            ...value,
            {
              name: nextName(
                value.map((s) => s.name),
                "workers",
              ),
              value: "2",
            },
          ]);
        }}
      >
        Add size
      </Button>
    </>
  );
}
