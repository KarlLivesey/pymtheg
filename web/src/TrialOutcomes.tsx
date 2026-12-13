// SPDX-License-Identifier: MIT
import type { SymbolView } from "../../src/studio/protocol";
import type { ValueShape } from "../../src/studio/shapes";
import { initialValue, ValueInput } from "./ValueInput";

type Choice = { name: string; shape: ValueShape; bound: string | undefined };

export function outcomeChoices(operations: SymbolView[]): Choice[] {
  // Scope keys are names. A choice must identify a single reachable operation.
  const counts = new Map<string, number>();
  for (const { name } of operations)
    counts.set(name, (counts.get(name) ?? 0) + 1);
  const choices: Choice[] = [];
  for (const { name, callable } of operations) {
    if (!callable || callable.protocol || counts.get(name) !== 1) continue;
    const shape = callable.result;
    if (
      shape.kind !== "unit" &&
      shape.kind !== "resource" &&
      shape.kind !== "unsupported"
    )
      choices.push({ name, shape, bound: callable.resultBound });
  }
  return choices;
}

export function TrialOutcomes({
  choices,
  chosen,
  onChange,
}: {
  choices: Choice[];
  chosen: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
}) {
  const count = Object.keys(chosen).length;
  return (
    <details className="trial-outcomes">
      <summary>
        Choose operation outcomes{count > 0 && ` (${count} selected)`}
      </summary>
      <p>Use the same result each time the operation runs in this trial.</p>
      {choices.map(({ name, shape, bound }) => {
        const enabled = Object.hasOwn(chosen, name);
        return (
          <div key={name}>
            <label>
              <input
                type="checkbox"
                checked={enabled}
                onChange={(event) => {
                  if (event.target.checked)
                    return onChange({ ...chosen, [name]: initialValue(shape) });
                  const next = { ...chosen };
                  delete next[name];
                  onChange(next);
                }}
              />
              Set outcome for {name}
            </label>
            {enabled && (
              <ValueInput
                shape={shape}
                bound={bound}
                value={chosen[name]}
                label={"Outcome for " + name}
                onChange={(value) => onChange({ ...chosen, [name]: value })}
              />
            )}
          </div>
        );
      })}
    </details>
  );
}
