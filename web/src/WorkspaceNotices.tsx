// SPDX-License-Identifier: MIT
// Notices above the work area: recovery and persistence failures, unfinished
// form drafts whose form is closed (resume, download or discard each), the
// recovery notice, a buffer changed elsewhere and the latest error or notice.
import type { ProjectView } from "../../src/studio/protocol";
import type { RangeDraft } from "../../src/studio/range-data";
import type { RecoveryView } from "../../src/studio/recovery";
import { api, project as readProject } from "./api";
import { downloadJson } from "./app-helpers";
import type { useDeclarationForms } from "./useDeclarationForms";
import type { FormDrafts } from "./useFormDrafts";
import type { useInterfaceForm } from "./useInterfaceForm";
import type { useTypeForm } from "./useTypeForm";
import { Button } from "./ui/Button";

export function WorkspaceNotices({
  recoveryError,
  project,
  onRecoveryReview,
  onError,
  persistenceError,
  drafts,
  newFile,
  onResumeNewDesign,
  interfaceForm,
  typeForm,
  declarationForms,
  onOpenRange,
  recoveryNotice,
  onDismissRecoveryNotice,
  staleFile,
  onCompareSaved,
  error,
  notice,
  onDismissMessage,
}: {
  // Shown while recovery has failed.
  recoveryError: string | null;
  project: ProjectView | null;
  onRecoveryReview: (review: RecoveryView) => void;
  onError: (message: string) => void;
  persistenceError: string | null | undefined;
  drafts: FormDrafts;
  // The new-design form is open.
  newFile: boolean;
  onResumeNewDesign: () => void;
  interfaceForm: ReturnType<typeof useInterfaceForm>;
  typeForm: ReturnType<typeof useTypeForm>;
  declarationForms: ReturnType<typeof useDeclarationForms>;
  onOpenRange: (draft: RangeDraft) => void;
  recoveryNotice: string;
  onDismissRecoveryNotice: () => void;
  // The open file when its buffer is stale against a change made elsewhere.
  staleFile: string | null;
  onCompareSaved: () => void;
  error: string;
  notice: string;
  onDismissMessage: () => void;
}) {
  const {
    newDesign,
    setNewDesign,
    interfaceDraft,
    setInterfaceDraft,
    declarationDraft,
    setDeclarationDraft,
    operationDraft,
    setOperationDraft,
    typeDraft,
    setTypeDraft,
    rangeDrafts,
    setRangeDrafts,
  } = drafts;
  const { interfaceSession, resumeInterface } = interfaceForm;
  const { typeSession, openType } = typeForm;
  const { declarationOpen, openDeclaration, operationSession, openOperation } =
    declarationForms;
  return (
    <>
      {recoveryError !== null && (
        <div className="message error-message" role="alert">
          {recoveryError}
          <Button
            bar
            onClick={() =>
              void api("recovery")
                .then((data) => {
                  const checked = readProject({
                    ...project,
                    recovery: data,
                  });
                  onRecoveryReview(checked.recovery);
                })
                .catch((e) => onError(String(e)))
            }
          >
            Review recovery and retry
          </Button>
        </div>
      )}
      {persistenceError && (
        <div className="message error-message" role="alert">
          {persistenceError}
        </div>
      )}
      {newDesign && !newFile && (
        <div className="message notice-message" role="status">
          Unfinished new design: {newDesign.path}.
          <Button bar onClick={onResumeNewDesign}>
            Resume new design
          </Button>
          <Button bar onClick={() => setNewDesign(null)}>
            Discard new design
          </Button>
        </div>
      )}
      {interfaceDraft && !interfaceSession && (
        <div className="message notice-message" role="status">
          Unfinished interface: {interfaceDraft.edit.name} (
          {interfaceDraft.file}). Your form fields are saved locally.
          <Button bar onClick={() => void resumeInterface()}>
            Resume interface form
          </Button>
          <Button
            bar
            onClick={() => downloadJson(interfaceDraft, "interface-draft.json")}
          >
            Download form
          </Button>
          <Button bar onClick={() => setInterfaceDraft(null)}>
            Discard form
          </Button>
        </div>
      )}
      {declarationDraft && !declarationOpen && (
        <section
          className="message recovery-warning"
          aria-label="Unfinished new declaration"
        >
          <p>
            Unfinished{" "}
            {declarationDraft.resourceEdit
              ? "lifecycle edit"
              : declarationDraft.declaration.kind}{" "}
            in {declarationDraft.file}. Your form is saved separately from
            source.
          </p>
          <button
            className="button secondary"
            onClick={() => void openDeclaration()}
          >
            Resume declaration form
          </button>
          <button
            className="text-link"
            onClick={() => setDeclarationDraft(null)}
          >
            Discard declaration form
          </button>
        </section>
      )}
      {operationDraft && !operationSession && (
        <section
          className="message recovery-warning"
          aria-label="Unfinished operation contract"
        >
          <p>
            Unfinished operation contract: {operationDraft.name} (
            {operationDraft.file}). Your form is saved separately from source.
          </p>
          <button
            className="button secondary"
            onClick={() => void openOperation()}
          >
            Resume operation form
          </button>
          <Button
            bar
            onClick={() => downloadJson(operationDraft, "operation-draft.json")}
          >
            Download operation form
          </Button>
          <button className="text-link" onClick={() => setOperationDraft(null)}>
            Discard operation form
          </button>
        </section>
      )}
      {typeDraft && !typeSession && (
        <div className="message notice-message" role="status">
          Unfinished data shape: {typeDraft.name} ({typeDraft.file}). Your form
          fields are saved locally.
          <Button bar onClick={() => void openType()}>
            Resume data-shape form
          </Button>
          <Button
            bar
            onClick={() => downloadJson(typeDraft, "data-shape-draft.json")}
          >
            Download data-shape draft
          </Button>
          <Button bar onClick={() => setTypeDraft(null)}>
            Discard data-shape form
          </Button>
        </div>
      )}
      {rangeDrafts.length > 0 && (
        <div
          className="message notice-message"
          role="region"
          aria-label="Unfinished range edits"
        >
          <strong>
            {rangeDrafts.length} unfinished range edit
            {rangeDrafts.length === 1 ? "" : "s"}
          </strong>
          {rangeDrafts.map((draft) => (
            <div key={`${draft.file}/${draft.key}`}>
              <span>
                {draft.file} · {draft.label}: {draft.min || "(blank)"} to{" "}
                {draft.max || "(blank)"}
              </span>
              <Button bar onClick={() => onOpenRange(draft)}>
                Open range for {draft.label}
              </Button>
              <Button
                bar
                onClick={() =>
                  setRangeDrafts((old) => old.filter((item) => item !== draft))
                }
              >
                Discard range for {draft.label}
              </Button>
            </div>
          ))}
        </div>
      )}
      {recoveryNotice && (
        <div className="message notice-message" role="status">
          {recoveryNotice}
          <Button
            bar
            aria-label="Dismiss recovery notice"
            onClick={onDismissRecoveryNotice}
          >
            ×
          </Button>
        </div>
      )}
      {staleFile !== null && (
        <section
          className="message notice-message"
          role="status"
          aria-label="Source changed in another window"
        >
          <span>
            {staleFile} changed in another window. Your buffer was kept; reload
            or compare before saving.
          </span>
          <button className="text-link" onClick={onCompareSaved}>
            Compare saved version
          </button>
        </section>
      )}
      {(error || notice) && (
        <div
          className={`message ${error ? "error-message" : "notice-message"}`}
          role={error ? "alert" : "status"}
        >
          {error || notice}
          <Button bar aria-label="Dismiss message" onClick={onDismissMessage}>
            ×
          </Button>
        </div>
      )}
    </>
  );
}
