// SPDX-License-Identifier: MIT
import {
  mergeResourceDefinitions,
  resourceChanges,
} from "../../src/editing/resource-merge";
import type {
  DeclarationDraft,
  NewDeclaration,
  ResourceDescription,
} from "../../src/editing/declaration-data";
import { Button } from "./ui/Button";

// Compares an edited lifecycle with the one now on disk and resolves them.
export function DeclarationEditorConflict({
  declaration,
  resourceEdit,
  resourceConflict,
  onResolve,
}: {
  declaration: NewDeclaration | null;
  resourceEdit: DeclarationDraft["resourceEdit"];
  resourceConflict: ResourceDescription;
  onResolve: (value: NewDeclaration) => void;
}) {
  const resource = declaration?.kind === "resource" ? declaration : null;
  const combinedResource =
    resource && resourceEdit && resourceConflict.definition
      ? mergeResourceDefinitions(
          resourceEdit.baseline,
          resource,
          resourceConflict.definition,
        )
      : null;
  return (
    <section aria-label="Lifecycle changed on disk">
      <h3>This lifecycle changed since your form was saved</h3>
      <div className="plan-form-grid">
        {[
          {
            title: "Your edited lifecycle",
            value:
              declaration?.kind === "resource"
                ? declaration
                : resourceEdit!.baseline,
          },
          {
            title: "Current lifecycle",
            value: resourceConflict.definition!,
          },
        ].map((item) => (
          <section key={item.title}>
            <h4>{item.title}</h4>
            <h5>Changes from the original</h5>
            <ul>
              {resourceChanges(resourceEdit!.baseline, item.value).map(
                (change) => (
                  <li key={change}>{change}</li>
                ),
              )}
            </ul>
            <p>States: {item.value.states.join(", ")}</p>
            <p>
              Starts in: {item.value.initial}. Cleanup complete:{" "}
              {item.value.terminal.join(", ") || "none"}.
            </p>
            <ul>
              {item.value.transitions.map((edge, i) => (
                <li key={i}>
                  {edge.from} → {edge.to}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <Button
        disabled={!combinedResource?.definition}
        onClick={() => {
          if (!combinedResource?.definition) return;
          onResolve(combinedResource.definition);
        }}
      >
        Combine independent changes
      </Button>
      {combinedResource?.conflicts.map((conflict) => (
        <p key={conflict}>{conflict}</p>
      ))}
      <Button
        onClick={() => {
          onResolve(resourceConflict.definition!);
        }}
      >
        Use current lifecycle
      </Button>
      <Button
        onClick={() => {
          onResolve(declaration!);
        }}
      >
        Replace current rules with my edited lifecycle
      </Button>
    </section>
  );
}
