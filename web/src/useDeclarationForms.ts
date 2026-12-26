// SPDX-License-Identifier: MIT
// Opening the declaration and operation-contract forms: each open checks the
// form's source first, and a newer open or close supersedes a pending one.
import type React from "react";
import { useRef, useState } from "react";
import type { DeclarationDraft } from "../../src/editing/declaration-data";
import type { OperationDraft } from "../../src/editing/operation-data";
import type { SymbolView } from "../../src/studio/protocol";
import type { RunCheck } from "./app-helpers";

export function useDeclarationForms({
  declarationDraft,
  operationDraft,
  symbols,
  relative,
  fileRef,
  runCheck,
  openFile,
  setError,
  setNotice,
}: {
  declarationDraft: DeclarationDraft | null;
  operationDraft: OperationDraft | null;
  symbols: SymbolView[];
  relative: (name: string) => string;
  fileRef: React.RefObject<string>;
  runCheck: RunCheck;
  openFile: (path: string, check?: boolean) => Promise<boolean | undefined>;
  setError: (message: string) => void;
  setNotice: (message: string) => void;
}) {
  const [operationSession, setOperationSession] = useState<{
      file: string;
      name: string;
      runId?: string;
      error?: string;
    } | null>(null),
    [declarationOpen, setDeclarationOpen] = useState(false),
    [declarationSession, setDeclarationSession] = useState<{
      file: string;
      resourceName?: string;
      runId?: string;
      error?: string;
    } | null>(null);
  const declarationGeneration = useRef(0);
  function closeDeclaration() {
    declarationGeneration.current++;
    setDeclarationOpen(false);
  }
  const operationGeneration = useRef(0);
  function closeOperation() {
    operationGeneration.current++;
    setOperationSession(null);
  }
  async function openOperation(symbolId?: string) {
    const symbol = symbolId
      ? symbols.find(
          (item) => item.id === symbolId && ["op", "flow"].includes(item.kind),
        )
      : undefined;
    if (symbolId && !symbol) {
      setError("Check the current source before editing this operation.");
      return;
    }
    const name = symbol?.name ?? operationDraft?.name ?? operationSession?.name;
    const target = symbol
      ? relative(symbol.span.file)
      : (operationDraft?.file ?? operationSession?.file);
    if (!name || !target) return;
    if (
      operationDraft &&
      (operationDraft.file !== target || operationDraft.name !== name)
    ) {
      setNotice(
        "Another operation form is unfinished. Resume or discard it before opening this operation.",
      );
      return;
    }
    const generation = ++operationGeneration.current;
    if (!(await openFile(target, false))) {
      setOperationSession(null);
      return;
    }
    if (generation !== operationGeneration.current) return;
    setOperationSession({ file: target, name });
    const run = await runCheck("check", target);
    if (operationGeneration.current !== generation) return;
    setOperationSession(
      run
        ? { file: target, name, runId: run.id }
        : {
            file: target,
            name,
            error:
              "The source could not be checked. Keep the form, correct the source and check again.",
          },
    );
  }
  async function openResource(symbolId: string) {
    const symbol = symbols.find(
      (item) => item.id === symbolId && item.kind === "resource",
    );
    if (!symbol) {
      setError("Check the current source before editing this lifecycle.");
      return;
    }
    if (
      declarationDraft &&
      (!declarationDraft.resourceEdit ||
        declarationDraft.resourceEdit.name !== symbol.name ||
        declarationDraft.file !== relative(symbol.span.file))
    ) {
      setError(
        "Another declaration form is unfinished. Resume or discard it before editing this lifecycle.",
      );
      return;
    }
    await openDeclaration(symbol.name);
  }
  async function openDeclaration(
    resourceName = declarationDraft?.resourceEdit?.name,
  ) {
    const target = declarationDraft?.file ?? fileRef.current;
    const generation = ++declarationGeneration.current;
    setDeclarationSession({
      file: target,
      ...(resourceName ? { resourceName } : {}),
    });
    setDeclarationOpen(true);
    const run = await runCheck("check", target);
    if (generation !== declarationGeneration.current) return;
    setDeclarationSession(
      run
        ? {
            file: target,
            runId: run.id,
            ...(resourceName ? { resourceName } : {}),
          }
        : {
            file: target,
            ...(resourceName ? { resourceName } : {}),
            error:
              "The source could not be checked. Keep the form and correct the source, then try again.",
          },
    );
  }
  return {
    declarationOpen,
    declarationSession,
    operationSession,
    closeDeclaration,
    closeOperation,
    openOperation,
    openResource,
    openDeclaration,
  };
}
