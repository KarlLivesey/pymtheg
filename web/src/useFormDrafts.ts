// SPDX-License-Identifier: MIT
// Unfinished form drafts kept apart from source and saved with recovery: new
// design, interface, data shape, declaration, operation contract, range
// edits and implementation links.
import { useState } from "react";
import {
  declarationDraftSchema,
  type DeclarationDraft,
} from "../../src/studio/declaration-data";
import type { ImplementationDraft } from "../../src/studio/implementation-draft";
import type { InterfaceDraft } from "../../src/studio/interface-data";
import {
  operationDraftSchema,
  type OperationDraft,
} from "../../src/studio/operation-data";
import type { RangeDraft } from "../../src/studio/range-data";
import type { RecipeFormDraft } from "../../src/studio/recipes";
import type { TypeDraft } from "../../src/studio/type-edit-data";
import type { RecoveredContext } from "./useWorkspaceSession";

export type FormDrafts = ReturnType<typeof useFormDrafts>;

export function useFormDrafts() {
  const [newDesign, setNewDesign] = useState<RecipeFormDraft | null>(null),
    [interfaceDraft, setInterfaceDraft] = useState<InterfaceDraft | null>(null),
    [typeDraft, setTypeDraft] = useState<TypeDraft | null>(null),
    [declarationDraft, setDeclarationDraft] = useState<DeclarationDraft | null>(
      null,
    ),
    [operationDraft, setOperationDraft] = useState<OperationDraft | null>(null),
    [rangeDrafts, setRangeDrafts] = useState<RangeDraft[]>([]),
    [implementationDrafts, setImplementationDrafts] = useState<
      ImplementationDraft[]
    >([]);
  // Restore the drafts saved with a recovered workspace.
  function restore(context: RecoveredContext) {
    setInterfaceDraft(context.interfaceDraft ?? null);
    setTypeDraft(context.typeDraft ?? null);
    setDeclarationDraft(
      context.declarationDraft
        ? declarationDraftSchema.parse(context.declarationDraft)
        : null,
    );
    setOperationDraft(
      context.operationDraft
        ? operationDraftSchema.parse(context.operationDraft)
        : null,
    );
    setImplementationDrafts(context.implementationDrafts ?? []);
    setRangeDrafts(context.rangeDrafts ?? []);
    setNewDesign(context.newDesign ?? null);
  }
  const unfinished = !!(
    interfaceDraft ||
    typeDraft ||
    declarationDraft ||
    operationDraft ||
    implementationDrafts.length ||
    rangeDrafts.length ||
    newDesign
  );
  return {
    newDesign,
    setNewDesign,
    interfaceDraft,
    setInterfaceDraft,
    typeDraft,
    setTypeDraft,
    declarationDraft,
    setDeclarationDraft,
    operationDraft,
    setOperationDraft,
    rangeDrafts,
    setRangeDrafts,
    implementationDrafts,
    setImplementationDrafts,
    restore,
    unfinished,
  };
}
