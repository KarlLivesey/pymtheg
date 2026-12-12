// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef } from "react";
import { newPlanItem } from "../../src/architecture/planning";
import type { PlanItem } from "../../src/architecture/schema";
import { lookupEntity } from "./useEntityLookup";

export interface RecordRequest {
  id: string;
  count: number;
  addFunction: boolean;
}

export function canAddFunction(kind: string | undefined) {
  return kind === "module" || kind === "component";
}

/** Validate the graph parent against the editor's revision without opening
 * the reader, which would take keyboard focus from the new title. */
export function useGraphFunction(
  request: RecordRequest | undefined,
  revision: string | undefined,
  blocked: boolean,
  start: (request: RecordRequest, revision: string, item: PlanItem) => void,
  setError: (message: string) => void,
) {
  const handled = useRef(0);
  const open = useEffectEvent(start);
  useEffect(() => {
    if (!request?.addFunction || handled.current === request.count) return;
    // An open form or recovered draft takes precedence. Closing it must
    // never launch an edit the user asked for earlier.
    if (blocked) {
      handled.current = request.count;
      return;
    }
    if (!revision) return;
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
