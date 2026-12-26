// SPDX-License-Identifier: MIT
// What the behaviour of the chosen entry can be asked: the likeliest question
// on the button, the others in the menu beside it.
import type { SymbolView } from "../../src/studio/protocol";
import { Button } from "./ui/Button";
import { Menu, type MenuAction } from "./ui/Menu";

export function RunMenu({
  entry,
  canRun,
  scopes: { saved, needsScope },
  scopeName,
  onScope,
  tryOpen,
  onTryToggle,
  onRun,
  onCheckDeadlocks,
  onScenario,
}: {
  entry: SymbolView | undefined;
  /** There is an entry, a file and a connection. */
  canRun: boolean;
  scopes: {
    saved: readonly { name: string; label: string }[];
    needsScope: boolean;
  };
  /** Undefined for a scope of one's own. */
  scopeName: string | undefined;
  onScope: (name: string | undefined) => void;
  tryOpen: boolean;
  onTryToggle: () => void;
  onRun: (kind: "simulate" | "verify") => void;
  onCheckDeadlocks: () => void;
  onScenario: () => void;
}) {
  const reason = !entry
    ? "Choose a flow or a machine first"
    : needsScope
      ? "Choose a scope below first"
      : canRun
        ? undefined
        : "Studio is not connected";
  const verify: MenuAction = {
    label: "Verify",
    title: "Exhaustive finite-state checking",
    reason,
    onSelect: () => onRun("verify"),
  };
  const isMachine = entry?.kind === "machine";
  const items: MenuAction[] = [
    ...(isMachine
      ? [
          {
            label: "Check for deadlocks",
            title: "Verify that every reachable state enables an event",
            reason,
            onSelect: onCheckDeadlocks,
          },
        ]
      : [verify]),
    { label: "Simulate", reason, onSelect: () => onRun("simulate") },
    ...saved.map(({ name, label }) => ({
      label: `Scope: ${label}`,
      isChosen: !needsScope && scopeName === name,
      onSelect: () => onScope(name),
    })),
    ...(saved.length
      ? [
          {
            label: "Scope: custom",
            isChosen: !needsScope && scopeName === undefined,
            onSelect: () => onScope(undefined),
          },
        ]
      : []),
    { label: "Scenario…", onSelect: onScenario },
  ];
  // Which scope is asked before the first run: the question opens the choice.
  if (isMachine && needsScope)
    return (
      <Menu
        label="Verify"
        className="button secondary"
        items={items}
        intro={`Choose a scope first · ${saved.length} saved`}
      />
    );
  return (
    <div className="run-menu">
      {isMachine ? (
        <Button title={verify.title} reason={reason} onClick={verify.onSelect}>
          Verify
        </Button>
      ) : (
        <Button
          aria-pressed={tryOpen}
          onClick={onTryToggle}
          reason={
            entry?.kind === "flow"
              ? undefined
              : "Choose a flow to try inputs on."
          }
        >
          Try inputs
        </Button>
      )}
      <Menu
        label=""
        ariaLabel="More to ask of its behaviour"
        className="button secondary"
        items={items}
        intro={
          needsScope
            ? `Choose a scope to verify or simulate · ${saved.length} saved`
            : undefined
        }
      />
    </div>
  );
}
