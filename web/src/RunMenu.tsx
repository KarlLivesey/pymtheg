// SPDX-License-Identifier: MIT
// What the behaviour of the chosen entry can be asked: the likeliest question
// on the button, the others in the menu beside it. On a phone they are groups of
// the sheet.
import { useState, type ReactNode } from "react";
import type { SymbolView } from "../../src/studio/protocol";
import { Button } from "./ui/Button";
import { useChanged } from "./useChanged";
import { Menu, type MenuAction } from "./ui/Menu";
import { ActionGroup } from "./ui/Sheet";

export interface RunQuestions {
  entry: SymbolView | undefined;
  /** The design was read, and has neither a flow nor a machine. */
  hasNone: boolean;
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
}

/** All that can be asked of it, for a menu or a sheet. */
export function runActions({
  entry,
  hasNone,
  canRun,
  scopes: { saved, needsScope },
  scopeName,
  onScope,
  tryOpen,
  onTryToggle,
  onRun,
  onCheckDeadlocks,
  onScenario,
}: RunQuestions) {
  const reason = !entry
    ? hasNone
      ? "This design has no flow or machine to run"
      : "Choose a flow or a machine first"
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
  const trial: MenuAction = {
    label: "Try inputs",
    reason:
      entry?.kind === "flow"
        ? undefined
        : hasNone
          ? "This design has no flow to try inputs on."
          : "Choose a flow to try inputs on.",
    onSelect: onTryToggle,
  };
  return {
    isMachine,
    isTrialOpen: tryOpen,
    needsScope,
    /** The likeliest question. */
    first: isMachine ? verify : trial,
    others: [
      isMachine
        ? {
            label: "Check for deadlocks",
            title: "Verify that every reachable state enables an event",
            reason,
            onSelect: onCheckDeadlocks,
          }
        : verify,
      { label: "Simulate", reason, onSelect: () => onRun("simulate") },
    ] as MenuAction[],
    scopes: (saved.length
      ? [
          ...saved.map(({ name, label }) => ({
            // Its label counts the inputs, and it can be called anything.
            id: `saved ${name}`,
            label: `Scope: ${label}`,
            isChosen: !needsScope && scopeName === name,
            onSelect: () => onScope(name),
          })),
          {
            id: "own scope",
            label: "Scope: custom",
            isChosen: !needsScope && scopeName === undefined,
            onSelect: () => onScope(undefined),
          },
        ]
      : []) as MenuAction[],
    scenario: { label: "Scenario…", onSelect: onScenario } as MenuAction,
    savedCount: saved.length,
  };
}

export function RunMenu(questions: RunQuestions) {
  const {
    isMachine,
    isTrialOpen,
    needsScope,
    first,
    others,
    scopes,
    scenario,
    savedCount,
  } = runActions(questions);
  // Which scope is asked before the first run: the question opens the choice.
  // It is the same menu before and after, so the focus stays with it.
  const asksScope = isMachine && needsScope;
  return (
    <div className="run-menu">
      {asksScope ? null : isMachine ? (
        <Button
          title={first.title}
          reason={first.reason}
          onClick={first.onSelect}
        >
          {first.label}
        </Button>
      ) : (
        <Button
          aria-pressed={isTrialOpen}
          onClick={first.onSelect}
          reason={first.reason}
        >
          {first.label}
        </Button>
      )}
      <Menu
        label={asksScope ? "Verify" : ""}
        ariaLabel={asksScope ? undefined : "More to ask of its behaviour"}
        className="button secondary"
        items={[...others, ...scopes, scenario]}
        intro={
          needsScope
            ? `Choose a scope to verify or simulate · ${savedCount} saved`
            : undefined
        }
      />
    </div>
  );
}

/** The same in the sheet of a phone, below whom one asks. */
export function RunGroups({
  picker,
  isOpen,
  onDone,
  ...questions
}: RunQuestions & {
  /** Chooses the flow or the machine. */
  picker: ReactNode;
  /** The sheet is. */
  isOpen: boolean;
  onDone: () => void;
}) {
  const { needsScope, first, others, scopes, scenario } = runActions(questions);
  // A scope that is still to be chosen comes before the questions. Chosen, it
  // stays there while one looks at it: nothing moves under the finger.
  const [scopeIsFirst, setScopeIsFirst] = useState(needsScope);
  const isOther = useChanged([questions.entry?.id]);
  if ((!isOpen || isOther) && scopeIsFirst !== needsScope)
    setScopeIsFirst(needsScope);
  return (
    <>
      <ActionGroup title="For" order={0} onDone={onDone}>
        <p className="sheet-for">
          <span>For</span>
          {picker}
        </p>
      </ActionGroup>
      <ActionGroup
        title="Questions"
        isPlain
        order={scopeIsFirst ? 2 : 1}
        items={[
          ...[first, ...others].map((item) =>
            needsScope && item.reason
              ? { ...item, reason: "Choose a scope first", isReasonSaid: true }
              : item,
          ),
          scenario,
        ]}
        onDone={onDone}
      />
      {scopes.length > 0 && (
        <ActionGroup
          title={needsScope ? "Choose a scope first" : "Scope"}
          order={scopeIsFirst ? 1 : 2}
          items={scopes.map((item) => ({
            ...item,
            label: item.label.replace(/^Scope: (custom$)?/, (_, own) =>
              own ? "Custom" : "",
            ),
          }))}
          onDone={onDone}
        />
      )}
    </>
  );
}
