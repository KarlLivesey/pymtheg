// SPDX-License-Identifier: MIT
import { useDraftState, type DraftEdit } from "./useDraftUpdate";
import { useDeclarationFocus } from "./useDeclarationFocus";
import { ProjectTypeContext } from "./ProjectTypeSearch";
import { declarationTypeReferences } from "../../src/editing/declaration-references";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import type { z } from "zod";
import { api } from "./api";
import { RecipeFields } from "./RecipeForm";
import { InterfaceTypeEditor } from "./InterfaceTypeEditor";
import { MachineDefinitionEditor } from "./MachineDefinitionEditor";
import { OperationRulesEditor } from "./OperationRulesEditor";
import { DeclarationEditorConflict } from "./DeclarationEditorConflict";
import { DeclarationEditorPreview } from "./DeclarationEditorPreview";
import { DeclarationEditorResource } from "./DeclarationEditorResource";
import { DeclarationEditorWork } from "./DeclarationEditorWork";
import {
  contextSchema,
  knownDeclarationTypes,
  withImportedType,
} from "./DeclarationEditorTypes";
import { defaultRecipeOptions } from "../../src/editing/recipes";
import {
  initialDeclaration,
  declarationKinds,
  declarationInfo,
  declarationDraftSchema,
  resourceDescriptionSchema,
  type ResourceDescription,
  type NewDeclaration,
  type DeclarationDraft,
} from "../../src/editing/declaration-data";
import {
  readSourceEditPreview,
  type SourceEditPreview,
} from "../../src/editing/interface-data";
import { Button } from "./ui/Button";
import { useStaysOpen } from "./ui/useStaysOpen";

const applying = "Applying…";

