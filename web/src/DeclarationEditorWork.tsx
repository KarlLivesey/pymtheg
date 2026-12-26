// SPDX-License-Identifier: MIT
import type { NewDeclaration } from "../../src/editing/declaration-data";
import { Button } from "./ui/Button";

type Operation = Extract<NewDeclaration, { kind: "operation" }>;

// Optional work summaries and atomicity assumptions for an operation.
export function DeclarationEditorWork({
  declaration,
  change,
}: {
  declaration: Operation;
  change: (value: NewDeclaration) => void;
}) {
  return (
    <details className="declaration-assumptions">
      <summary>Work summaries and atomicity (optional assumptions)</summary>
      <p>
        Leave work unspecified if you do not know it yet. A summary is a
        declared assumption, not a measurement.
      </p>
      {declaration.costs.map((cost, i) => (
        <div className="interface-field" key={i}>
          <label>
            Work {i + 1} metric
            <input
              maxLength={120}
              value={cost.metric}
              onChange={(e) =>
                change({
                  ...declaration,
                  costs: declaration.costs.map((c, j) =>
                    i === j ? { ...c, metric: e.target.value } : c,
                  ),
                })
              }
            />
          </label>
          <label>
            Work {i + 1} count
            <input
              inputMode="numeric"
              maxLength={30}
              value={cost.count}
              onChange={(e) =>
                change({
                  ...declaration,
                  costs: declaration.costs.map((c, j) =>
                    i === j ? { ...c, count: e.target.value } : c,
                  ),
                })
              }
            />
          </label>
          <label>
            Work {i + 1} meaning
            <select
              aria-label={`Work ${i + 1} meaning`}
              value={cost.quality}
              onChange={(e) =>
                change({
                  ...declaration,
                  costs: declaration.costs.map((c, j) =>
                    i === j
                      ? {
                          ...c,
                          quality: e.target.value as "exact" | "upper",
                        }
                      : c,
                  ),
                })
              }
            >
              <option value="exact">Exactly this much</option>
              <option value="upper">At most this much</option>
            </select>
          </label>
          <Button
            type="button"
            onClick={() =>
              change({
                ...declaration,
                costs: declaration.costs.filter((_, j) => i !== j),
              })
            }
          >
            Remove work summary {i + 1}
          </Button>
        </div>
      ))}
      <Button
        type="button"
        disabled={declaration.costs.length >= 20}
        onClick={() =>
          change({
            ...declaration,
            costs: [
              ...declaration.costs,
              { metric: "calls", count: "1", quality: "exact" },
            ],
          })
        }
      >
        Add work summary
      </Button>
      <label>
        <input
          type="checkbox"
          checked={declaration.atomic}
          onChange={(e) => change({ ...declaration, atomic: e.target.checked })}
        />
        Assume the operation finishes atomically
      </label>
      <p>
        Only choose atomicity if intermediate effects cannot be observed.
        Otherwise leave it unchecked and model uncertainty explicitly.
      </p>
    </details>
  );
}
