// SPDX-License-Identifier: MIT
import type { TypeChoice } from "../../src/studio/type-choices";
import { wordsIn } from "./file-names";
import { InterfaceTypeEditor } from "./InterfaceTypeEditor";
import { identifierProblem } from "../../src/shared/names";
import { useState } from "react";
import { useDraftUpdate, type DraftUpdate } from "./useDraftUpdate";
import { type RecipeId, type RecipeOptions } from "../../src/editing/recipes";
import { appendInterfaceInput } from "../../src/editing/interface-builder";
import type {
  InterfaceType,
  InterfaceContext,
} from "../../src/editing/interface-builder";
import { Button } from "./ui/Button";
function definedTypes(values: InterfaceType[]) {
  const names = new Map<string, { name: string; kind: "record" | "choice" }>();
  const pending = [...values];
  while (pending.length) {
    const value = pending.pop()!;
    if (typeof value === "string") continue;
    switch (value.kind) {
      case "record":
        names.set(value.name, { name: value.name, kind: value.kind });
        pending.push(...value.fields.map((f) => f.type));
        break;
      case "choice":
        names.set(value.name, { name: value.name, kind: value.kind });
        pending.push(
          ...value.variants.flatMap((v) => (v.payload ? [v.payload] : [])),
        );
        break;
      case "result":
        pending.push(value.ok, value.error);
        break;
      case "list":
        pending.push(value.element);
        break;
      case "named":
        break;
    }
  }
  return [...names.values()];
}
export interface RecipeDraft {
  id: RecipeId;
  /** What it is about: its first line. */
  about: string;
  options: RecipeOptions;
  path: string;
  source: string;
  context?: InterfaceContext;
}
/** A design with what it is about as its first line. */
export const aboutFirst = (about: string, source: string) =>
  wordsIn(about) ? `// ${wordsIn(about)}\n\n${source}` : source;
