// SPDX-License-Identifier: MIT
// Form sections for machine time (clock and timers) and eventually rules.
// The source writer (src/editing/machine-authoring.ts) checks every value.
import type { MachineDefinition } from "../../src/editing/machine-data";
import { MachineForEach } from "./MachineCopies";
import { Button } from "./ui/Button";

type Props = {
  value: MachineDefinition;
  onChange: (value: MachineDefinition) => void;
  change: (value: MachineDefinition, focus: string) => void;
  sizeNames: string[];
};

export function MachineTimeSection({ value, onChange, change }: Props) {
  const timers = value.timers ?? [];
  const setTimers = (next: typeof timers, focus: string) =>
    change({ ...value, timers: next.length ? next : undefined }, focus);
  return (
    <>
      <h3>Time (optional)</h3>
      <p>
        With a clock, time passes in whole steps while every event takes no
        time. A timer counts the time since you last reset it, for example
        <code> age = 0s</code>, and up to its limit; past the limit it only
        knows the time is longer.
      </p>
      <label>
        <input
          type="checkbox"
          data-machine-focus="clock"
          checked={!!value.clock}
          onChange={(e) =>
            onChange({
              ...value,
              clock: e.target.checked ? { step: "1min" } : undefined,
            })
          }
        />{" "}
        Time passes in this model
      </label>
      {value.clock && (
        <>
          <label>
            Clock step
            <input
              maxLength={30}
              value={value.clock.step}
              placeholder="For example, 1min"
              onChange={(e) =>
                onChange({
                  ...value,
                  clock: { ...value.clock!, step: e.target.value },
                })
              }
            />
          </label>
          <label>
            Time may pass while
            <input
              maxLength={1000}
              value={value.clock.guard ?? ""}
              placeholder="Leave blank if time always passes"
              onChange={(e) =>
                onChange({
                  ...value,
                  clock: { ...value.clock!, guard: e.target.value },
                })
              }
            />
          </label>
        </>
      )}
      <div className="machine-card-list">
        {timers.map((timer, index) => (
          <fieldset className="machine-card" key={index}>
            <legend>Timer {index + 1}</legend>
            {(["name", "upto", "initial"] as const).map((field) => (
              <label key={field}>
                Timer {index + 1}{" "}
                {field === "name"
                  ? "name"
                  : field === "upto"
                    ? "limit"
                    : "starting value"}
                <input
                  data-machine-focus={
                    field === "name" ? `timer-${index}` : undefined
                  }
                  maxLength={field === "name" ? 120 : 30}
                  value={timer[field]}
                  placeholder={
                    field === "upto"
                      ? "For example, 30min"
                      : field === "initial"
                        ? "Blank starts at 0s"
                        : undefined
                  }
                  onChange={(e) =>
                    onChange({
                      ...value,
                      timers: timers.map((t, i) =>
                        i === index ? { ...t, [field]: e.target.value } : t,
                      ),
                    })
                  }
                />
              </label>
            ))}
            <Button
              type="button"
              onClick={() =>
                setTimers(
                  timers.filter((_, i) => i !== index),
                  index > 0 ? `timer-${index - 1}` : "add-timer",
                )
              }
            >
              Remove timer {index + 1}
            </Button>
          </fieldset>
        ))}
      </div>
      <Button
        type="button"
        data-machine-focus="add-timer"
        disabled={timers.length >= 10}
        onClick={() =>
          setTimers(
            [
              ...timers,
              { name: `timer${timers.length + 1}`, upto: "", initial: "" },
            ],
            `timer-${timers.length}`,
          )
        }
      >
        Add timer
      </Button>
    </>
  );
}

export function MachineEventuallySection({
  value,
  onChange,
  change,
  sizeNames,
}: Props) {
  const rules = value.eventually ?? [];
  const setRules = (next: typeof rules, focus: string) =>
    change({ ...value, eventually: next.length ? next : undefined }, focus);
  const edit = (index: number, patch: Partial<(typeof rules)[number]>) =>
    onChange({
      ...value,
      eventually: rules.map((r, i) => (i === index ? { ...r, ...patch } : r)),
    });
  return (
    <>
      <h3>4. What must eventually happen?</h3>
      <p>
        An eventually rule says that whenever its start condition holds, its
        goal holds then or later, for example a held lock is released. It relies
        only on events marked as happening once they stay possible.
      </p>
      <div className="machine-card-list">
        {rules.map((rule, index) => (
          <fieldset className="machine-card" key={index}>
            <legend>Eventually rule {index + 1}</legend>
            <label>
              Eventually rule {index + 1} name
              <input
                data-machine-focus={`eventually-${index}`}
                maxLength={120}
                value={rule.name}
                onChange={(e) => edit(index, { name: e.target.value })}
              />
            </label>
            <MachineForEach
              label={`Eventually rule ${index + 1}`}
              value={rule.forEach}
              sizes={sizeNames}
              onChange={(forEach) => edit(index, { forEach })}
            />
            <label>
              Eventually rule {index + 1} starts when
              <input
                maxLength={1000}
                value={rule.after ?? ""}
                placeholder="For example, held; blank means from the start"
                onChange={(e) => edit(index, { after: e.target.value })}
              />
            </label>
            <label>
              Eventually rule {index + 1} goal
              <input
                maxLength={1000}
                value={rule.expression}
                placeholder="For example, !held"
                onChange={(e) => edit(index, { expression: e.target.value })}
              />
            </label>
            <Button
              type="button"
              onClick={() =>
                setRules(
                  rules.filter((_, i) => i !== index),
                  index > 0 ? `eventually-${index - 1}` : "add-eventually",
                )
              }
            >
              Remove eventually rule {index + 1}
            </Button>
          </fieldset>
        ))}
      </div>
      <Button
        type="button"
        data-machine-focus="add-eventually"
        disabled={rules.length >= 20}
        onClick={() =>
          setRules(
            [
              ...rules,
              { name: `eventually${rules.length + 1}`, expression: "" },
            ],
            `eventually-${rules.length}`,
          )
        }
      >
        Add eventually rule
      </Button>
    </>
  );
}
