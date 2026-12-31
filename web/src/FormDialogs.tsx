// SPDX-License-Identifier: MIT
// The source-editing forms shown as dialogs: interface, data shape,
// operation contract, declaration and new design. Each applies its preview
// to the editor buffers and keeps its draft for recovery.
import { declarationDraftSchema } from "../../src/editing/declaration-data";
import type { InterfaceContext } from "../../src/editing/interface-builder";
import type { SourceEditPreview } from "../../src/editing/interface-data";
import { operationDraftSchema } from "../../src/editing/operation-data";
import type { ProjectView, StudioRun } from "../../src/studio/protocol";
import { readTypeDraft } from "../../src/editing/type-edit-data";
import { DeclarationEditor } from "./DeclarationEditor";
import { InterfaceConflict } from "./InterfaceConflict";
import { InterfaceEditor } from "./InterfaceEditor";
import { OperationContractEditor } from "./OperationContractEditor";
import { NewDesign } from "./NewDesign";
import type { RecipeDraft } from "./RecipeForm";
import { TypeEditor } from "./TypeEditor";
import type { useDeclarationForms } from "./useDeclarationForms";
import type { FormDrafts } from "./useFormDrafts";
import type { useInterfaceForm } from "./useInterfaceForm";
import type { useTypeForm } from "./useTypeForm";
import { OpeningTypeDialog } from "./WorkspaceDialogs";

// A form can only load from the check it requested. Another tab can
// cancel that check or start a new one while this dialog stays open.
function formCheck(
  runs: StudioRun[],
  { runId, error }: { runId?: string; error?: string },
) {
  if (!runId || error) return { runId: undefined, loadError: error };
  const run = runs.find((item) => item.id === runId);
  switch (run?.status) {
    case "completed":
      return { runId };
    case "running":
      return { runId: undefined };
    case "failed":
      error = run.error || "The check failed.";
      break;
    case "cancelled":
      error = "The check was cancelled.";
      break;
    case "superseded":
      error = "A newer run replaced this check.";
      break;
    default:
      error = "This check is no longer in History.";
  }
  return {
    runId: undefined,
    loadError: error + " Choose Check current source to try again.",
  };
}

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
          {...formCheck(runs, operationSession)}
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
          {...formCheck(runs, declarationSession)}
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
        <NewDesign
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
