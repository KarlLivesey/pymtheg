// SPDX-License-Identifier: MIT
// The source-editing forms shown as dialogs: interface, data shape,
// operation contract, declaration and new design. Each applies its preview
// to the editor buffers and keeps its draft for recovery.
import { declarationDraftSchema } from "../../src/studio/declaration-data";
import type { InterfaceContext } from "../../src/studio/interface-builder";
import type { SourceEditPreview } from "../../src/studio/interface-data";
import { operationDraftSchema } from "../../src/studio/operation-data";
import type { ProjectView, StudioRun } from "../../src/studio/protocol";
import { readTypeDraft } from "../../src/studio/type-edit-data";
import { DeclarationEditor } from "./DeclarationEditor";
import { InterfaceConflict } from "./InterfaceConflict";
import { InterfaceEditor } from "./InterfaceEditor";
import { OperationContractEditor } from "./OperationContractEditor";
import { RecipeForm, type RecipeDraft } from "./RecipeForm";
import { TypeEditor } from "./TypeEditor";
import type { useDeclarationForms } from "./useDeclarationForms";
import type { FormDrafts } from "./useFormDrafts";
import type { useInterfaceForm } from "./useInterfaceForm";
import type { useTypeForm } from "./useTypeForm";
import { OpeningTypeDialog } from "./WorkspaceDialogs";

