// SPDX-License-Identifier: MIT
// Opening the data-shape form: check the source, find the requested shape in
// that check, then load its definition and the types it can refer to.
import { useEffect, useRef, useState } from "react";
import {
  readTypeDefinition,
  type TypeDefinitionDescription,
} from "../../src/editing/interface-data";
import type { StudioRun, SymbolView } from "../../src/studio/protocol";
import type { TypeDraft } from "../../src/editing/type-edit-data";
import { api } from "./api";
import { object, type RunCheck } from "./app-helpers";

export function useTypeForm({
  typeDraft,
  file,
  symbols,
  runs,
  relative,
  runCheck,
  setNotice,
  setError,
}: {
  typeDraft: TypeDraft | null;
  file: string;
  symbols: SymbolView[];
  runs: StudioRun[];
  relative: (name: string) => string;
  runCheck: RunCheck;
  setNotice: (message: string) => void;
  setError: (message: string) => void;
}) {
  const typeRequestGeneration = useRef(0);
  const [pendingType, setPendingType] = useState<{
      runId: string;
      generation: number;
      symbolId?: string;
      draft: TypeDraft | null;
    } | null>(null),
    [typeSession, setTypeSession] = useState<{
      runId: string;
      description: TypeDefinitionDescription;
      knownTypes: {
        name: string;
        kind: "record" | "choice";
        symbolId: string;
      }[];
    } | null>(null);
  async function openType(symbolId?: string) {
    if (typeDraft && symbolId) {
      const symbol = symbols.find((item) => item.id === symbolId);
      if (
        !symbol ||
        symbol.name !== typeDraft.name ||
        relative(symbol.span.file) !== typeDraft.file
      ) {
        setNotice(
          "An unfinished data-shape form is already saved. Resume or discard it before opening another shape.",
        );
        return;
      }
    }
    const generation = ++typeRequestGeneration.current;
    const checked = await runCheck("check", typeDraft?.file ?? file);
    if (checked && generation === typeRequestGeneration.current)
      setPendingType({
        runId: checked.id,
        generation,
        ...(symbolId ? { symbolId } : {}),
        draft: typeDraft,
      });
  }
  function cancelTypeOpening() {
    typeRequestGeneration.current++;
    setPendingType(null);
  }
  // A requested data shape opens once its check finishes.
  const typeCheck = pendingType
    ? runs.find(
        (run) => run.id === pendingType.runId && run.status !== "running",
      )
    : undefined;
  const typeTarget =
    pendingType && typeCheck
      ? pendingType.draft
        ? typeCheck.symbols.find(
            (symbol) =>
              symbol.kind === "type" &&
              symbol.name === pendingType.draft!.name &&
              relative(symbol.span.file) === pendingType.draft!.file,
          )?.id
        : pendingType.symbolId
      : undefined;
  if (pendingType && typeCheck && (!typeCheck.report || !typeTarget)) {
    setError(
      "This data shape could not be found in the current source. Your saved form is retained; restore the shape or download the draft before replacing it.",
    );
    setPendingType(null);
  }
  useEffect(() => {
    if (!pendingType || !typeCheck?.report || !typeTarget) return;
    const controller = new AbortController(),
      requested = pendingType,
      checked = typeCheck,
      target = typeTarget;
    void api(
      "interface",
      { action: "type", runId: checked.id, symbolId: target },
      controller.signal,
    )
      .then(async (raw) => {
        const description = readTypeDefinition(raw);
        if (!description.definition)
          throw Error(
            description.unsupported ??
              "This data shape cannot be edited in the form.",
          );
        const catalog = await api(
          "interface",
          { action: "types", runId: checked.id, file: description.file },
          controller.signal,
        );
        if (!object(catalog) || !Array.isArray(catalog.types))
          throw Error("The available types could not be read.");
        const knownTypes: {
          name: string;
          symbolId: string;
          kind: "record" | "choice";
        }[] = catalog.types.flatMap((entry) =>
          object(entry) &&
          typeof entry.name === "string" &&
          typeof entry.symbolId === "string" &&
          (entry.kind === "record" || entry.kind === "choice")
            ? [
                {
                  name: entry.name,
                  symbolId: entry.symbolId,
                  kind: entry.kind,
                },
              ]
            : [],
        );
        if (
          !controller.signal.aborted &&
          requested.generation === typeRequestGeneration.current
        )
          setTypeSession({ runId: checked.id, description, knownTypes });
      })
      .catch((error) => {
        if (
          !controller.signal.aborted &&
          requested.generation === typeRequestGeneration.current
        )
          setError(String(error));
      })
      .finally(() => {
        if (
          !controller.signal.aborted &&
          requested.generation === typeRequestGeneration.current
        )
          setPendingType((pending) => (pending === requested ? null : pending));
      });
    return () => controller.abort();
  }, [pendingType, typeCheck, typeTarget, setError]);
  return {
    pendingType,
    typeSession,
    setTypeSession,
    openType,
    cancelTypeOpening,
  };
}
