// SPDX-License-Identifier: MIT
// The interface form workflow: check the source, describe or resume the
// interface, resolve a resumed draft whose interface moved, and record edits.
import { useEffect, useState } from "react";
import {
  readInterfaceDraft,
  readSignatureDescription,
  type InterfaceBaseline,
  type InterfaceDraft,
  type SignatureDescription,
  type SignatureEdit,
} from "../../src/editing/interface-data";
import type { StudioRun, SymbolView } from "../../src/studio/protocol";
import { api } from "./api";
import { object, relativePath, type RunCheck } from "./app-helpers";

export function useInterfaceForm({
  interfaceDraft,
  setInterfaceDraft,
  runs,
  root,
  relative,
  runCheck,
  authoringSymbol,
  setError,
}: {
  interfaceDraft: InterfaceDraft | null;
  setInterfaceDraft: (draft: InterfaceDraft | null) => void;
  runs: StudioRun[];
  root: string | undefined;
  relative: (name: string) => string;
  runCheck: RunCheck;
  authoringSymbol: () => SymbolView | undefined;
  setError: (message: string) => void;
}) {
  const [interfaceConflict, setInterfaceConflict] = useState<{
      runId: string;
      draft: InterfaceDraft;
      description: SignatureDescription | null;
      conflicts: string[];
      candidates: { symbolId: string; name: string }[];
    } | null>(null),
    [pendingInterface, setPendingInterface] = useState<{
      runId: string;
      symbolId: string;
      draft?: InterfaceDraft;
    } | null>(null),
    [interfaceSession, setInterfaceSession] = useState<{
      runId: string;
      description: SignatureDescription;
      baseText: string;
    } | null>(null);
  async function resumeInterface() {
    if (!interfaceDraft) return;
    const checked = await runCheck("check", interfaceDraft.file);
    if (checked)
      setPendingInterface({
        runId: checked.id,
        symbolId: interfaceDraft.symbolId,
        draft: interfaceDraft,
      });
  }
  async function openInterface(symbolId?: string) {
    if (interfaceDraft) {
      await resumeInterface();
      return;
    }
    // A checked block already supplies its identity. During automatic checking
    // the current symbol list can be temporarily empty; revalidate that identity
    // in the new run instead of silently dropping the user's action.
    const target = symbolId ?? authoringSymbol()?.id;
    if (!target) return;
    const checked = await runCheck("check");
    if (checked) setPendingInterface({ runId: checked.id, symbolId: target });
  }
  // A requested interface opens once its check finishes.
  const interfaceCheck = pendingInterface
    ? runs.find(
        (r) => r.id === pendingInterface.runId && r.status !== "running",
      )
    : undefined;
  const [interfaceRequest, setInterfaceRequest] = useState<{
    requested: NonNullable<typeof pendingInterface>;
    checked: StudioRun;
    root: string | undefined;
  } | null>(null);
  if (pendingInterface && interfaceCheck) {
    setPendingInterface(null);
    if (interfaceCheck.report)
      setInterfaceRequest({
        requested: pendingInterface,
        checked: interfaceCheck,
        root,
      });
    else setError("The source could not be checked for interface editing.");
  }
  useEffect(() => {
    if (!interfaceRequest) return;
    const { requested, checked, root } = interfaceRequest;
    void api("interface", {
      action: requested.draft ? "resume" : "describe",
      ...requested,
    })
      .then((raw) => {
        let restored: InterfaceDraft | undefined;
        if (requested.draft) {
          if (
            !object(raw) ||
            !Array.isArray(raw.conflicts) ||
            !raw.conflicts.every((c) => typeof c === "string")
          )
            throw Error("Invalid interface resume response");
          if (raw.conflicts.length) {
            const candidates = Array.isArray(raw.candidates)
              ? raw.candidates.filter(
                  (c): c is { symbolId: string; name: string } =>
                    object(c) &&
                    typeof c.symbolId === "string" &&
                    typeof c.name === "string",
                )
              : [];
            setInterfaceConflict({
              runId: requested.runId,
              draft: requested.draft,
              description: raw.description
                ? readSignatureDescription(raw.description)
                : null,
              conflicts: raw.conflicts,
              candidates,
            });
            return;
          }
          restored = readInterfaceDraft(raw.draft);
        }
        const description = readSignatureDescription(
          requested.draft && object(raw) ? raw.description : raw,
        );
        setInterfaceDraft(
          restored ?? {
            baseline: {
              ...(description.headerHash
                ? { headerHash: description.headerHash }
                : {}),
              signature: {
                name: description.name,
                inputs: description.inputs,
                output: description.output,
                effects: description.effects,
              },
              types: [],
            },
            file: relativePath(root, description.file),
            symbolId: description.symbolId,
            snapshotId: description.snapshotId,
            edit: {
              name: description.name,
              inputs: description.inputs,
              output: description.output,
              effects: description.effects,
            },
          },
        );
        const source = checked.report!.snapshot.files.find(
          (s) => s.file === description.file,
        );
        if (!source)
          throw Error("The checked interface source is unavailable.");
        setInterfaceSession({
          runId: requested.runId,
          description,
          baseText: source.text,
        });
      })
      .catch((e) => setError(String(e)));
  }, [interfaceRequest, setInterfaceDraft, setError]);
  // Show another candidate's checked interface beside a moved draft.
  async function chooseConflictCandidate(symbolId: string) {
    if (!interfaceConflict) return;
    try {
      const description = readSignatureDescription(
        await api("interface", {
          action: "describe",
          runId: interfaceConflict.runId,
          symbolId,
        }),
      );
      setInterfaceConflict((old) => (old ? { ...old, description } : old));
    } catch (error) {
      setError(String(error));
    }
  }
  // Continue a moved draft against the chosen interface.
  function continueFromConflict(combinedEdit: SignatureEdit) {
    if (!interfaceConflict) return;
    const { description, draft, runId } = interfaceConflict;
    if (!description) return;
    const checked = runs.find((r) => r.id === runId);
    const source = checked?.report?.snapshot.files.find(
      (s) => s.file === description.file,
    );
    if (!source) {
      setError(
        "This checked snapshot is unavailable. Keep the form and check again.",
      );
      return;
    }
    setInterfaceDraft({
      ...draft,
      edit: combinedEdit,
      symbolId: description.symbolId,
      file: relative(description.file),
      snapshotId: description.snapshotId,
      baseline: {
        signature: description,
        ...(description.headerHash
          ? { headerHash: description.headerHash }
          : {}),
        types: [],
      },
    });
    setInterfaceSession({ description, runId, baseText: source.text });
    setInterfaceConflict(null);
  }
  // Keep the open form's edit as the recoverable draft.
  function recordEdit(edit: SignatureEdit, types: InterfaceBaseline["types"]) {
    if (!interfaceSession) return;
    setInterfaceDraft({
      file: relative(interfaceSession.description.file),
      symbolId: interfaceSession.description.symbolId,
      snapshotId: interfaceSession.description.snapshotId,
      baseline: {
        ...((interfaceDraft?.baseline?.headerHash ??
        interfaceSession.description.headerHash)
          ? {
              headerHash:
                interfaceDraft?.baseline?.headerHash ??
                interfaceSession.description.headerHash!,
            }
          : {}),
        signature: interfaceDraft?.baseline?.signature ?? {
          name: interfaceSession.description.name,
          inputs: interfaceSession.description.inputs,
          output: interfaceSession.description.output,
          effects: interfaceSession.description.effects,
        },
        types,
      },
      edit,
    });
  }
  return {
    pendingInterface,
    interfaceSession,
    setInterfaceSession,
    interfaceConflict,
    setInterfaceConflict,
    resumeInterface,
    openInterface,
    chooseConflictCandidate,
    continueFromConflict,
    recordEdit,
  };
}