export function FormDialogs({
  project,
  runs,
  relative,
  absolute,
  recoverySaved,
  applySourcePreview,
  showBlocks,
  drafts,
  interfaceForm,
  typeForm,
  declarationForms,
  newFile,
  onCloseNewDesign,
  typeCatalogue,
  projectTypes,
  onReloadTypes,
  onCreateDesign,
}: {
  project: ProjectView | null;
  runs: StudioRun[];
  relative: (name: string) => string;
  absolute: (name: string) => string;
  // Recovery has stored the current drafts.
  recoverySaved: boolean;
  applySourcePreview: (
    preview: SourceEditPreview,
    message: string,
    name?: string,
  ) => Promise<void>;
  // Switch the source pane to blocks after a form applies its change.
  showBlocks: () => void;
  drafts: FormDrafts;
  interfaceForm: ReturnType<typeof useInterfaceForm>;

  typeForm: ReturnType<typeof useTypeForm>;
  declarationForms: ReturnType<typeof useDeclarationForms>;
  newFile: boolean;
  onCloseNewDesign: () => void;
  typeCatalogue: {
    status: "idle" | "loading" | "ready" | "error";
    message: string;
  };
  projectTypes: InterfaceContext["types"];
  onReloadTypes: () => void;
  onCreateDesign: (draft: RecipeDraft) => Promise<void>;
}) {
  const {
    interfaceDraft,
    setInterfaceDraft,
    typeDraft,
    setTypeDraft,
    operationDraft,
    setOperationDraft,
    declarationDraft,
    setDeclarationDraft,
    newDesign,
    setNewDesign,
  } = drafts;
  const {
    interfaceConflict,
    setInterfaceConflict,
    interfaceSession,
    setInterfaceSession,
    chooseConflictCandidate,
    continueFromConflict,
    recordEdit,
  } = interfaceForm;
  const { pendingType, typeSession, setTypeSession, cancelTypeOpening } =
    typeForm;
  const {
    operationSession,
    closeOperation,
    openOperation,
    declarationOpen,
    declarationSession,
    closeDeclaration,
    openDeclaration,
  } = declarationForms;
  return (
    <>
      {interfaceConflict && (
        <InterfaceConflict
          value={interfaceConflict}
          onClose={() => setInterfaceConflict(null)}
          onChoose={chooseConflictCandidate}
          onContinue={continueFromConflict}
        />
      )}
      {interfaceSession && (
        <InterfaceEditor
          description={interfaceSession.description}
          projectRoot={project?.root ?? ""}
          runId={interfaceSession.runId}
          initialEdit={interfaceDraft?.edit}
          initialBaseline={interfaceDraft?.baseline}
          onEdit={recordEdit}
          onClose={() => setInterfaceSession(null)}
          onApply={async (preview) => {
            await applySourcePreview(
              preview,
              "Interface changes are in the editor. Review the check results, then save when ready.",
              interfaceDraft?.edit.name ?? interfaceSession.description.name,
            );
            setInterfaceSession(null);
            setInterfaceDraft(null);
          }}
        />
      )}
      {pendingType && !typeSession && (
        <OpeningTypeDialog onClose={cancelTypeOpening} />
      )}
      {typeSession && (
        <TypeEditor
          key={typeSession.runId + typeSession.description.symbolId}
          runId={typeSession.runId}
          description={typeSession.description}
          file={relative(typeSession.description.file)}
          knownTypes={typeSession.knownTypes}
          initialDraft={typeDraft}
          onDraft={(draft) => setTypeDraft(readTypeDraft(draft))}
          onClose={() => setTypeSession(null)}
          onApply={async (preview) => {
            await applySourcePreview(
              preview,
              "Data-shape changes are in the editor. Review the check results, then save when ready.",
              typeSession.description.name,
            );
            setTypeSession(null);
            setTypeDraft(null);
          }}
        />
      )}
      {operationSession && (
        <OperationContractEditor
          file={operationSession.file}
          name={operationSession.name}
          symbolId={
            absolute(operationSession.file) + "#" + operationSession.name
          }
          runId={
            runs.find((r) => r.id === operationSession.runId)?.status ===
            "completed"
              ? operationSession.runId
              : undefined
          }
          loadError={
            operationSession.error ??
            runs.find((r) => r.id === operationSession.runId)?.error ??
            undefined
          }
          initialDraft={operationDraft}
          recoverySaved={recoverySaved}
          onDraft={(draft) =>
            setOperationDraft(operationDraftSchema.parse(draft))
          }
          onClose={closeOperation}
          onRefresh={() => void openOperation()}
          onApply={async (preview) => {
            await applySourcePreview(
              preview,
              "Operation changes are in the editor. Review affected callers before saving.",
              operationSession.name,
            );
            setOperationDraft(null);
            closeOperation();
            showBlocks();
          }}
        />
      )}
      {declarationOpen && declarationSession && (
        <DeclarationEditor
          file={declarationSession.file}
          resourceName={declarationSession.resourceName}
          runId={
            runs.find((r) => r.id === declarationSession.runId)?.status ===
            "completed"
              ? declarationSession.runId
              : undefined
          }
          loadError={
            declarationSession.error ??
            runs.find((r) => r.id === declarationSession.runId)?.error ??
            undefined
          }
          initialDraft={declarationDraft}
          onDraft={(draft) =>
            setDeclarationDraft(declarationDraftSchema.parse(draft))
          }
          recoverySaved={recoverySaved}
          onClose={closeDeclaration}
          onRefresh={() =>
            void openDeclaration(declarationSession.resourceName)
          }
          onApply={async (preview) => {
            await applySourcePreview(
              preview,
              declarationSession.resourceName
                ? "Lifecycle changes are in the editor. Review affected callers before saving."
                : "Declaration added to the editor. Review the check results before saving.",
              declarationDraft?.declaration.kind === "component" ||
                declarationDraft?.declaration.kind === "operation"
                ? declarationDraft.declaration.signature.name
                : declarationDraft?.declaration.kind === "type"
                  ? (
                      declarationDraft.declaration.definition as {
                        name: string;
                      }
                    ).name
                  : declarationDraft?.declaration.name,
            );
            setDeclarationDraft(null);
            closeDeclaration();
            showBlocks();
          }}
        />
      )}
      {newFile && (
        <RecipeForm
          initialDraft={newDesign}
          onDraft={setNewDesign}
          typeCatalogue={typeCatalogue}
          onReloadTypes={onReloadTypes}
          projectTypes={projectTypes}
          existingPaths={project?.files.map((f) => f.path) ?? []}
          onClose={onCloseNewDesign}
          onCreate={onCreateDesign}
        />
      )}
    </>
  );
}
