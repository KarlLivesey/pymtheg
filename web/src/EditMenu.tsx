// SPDX-License-Identifier: MIT
// What one does with the text of a design, beside typing: each with its key.
import { useRef, type RefObject } from "react";
import type { SymbolView } from "../../src/studio/protocol";
import type { EditorActions } from "./Editor";
import { InterfaceHint } from "./InterfaceHint";
import { withMod } from "./ui/keys";
import { Menu } from "./ui/Menu";

const noComponent = "Put the caret in a component that was checked";

export function EditMenu({
  actions,
  frozen,
  symbol,
  isCurrent,
  auto,
  onAuto,
  onFormat,
  onDefinition,
  onReferences,
  onEditInterface,
  onFinding,
  onAdd,
}: {
  actions: RefObject<EditorActions | null>;
  /** The text of an earlier check: it is only read. */
  frozen: boolean;
  /** The component the caret is in. */
  symbol: SymbolView | undefined;
  /** The check is of the text shown. */
  isCurrent: boolean;
  auto: boolean;
  onAuto: (auto: boolean) => void;
  onFormat: () => void;
  onDefinition: () => void;
  onReferences: () => void;
  onEditInterface: (() => void) | undefined;
  /** Undefined while there is none to go to. */
  onFinding: ((backwards: boolean) => void) | undefined;
  /** Where Add has no button of its own. */
  onAdd: (() => void) | undefined;
}) {
  const hint = useRef<HTMLDialogElement>(null);
  const component = symbol?.callable ? symbol : undefined;
  const reason = component ? undefined : noComponent;
  return (
    <>
      <Menu
        label="Edit"
        className="button secondary in-bar edit-text"
        items={[
          ...(onAdd
            ? [{ label: "Add a block…", disabled: frozen, onSelect: onAdd }]
            : []),
          {
            label: "Find in source",
            keys: withMod("F"),
            onSelect: () => actions.current?.find(),
          },
          {
            label: "Go to line",
            onSelect: () => actions.current?.goToLine(),
          },
          {
            label: "Next finding",
            keys: "F8",
            disabled: !onFinding,
            onSelect: () => onFinding?.(false),
          },
          {
            label: "Previous finding",
            keys: "Shift F8",
            disabled: !onFinding,
            onSelect: () => onFinding?.(true),
          },
          { label: "Definition", keys: "F12", onSelect: onDefinition },
          { label: "References", keys: "Shift F12", onSelect: onReferences },
          { label: "Format", disabled: frozen, onSelect: onFormat },
          {
            label: "What goes in and comes back",
            reason,
            onSelect: () => hint.current?.showModal(),
          },
          {
            label: "Edit inputs and output",
            reason:
              reason ??
              (onEditInterface
                ? undefined
                : frozen
                  ? "Not in the text of an earlier check"
                  : "Not while another form is open"),
            onSelect: () => onEditInterface?.(),
          },
          {
            label: auto
              ? "Stop checking as I edit"
              : "Start checking as I edit",
            disabled: frozen,
            onSelect: () => onAuto(!auto),
          },
        ]}
      />
      {component && (
        <InterfaceHint symbol={component} current={isCurrent} dialog={hint} />
      )}
    </>
  );
}
