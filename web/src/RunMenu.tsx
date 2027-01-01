// SPDX-License-Identifier: MIT
// What the behaviour of the chosen entry can be asked: the likeliest question
// on the button beside Check, all of them in the sheet of actions.
import { useState, type ReactNode } from "react";
import type { SymbolView } from "../../src/studio/protocol";
import { Button } from "./ui/Button";
import { useChanged } from "./useChanged";
import type { MenuAction } from "./ui/Menu";
import { ActionGroup } from "./ui/Sheet";

export interface RunQuestions {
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
}

/** All that can be asked of it, for a menu or a sheet. */
export function runActions({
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
}: RunQuestions) {
  const reason = !entry
    ? "Choose a flow or a machine first"
    : needsScope
      ? "Choose a scope first"
      : canRun
        ? undefined
        : "Studio is not connected";
  const verify: MenuAction = {
    label: "Go through every state",
    title: "As pymtheg verify does",
    reason,
    onSelect: () => onRun("verify"),
  };
  const isMachine = entry?.kind === "machine";
  const trial: MenuAction = {
    label: "Try it with inputs",
    reason:
      entry?.kind === "flow" ? undefined : "Choose a flow to try inputs on.",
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
            label: "Look for a state with no way on",
            reason,
            onSelect: onCheckDeadlocks,
          }
        : verify,
      {
        label: "Try it at random",
        title: "As pymtheg simulate does",
        reason,
        onSelect: () => onRun("simulate"),
      },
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
  };
}

/** The likeliest question, as a button beside Check. */
export function TryIt({
  onAsk,
  ...questions
}: RunQuestions & {
  /** Where something has to be chosen before it. */
  onAsk: (() => void) | undefined;
}) {
  const { isMachine, isTrialOpen, first } = runActions(questions);
  return (
    <Button
      title={first.label}
      aria-pressed={isMachine || onAsk ? undefined : isTrialOpen}
      reason={onAsk ? undefined : first.reason}
      onClick={onAsk ?? first.onSelect}
    >
      Try it
    </Button>
  );
}

/** All of them in the sheet, below whom one asks where that is chosen there. */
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
      {picker && (
        <ActionGroup title="For" order={0} onDone={onDone}>
          <p className="sheet-for">
            <span>For</span>
            {picker}
          </p>
        </ActionGroup>
      )}
      <ActionGroup
        title="Try it out"
        isPlain={!!picker}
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
