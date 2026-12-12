// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef } from "react";
import { newPlanItem } from "../../src/architecture/planning";
import type { PlanItem } from "../../src/architecture/schema";
import { planEdit, readRecord, type PlanTarget } from "./ArchitectureViewData";
import { lookupEntity } from "./useEntityLookup";

export type RecordAction =
  | { id: string; action?: never }
  | { id: string; action: "add-function" | "edit" }
  | { action: "add-module" };

export type RecordRequest = RecordAction & { count: number };

export function canAddFunction(kind: string | undefined) {
  return kind === "module" || kind === "component";
}

export function canEditFunction(kind: string) {
  return kind === "function" || kind === "method";
}

/** Read the edit target or the new function's parent at the editor's
 * revision without opening a reader that would take keyboard focus. */
export function useGraphEditor(
  request: RecordRequest | undefined,
  revision: string | undefined,
  blocked: boolean,
  start: (
    request: RecordRequest,
    revision: string,
    item: PlanItem,
    target?: PlanTarget,
  ) => void,
  setError: (message: string) => void,
) {
  const handled = useRef(0);
  const open = useEffectEvent(start);
  useEffect(() => {
    if (!request?.action || handled.current === request.count) return;
    // An open form or recovered draft takes precedence. Closing it must
    // never launch an edit the user asked for earlier.
    if (blocked) {
      handled.current = request.count;
      return;
    }
    if (revision === undefined) return;
    // An empty revision is the first save in a new project.
    if (request.action === "add-module") {
      handled.current = request.count;
      open(request, revision, { ...newPlanItem(""), kind: "module" });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const prepare = async (
      id: string,
      edit: boolean,
    ): Promise<{ item: PlanItem; target?: PlanTarget }> => {
      if (edit) {
        const detail = await readRecord(revision, id, signal);
        const { entity } = detail;
        if (
          entity.id !== id ||
          entity.conflictOf ||
          !canEditFunction(entity.kind)
        )
          throw Error(
            "This function has changed. Reopen it in the design graph.",
          );
        const { item, target } = planEdit(detail);
        if ("plan:" + item.id !== id || item.kind !== entity.kind)
          throw Error("The stored function does not match this record.");
        return { item, target };
      }
      const parent = await lookupEntity(revision, id, signal);
      if (!parent || parent.conflictOf || !canAddFunction(parent.kind))
        throw Error("This module has changed. Reopen it in the design graph.");
      return {
        item: { ...newPlanItem(""), kind: "function", parent: parent.id },
      };
    };
    void prepare(request.id, request.action === "edit")
      .then(({ item, target }) => {
        if (signal.aborted) return;
        handled.current = request.count;
        open(request, revision, item, target);
      })
      .catch((e) => {
        if (signal.aborted) return;
        // A later revision may reuse the same ID. Only a fresh request
        // should open it after this one has failed.
        handled.current = request.count;
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, [request, revision, blocked, setError]);
}
