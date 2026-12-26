// SPDX-License-Identifier: MIT
import type {
  NewDeclaration,
  ResourceDefinition,
} from "../../src/editing/declaration-data";
import { Button } from "./ui/Button";

// Edits a resource lifecycle: its states, cleanup states and transitions.
export function DeclarationEditorResource({
  resource,
  editingResource,
  change,
}: {
  resource: ResourceDefinition;
  editingResource: boolean;
  change: (value: NewDeclaration) => void;
}) {
  function stateName(index: number, value: string) {
    const old = resource.states[index]!;
    const states = resource.states.map((s, i) => (i === index ? value : s));
    const unambiguous =
      resource.states.filter((s) => s === old).length === 1 &&
      !resource.states.some((s, i) => i !== index && s === value);
    change({
      ...resource,
      states,
      ...(unambiguous
        ? {
            initial: resource.initial === old ? value : resource.initial,
            terminal: resource.terminal.map((s) => (s === old ? value : s)),
            transitions: resource.transitions.map((e) => ({
              from: e.from === old ? value : e.from,
              to: e.to === old ? value : e.to,
            })),
          }
        : {}),
    });
  }
  const stateOptions = (value: string) => (
    <>
      {!resource.states.includes(value) && (
        <option value={value}>
          {value || "Choose a state"} (not declared)
        </option>
      )}
      {resource.states.map((s, i) => (
        <option key={i} value={s}>
          {s || "Unnamed state"}
        </option>
      ))}
    </>
  );
  return (
    <div className="resource-definition">
      <label>
        Resource name
        <input
          maxLength={120}
          value={resource.name}
          readOnly={editingResource}
          onChange={(e) => change({ ...resource, name: e.target.value })}
        />
      </label>
      <h3>Which states can it be in?</h3>
      <p>
        Give each state a distinct name. Choose which states mean cleanup is
        complete.
      </p>
      <div className="resource-state-list">
        {resource.states.map((state, i) => (
          <div className="interface-field" key={i}>
            <label>
              State {i + 1} name
              <input
                maxLength={120}
                value={state}
                onChange={(e) => stateName(i, e.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={resource.terminal.includes(state)}
                onChange={(e) =>
                  change({
                    ...resource,
                    terminal: e.target.checked
                      ? [...resource.terminal, state]
                      : resource.terminal.filter((s) => s !== state),
                  })
                }
              />
              Cleanup complete in state {i + 1}
            </label>
            <Button
              type="button"
              disabled={resource.states.length === 1}
              onClick={() =>
                change({
                  ...resource,
                  states: resource.states.filter((_, j) => i !== j),
                  terminal: resource.terminal.filter((s) => s !== state),
                })
              }
            >
              Remove state {i + 1}
            </Button>
          </div>
        ))}
      </div>
      <Button
        type="button"
        disabled={resource.states.length >= 40}
        onClick={() => {
          let n = resource.states.length + 1;
          while (resource.states.includes("State" + n)) n++;
          change({
            ...resource,
            states: [...resource.states, "State" + n],
          });
        }}
      >
        Add state
      </Button>
      <label>
        Starting state
        <select
          aria-label="Starting state"
          value={resource.initial}
          onChange={(e) => change({ ...resource, initial: e.target.value })}
        >
          {stateOptions(resource.initial)}
        </select>
      </label>
      <h3>Which state changes are allowed?</h3>
      {resource.transitions.map((edge, i) => (
        <div className="interface-field" key={i}>
          <label>
            Transition {i + 1} from
            <select
              aria-label={`Transition ${i + 1} from`}
              value={edge.from}
              onChange={(e) =>
                change({
                  ...resource,
                  transitions: resource.transitions.map((v, j) =>
                    i === j ? { ...v, from: e.target.value } : v,
                  ),
                })
              }
            >
              {stateOptions(edge.from)}
            </select>
          </label>
          <label>
            Transition {i + 1} to
            <select
              aria-label={`Transition ${i + 1} to`}
              value={edge.to}
              onChange={(e) =>
                change({
                  ...resource,
                  transitions: resource.transitions.map((v, j) =>
                    i === j ? { ...v, to: e.target.value } : v,
                  ),
                })
              }
            >
              {stateOptions(edge.to)}
            </select>
          </label>
          <Button
            type="button"
            onClick={() =>
              change({
                ...resource,
                transitions: resource.transitions.filter((_, j) => i !== j),
              })
            }
          >
            Remove transition {i + 1}
          </Button>
        </div>
      ))}
      <Button
        type="button"
        disabled={resource.transitions.length >= 80}
        onClick={() =>
          change({
            ...resource,
            transitions: [
              ...resource.transitions,
              {
                from: resource.states[0]!,
                to: resource.states.at(-1)!,
              },
            ],
          })
        }
      >
        Add allowed transition
      </Button>
      <p>
        These are lifecycle rules. The checker will still require cleanup on
        each exit; no cleanup steps are added for you.
      </p>
    </div>
  );
}