export function RecipeFields({
  id,
  options,
  onChange,
  projectTypes = [],
  allowModes = false,
}: {
  id: RecipeId;
  options: RecipeOptions;
  onChange: DraftUpdate<RecipeOptions>;
  allowModes?: boolean;
  projectTypes?: {
    name: string;
    kind: "record" | "choice" | "resource";
    symbolId?: string;
    file?: string;
  }[];
}) {
  const update = useDraftUpdate(options, onChange);
  const [part, setPart] = useState("inputs");
  const allTypes: TypeChoice[] = [
    ...definedTypes([...options.inputs.map((i) => i.type), options.output]),
    ...projectTypes,
  ];
  const knownTypes = [
    ...new Map(
      allTypes.map((type) => [type.symbolId ?? "local:" + type.name, type]),
    ).values(),
  ];
  if (id === "retry")
    return (
      <label>
        <input
          type="checkbox"
          checked={options.deduplicate}
          onChange={(e) =>
            update((current) => ({ ...current, deduplicate: e.target.checked }))
          }
        />{" "}
        Repeating this request has no additional effect (idempotent provider
        contract)
      </label>
    );
  if (id === "work")
    return (
      <div className="recipe-fields">
        {(
          [
            ["items", "Maximum items"],
            ["calls", "Calls for each item"],
            ["budget", "Maximum calls allowed"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              className="text-input"
              aria-label={label}
              inputMode="numeric"
              pattern="[0-9]+"
              required
              value={options[key]}
              onChange={(e) =>
                update((current) => ({ ...current, [key]: e.target.value }))
              }
            />
          </label>
        ))}
      </div>
    );
  if (id === "decision")
    return (
      <label>
        Minimum age
        <input
          className="text-input"
          aria-label="Minimum age"
          inputMode="numeric"
          required
          pattern="[0-9]+"
          value={options.age}
          onChange={(e) =>
            update((current) => ({ ...current, age: e.target.value }))
          }
        />
      </label>
    );
  if (id !== "component") return null;
  return (
    <section className="component-inputs">
      <label>
        Component name
        <input
          className="text-input"
          value={options.name}
          onChange={(e) =>
            update((current) => ({ ...current, name: e.target.value }))
          }
        />
      </label>
      {identifierProblem(options.name) && (
        <p role="alert">{identifierProblem(options.name)}</p>
      )}
      <nav className="component-steps" aria-label="Component details">
        {[
          ["inputs", "1. Inputs"],
          ["output", "2. Return value"],
          ["effects", "3. Effects (optional)"],
        ].map(([step, label]) => (
          <Button
            key={step}
            type="button"
            aria-pressed={part === step}
            onClick={() => setPart(step!)}
          >
            {label}
          </Button>
        ))}
      </nav>
      <div hidden={part !== "inputs"}>
        <h3>What does the caller supply?</h3>
        <p>Give each input a name and choose the kind of value it accepts.</p>
        {options.inputs.map((input, index) => (
          <div className="input-builder-row" key={index}>
            <label>
              Input {index + 1} name
              <input
                className="text-input"
                value={input.name}
                onChange={(e) =>
                  update((current) => ({
                    ...current,
                    inputs: current.inputs.map((p, i) =>
                      i === index ? { ...p, name: e.target.value } : p,
                    ),
                  }))
                }
              />
            </label>
            {allowModes && (
              <label>
                Input {index + 1} passing
                <select
                  aria-label={`Input ${index + 1} passing`}
                  value={input.mode ?? "value"}
                  onChange={(event) =>
                    update((current) => ({
                      ...current,
                      inputs: current.inputs.map((p, i) =>
                        i === index
                          ? {
                              ...p,
                              mode: event.target.value as
                                | "value"
                                | "take"
                                | "borrow"
                                | "borrow mut",
                            }
                          : p,
                      ),
                    }))
                  }
                >
                  <option value="value">Value</option>
                  <option value="borrow">
                    Borrow resource (caller keeps ownership)
                  </option>
                  <option value="borrow mut">
                    Mutably borrow resource (caller keeps ownership)
                  </option>
                  <option value="take">
                    Take resource (callee must settle it)
                  </option>
                </select>
              </label>
            )}
            <InterfaceTypeEditor
              label={`Input ${index + 1}`}
              value={input.type}
              knownTypes={knownTypes}
              allowUnit={false}
              onChange={(type) =>
                update((current) => ({
                  ...current,
                  inputs: current.inputs.map((p, i) =>
                    i === index ? { ...p, type: type(p.type) } : p,
                  ),
                }))
              }
            />
            <button
              type="button"
              className="text-link"
              aria-label={`Remove input ${index + 1}`}
              onClick={() =>
                update((current) => ({
                  ...current,
                  inputs: current.inputs.filter((_, i) => i !== index),
                }))
              }
            >
              Remove
            </button>
            {identifierProblem(input.name) && (
              <p role="alert">{identifierProblem(input.name)}</p>
            )}
          </div>
        ))}
        <button
          type="button"
          className="button secondary"
          disabled={options.inputs.length >= 20}
          onClick={() =>
            update((current) => ({
              ...current,
              inputs: appendInterfaceInput(current.inputs),
            }))
          }
        >
          Add an input
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => setPart("output")}
        >
          Next: return value
        </button>
      </div>
      <div hidden={part !== "output"}>
        <h3>What comes back?</h3>
        <p>
          Choose one result, or success and error cases. Reuse a record you
          already defined by choosing Existing named type.
        </p>
        <InterfaceTypeEditor
          knownTypes={knownTypes}
          label="Output"
          value={options.output}
          onChange={(output) =>
            update((current) => ({
              ...current,
              output: output(current.output),
            }))
          }
        />
        <button
          type="button"
          className="button secondary"
          onClick={() => setPart("effects")}
        >
          Next: effects (optional)
        </button>
      </div>
      <div hidden={part !== "effects"}>
        <h3>External work and state changes</h3>
        <p>
          Name any services or resources this component may use. This only
          declares its allowed effects; it does not run them.
        </p>
        {(options.effects ?? []).map((effect, index) => (
          <div className="interface-field" key={index}>
            <label>
              Effect {index + 1} kind
              <select
                value={effect.kind}
                onChange={(e) =>
                  update((current) => ({
                    ...current,
                    effects: current.effects!.map((v, i) =>
                      i === index ? { ...v, kind: e.target.value } : v,
                    ),
                  }))
                }
              >
                <option value="remote">Remote service call</option>
                <option value="read">Read a resource</option>
                <option value="write">Write a resource</option>
                <option value="state">Change resource state</option>
                <option value="io">Other input or output</option>
              </select>
            </label>
            <label>
              Effect {index + 1} target
              <input
                value={effect.target}
                onChange={(e) =>
                  update((current) => ({
                    ...current,
                    effects: current.effects!.map((v, i) =>
                      i === index ? { ...v, target: e.target.value } : v,
                    ),
                  }))
                }
              />
            </label>
            <Button
              type="button"
              onClick={() =>
                update((current) => ({
                  ...current,
                  effects: current.effects!.filter((_, i) => i !== index),
                }))
              }
            >
              Remove effect {index + 1}
            </Button>
          </div>
        ))}
        <button
          type="button"
          disabled={(options.effects?.length ?? 0) >= 20}
          className="button secondary"
          onClick={() =>
            update((current) => ({
              ...current,
              effects: [
                ...(current.effects ?? []),
                { kind: "remote", target: "" },
              ],
            }))
          }
        >
          Add an effect
        </button>
      </div>
    </section>
  );
}
