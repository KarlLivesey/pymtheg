// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef } from "react";
import { newPlanItem } from "../../src/architecture/planning";
import { isFunctionKind } from "../../src/architecture/function-design";
import type { PlanItem } from "../../src/architecture/schema";
import { lookupEntity } from "./useEntityLookup";

export type RecordAction =
  | { id: string; action?: never }
  | { id: string; action: "add-function" }
  | { action: "add-module" }
  /** A new record in its own form, not the map's. */
  | { action: "add"; title: string };

export type RecordRequest = RecordAction & { count: number };

export function canAddFunction(kind: string | undefined) {
  return kind === "module" || kind === "component";
}

export function graphEditable(kind: string) {
  return canAddFunction(kind) || isFunctionKind(kind);
}

/** Reads the parent of a new function at the editor's revision, without
 * opening a reader that would take the keyboard focus. */
export function useGraphEditor(
  request: RecordRequest | undefined,
  revision: string | undefined,
  blocked: boolean,
  start: (request: RecordRequest, revision: string, item: PlanItem) => void,
  setError: (message: string) => void,
  /** The request is dropped: an open form takes precedence, or what it asks
   * for is not there. */
  onRefused: (request: RecordRequest) => void,
) {
  const handled = useRef(0);
  const open = useEffectEvent(start);
  const refuse = useEffectEvent(onRefused);
  useEffect(() => {
    if (!request?.action || handled.current === request.count) return;
    // An open form or recovered draft takes precedence. Closing it must
    // never launch an edit the user asked for earlier.
    if (blocked) {
      handled.current = request.count;
      refuse(request);
      return;
    }
    if (revision === undefined) return;
    // An empty revision is the first save in a new project.
    if (request.action === "add-module" || request.action === "add") {
      handled.current = request.count;
      open(request, revision, {
        ...newPlanItem(""),
        ...(request.action === "add"
          ? { title: request.title }
          : { kind: "module" }),
      });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void lookupEntity(revision, request.id, signal)
      .then((parent) => {
        if (signal.aborted) return;
        if (!parent || parent.conflictOf || !canAddFunction(parent.kind))
          throw Error(
            "This module has changed. Reopen it in the design graph.",
          );
        handled.current = request.count;
        open(request, revision, {
          ...newPlanItem(""),
          kind: "function",
          parent: parent.id,
        });
      })
      .catch((e) => {
        if (signal.aborted) return;
        // A later revision may reuse the same ID. Only a fresh request
        // should open it after this one has failed.
        handled.current = request.count;
        refuse(request);
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, [request, revision, blocked, setError]);
}
