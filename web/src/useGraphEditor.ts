// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef } from "react";
import { isFunctionKind } from "../../src/architecture/function-design";
import type { NewDraft } from "./plan/new-draft";
import { lookupEntity } from "./useEntityLookup";

export type RecordAction =
  | { id: string; action?: never }
  | { id: string; action: "add-function" }
  | { action: "add-module" }
  /** A new record of the list, not the map's. */
  | { action: "add"; title: string };

export type RecordRequest = RecordAction & { count: number };

export function canAddFunction(kind: string | undefined) {
  return kind === "module" || kind === "component";
}

export function graphEditable(kind: string) {
  return canAddFunction(kind) || isFunctionKind(kind);
}

/** What a new record belongs to that was asked for elsewhere: the parent of a
 * function is read first, without opening it. */
type Asked = Pick<NewDraft, "words" | "kind" | "parent">;
export function useGraphEditor(
  request: RecordRequest | undefined,
  revision: string | undefined,
  blocked: boolean,
  start: (request: RecordRequest, asked: Asked) => void,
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
      open(
        request,
        request.action === "add"
          ? { words: request.title, kind: "requirement" }
          : { words: "", kind: "module" },
      );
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
        open(request, {
          words: "",
          kind: "function",
          parent: { id: parent.id, name: parent.name },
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
