// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef } from "react";
import { newPlanItem } from "../../src/architecture/planning";
import type { PlanItem } from "../../src/architecture/schema";
import { lookupEntity } from "./useEntityLookup";

export type RecordAction =
  | { id: string; add?: never }
  | { id: string; add: "function" }
  | { add: "module" };

export type RecordRequest = RecordAction & { count: number };

export function canAddFunction(kind: string | undefined) {
  return kind === "module" || kind === "component";
}

/** Validate the graph parent against the editor's revision without opening
 * the reader, which would take keyboard focus from the new title. */
export function useGraphCreate(
  request: RecordRequest | undefined,
  revision: string | undefined,
  blocked: boolean,
  start: (request: RecordRequest, revision: string, item: PlanItem) => void,
  setError: (message: string) => void,
) {
  const handled = useRef(0);
  const open = useEffectEvent(start);
  useEffect(() => {
    if (!request?.add || handled.current === request.count) return;
    // An open form or recovered draft takes precedence. Closing it must
    // never launch an edit the user asked for earlier.
    if (blocked) {
      handled.current = request.count;
      return;
    }
    if (revision === undefined) return;
    // An empty revision is the first save in a new project.
    if (request.add === "module") {
      handled.current = request.count;
      open(request, revision, { ...newPlanItem(""), kind: "module" });
      return;
    }
    const controller = new AbortController();
    void lookupEntity(revision, request.id, controller.signal)
      .then((parent) => {
        if (controller.signal.aborted) return;
        handled.current = request.count;
        if (!parent || parent.conflictOf || !canAddFunction(parent.kind)) {
          setError("This module has changed. Reopen it in the design graph.");
          return;
        }
        open(request, revision, {
          ...newPlanItem(""),
          kind: "function",
          parent: parent.id,
        });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e));
      });
    return () => controller.abort();
  }, [request, revision, blocked, setError]);
}