export function DeclarationEditor({
  file,
  resourceName,
  runId,
  initialDraft,
  onDraft,
  onClose,
  onRefresh,
  onApply,
  recoverySaved,
  loadError: checkError,
}: {
  file: string;
  resourceName?: string | undefined;
  runId: string | undefined;
  initialDraft: DeclarationDraft | null;
  onDraft: (draft: DeclarationDraft) => void;
  onClose: () => void;
  onRefresh: () => void;
  onApply: (preview: SourceEditPreview) => Promise<void>;
  recoverySaved: boolean;
  loadError?: string | undefined;
}) {
  const [resumed] = useState(!!initialDraft);
  const [declaration, setDeclaration, readDeclaration] =
    useDraftState<NewDeclaration | null>(initialDraft?.declaration ?? null);
  const [importedTypes, setImportedTypes] = useState(
    initialDraft?.typeSelections ?? [],
  );
  const importedTypesRef = useRef(importedTypes);
  const [resourceEdit, setResourceEdit] = useState(initialDraft?.resourceEdit);
  const [resourceConflict, setResourceConflict] =
    useState<ResourceDescription | null>(null);
  const editingResource = !!(resourceName || initialDraft?.resourceEdit);
  const { retry, firstChoice, choices, fields } =
    useDeclarationFocus(editingResource);
  const [context, setContext] = useState<z.infer<typeof contextSchema> | null>(
    null,
  );
  const [preview, setPreview] = useState<SourceEditPreview | null>(null);
  const [contextError, setContextError] = useState("");
  const loadError = checkError || contextError;
  const [error, setError] = useState("");
  /** What is under way, in words. */
  const [busy, setBusy] = useState("");
  // A preview only reads: one can leave meanwhile, and the form is kept.
  const { close, waits } = useStaysOpen(busy === applying, onClose);
  const generation = useRef(0),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Another checked run, file or lifecycle discards the loaded context.
  const loadedFor = `${runId}\u0000${file}\u0000${resourceName}`;
  const [shownFor, setShownFor] = useState(loadedFor);
  if (shownFor !== loadedFor) {
    setShownFor(loadedFor);
    setContext(null);
    setContextError("");
    setPreview(null);
    setError("");
    setBusy("");
  }
  // Loads the context; an unfinished lifecycle form keeps its own baseline.
  const load = useEffectEvent((runId: string, abort: AbortController) => {
    void api(
      "declaration",
      editingResource
        ? {
            action: "resource-context",
            runId,
            file,
            name: resourceName ?? resourceEdit?.name,
          }
        : { action: "context", runId, file },
      abort.signal,
    )
      .then((raw) => {
        if (abort.signal.aborted) return;
        if (!editingResource) {
          setContext(contextSchema.parse(raw));
          return;
        }
        const current = resourceDescriptionSchema.parse(raw);
        if (!current.definition)
          throw Error(
            current.unsupported ?? "This lifecycle needs Text editing.",
          );
        setContext({
          file: current.file,
          sourceHash: current.sourceHash,
          snapshotId: current.snapshotId,
          types: [],
          canCreate: true,
          notice: null,
        });
        if (!resourceEdit) {
          setDeclaration(current.definition);
          setResourceEdit({
            name: current.name,
            baseline: current.definition,
            declarationHash: current.declarationHash,
          });
        } else {
          setResourceConflict(
            JSON.stringify(resourceEdit.baseline) ===
              JSON.stringify(current.definition)
              ? null
              : current,
          );
        }
      })
      .catch((error) => {
        if (!abort.signal.aborted) setContextError(String(error));
      });
  });
  useEffect(() => {
    generation.current++;
    if (!runId) return;
    const abort = new AbortController();
    load(runId, abort);
    return () => abort.abort();
  }, [runId, file, resourceName]);
  function change(
    value: NewDeclaration | DraftEdit<NewDeclaration>,
    edit = resourceEdit,
  ) {
    const current = readDeclaration();
    if (typeof value === "function" && !current) return;
    const next = typeof value === "function" ? value(current!) : value;
    try {
      const refs = declarationTypeReferences(next);
      const draft = declarationDraftSchema.parse({
        file,
        declaration: next,
        typeSelections: importedTypesRef.current.filter((item) =>
          refs.has(item.symbolId),
        ),
        ...(edit ? { resourceEdit: edit } : {}),
      });
      onDraft(draft);
      generation.current++;
      setDeclaration(draft.declaration);
      setPreview(null);
      setError("");
    } catch {
      setError(
        "This change exceeds the declaration form's limits. Keep names within 120 characters; event models allow 20 states, events, safety rules or changes per event. Operations allow 20 caller rules and 20 return rules. Expressions can have up to 1,000 characters. Other forms allow 20 inputs or fields and five nested type levels. The previous form is kept.",
      );
    }
  }
  async function previewChanges() {
    if (!context || !declaration || !runId || resourceConflict) return;
    const request = ++generation.current;
    setBusy("Reading the preview…");
    setError("");
    try {
      const next = readSourceEditPreview(
        await api(
          editingResource ? "interface" : "declaration",
          editingResource
            ? {
                action: "preview-resource",
                runId,
                symbolId: context.file + "#" + resourceEdit!.name,
                sourceHash: context.sourceHash,
                edit: declaration,
              }
            : {
                action: "preview",
                runId,
                file,
                sourceHash: context.sourceHash,
                declaration,
                typeSelections: importedTypesRef.current.filter((item) =>
                  declarationTypeReferences(declaration).has(item.symbolId),
                ),
              },
        ),
      );
      if (mounted.current && generation.current === request) {
        if (
          (next.baseSnapshotId ?? next.snapshotId) !== context.snapshotId ||
          next.file !== context.file
        )
          throw Error("The preview belongs to another source snapshot.");
        setPreview(next);
      }
    } catch (error) {
      if (mounted.current && generation.current === request)
        setError(String(error));
    } finally {
      if (mounted.current && generation.current === request) setBusy("");
    }
  }
  // Resolving a lifecycle conflict rebases the form on the current lifecycle.
  function resolveConflict(value: NewDeclaration) {
    const edit = {
      name: resourceConflict!.name,
      baseline: resourceConflict!.definition!,
      declarationHash: resourceConflict!.declarationHash,
    };
    setResourceEdit(edit);
    change(value, edit);
    setResourceConflict(null);
  }
  const resource = declaration?.kind === "resource" ? declaration : null;
  const knownTypes = knownDeclarationTypes(context?.types ?? [], importedTypes);
  const checking = "Checking the current source and its available types…";
  return (
    <ProjectTypeContext.Provider
      value={
        editingResource
          ? null
          : {
              file,
              runId,
              register: (item) => {
                const next = withImportedType(
                  importedTypesRef.current,
                  item,
                  declarationTypeReferences(declaration),
                );
                importedTypesRef.current = next;
                setImportedTypes(next);
              },
            }
      }
    >
      <div className="modal-backdrop" onClick={close}>
        <section
          className={`modal interface-modal declaration-editor${resource ? " resource-editor" : ""}${declaration?.kind === "machine" ? " machine-editor" : ""}`}
          role="dialog"
          aria-modal="true"
          aria-label={
            editingResource ? "Edit resource lifecycle" : "Add to this design"
          }
          onClick={(e) => e.stopPropagation()}
        >
          <div className="modal-heading">
            <div>
              <h2>
                {editingResource
                  ? "Edit resource lifecycle"
                  : "Add to this design"}
              </h2>
              <p>{file}</p>
            </div>
            <button className="text-link" onClick={close}>
              Close
            </button>
          </div>
          {resumed && (
            <p className="message">
              Resumed your unfinished declaration for {file}. Review it against
              the current source before applying it.
            </p>
          )}
          <p>
            {editingResource
              ? "Change the lifecycle rules, preview affected components, then apply to the unsaved design. Existing uses are not automatically renamed."
              : "Describe one part of your system. Preview it, then add it to the unsaved design. Your existing source stays intact."}
          </p>
          {resourceConflict && (
            <DeclarationEditorConflict
              declaration={declaration}
              resourceEdit={resourceEdit}
              resourceConflict={resourceConflict}
              onResolve={resolveConflict}
            />
          )}
          {!declaration && !context && (
            <div>
              <p role={error || loadError ? "alert" : "status"}>
                {error ||
                  loadError ||
                  (editingResource
                    ? "Loading the current lifecycle…"
                    : checking)}
              </p>
              {(editingResource || loadError) && (
                <Button ref={retry} onClick={onRefresh}>
                  Check current source
                </Button>
              )}
            </div>
          )}
          {!declaration ? (
            !editingResource && (
              <div ref={choices} className="declaration-choices">
                {declarationKinds.map((kind, index) => (
                  <button
                    ref={index === 0 ? firstChoice : undefined}
                    className="button secondary"
                    key={kind}
                    onClick={() => change(initialDeclaration(kind))}
                  >
                    <strong>{declarationInfo[kind].label}</strong>
                    <span>{declarationInfo[kind].description}</span>
                  </button>
                ))}
              </div>
            )
          ) : (
            <>
              <p role="status">
                {recoverySaved
                  ? "Form saved locally."
                  : "Saving unfinished form locally…"}
              </p>
              <fieldset
                ref={fields}
                disabled={!!busy}
                className="declaration-fields"
              >
                <legend>{declarationInfo[declaration.kind].label}</legend>
                <p>{declarationInfo[declaration.kind].guidance}</p>
                {!editingResource && (
                  <p className="muted">
                    Starting names and values are examples. Make each field
                    match your design before previewing.
                  </p>
                )}
                {(declaration.kind === "component" ||
                  declaration.kind === "operation") && (
                  <RecipeFields
                    id="component"
                    allowModes
                    projectTypes={knownTypes}
                    options={{
                      ...defaultRecipeOptions,
                      ...declaration.signature,
                    }}
                    onChange={(edit) =>
                      change((current) => {
                        if (
                          current.kind !== "component" &&
                          current.kind !== "operation"
                        )
                          return current;
                        const next = edit({
                          ...defaultRecipeOptions,
                          ...current.signature,
                        });
                        return {
                          ...current,
                          signature: {
                            ...current.signature,
                            name: next.name,
                            inputs: next.inputs,
                            output: next.output,
                            effects: next.effects ?? [],
                          },
                        };
                      })
                    }
                  />
                )}
                {declaration.kind === "type" && (
                  <InterfaceTypeEditor
                    label="Data shape"
                    definitionsOnly
                    value={declaration.definition}
                    knownTypes={knownTypes}
                    onChange={(edit) =>
                      change((current) =>
                        current.kind === "type"
                          ? { ...current, definition: edit(current.definition) }
                          : current,
                      )
                    }
                  />
                )}
                {declaration.kind === "machine" && (
                  <MachineDefinitionEditor
                    value={declaration}
                    onChange={change}
                  />
                )}
                {resource && (
                  <DeclarationEditorResource
                    resource={resource}
                    editingResource={editingResource}
                    change={change}
                  />
                )}
                {declaration.kind === "operation" && (
                  <OperationRulesEditor value={declaration} onChange={change} />
                )}
                {declaration.kind === "operation" && (
                  <DeclarationEditorWork
                    declaration={declaration}
                    change={change}
                  />
                )}
              </fieldset>
              {loadError && (
                <p role="alert" className="message error-message">
                  {loadError}
                </p>
              )}
              {!context && !loadError && <p role="status">{checking}</p>}
              {context?.notice && <p className="message">{context.notice}</p>}
              {error && (
                <p role="alert" className="message error-message">
                  {error}
                </p>
              )}
              {preview && (
                <DeclarationEditorPreview
                  preview={preview}
                  editingResource={editingResource}
                />
              )}
              <div className="modal-actions">
                <Button reason={waits} onClick={close}>
                  Close and keep form
                </Button>
                <button
                  className="button secondary"
                  disabled={!!busy}
                  onClick={onRefresh}
                >
                  Check current source
                </button>
                <button
                  className="button secondary"
                  disabled={!context?.canCreate || !!resourceConflict}
                  aria-disabled={!!busy || undefined}
                  onClick={() => {
                    if (!busy) void previewChanges();
                  }}
                >
                  {editingResource
                    ? "Preview lifecycle changes"
                    : "Preview declaration"}
                </button>
                <Button
                  look="primary"
                  reason={
                    busy || (preview ? undefined : "Preview the changes first")
                  }
                  onClick={() => {
                    if (!preview) return;
                    setBusy(applying);
                    void onApply(preview)
                      .catch((e) => {
                        if (mounted.current) {
                          setError(String(e));
                          setPreview(null);
                        }
                      })
                      .finally(() => {
                        if (mounted.current) setBusy("");
                      });
                  }}
                >
                  {editingResource
                    ? "Apply lifecycle changes and check"
                    : "Add to editor and check"}
                </Button>
              </div>
            </>
          )}
        </section>
      </div>
    </ProjectTypeContext.Provider>
  );
}
