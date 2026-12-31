// SPDX-License-Identifier: MIT
// Sends what somebody does to a question. Refused or failed, it says why, and
// what is built already is changed only when they say so.
import { createContext, useContext, useState } from "react";
import type {
  Outcome,
  QuestionPage,
} from "../../../src/studio/questions-protocol";
import { api, isNotKnown, whyNot } from "../api";
import type { Draft } from "./answer-drafts";

type Route = "answer" | "take-back" | "write" | "share" | "draft" | "discard";
/** Said when something is sent, and not once it is saved: by then somebody can
 * be at another question. None where nobody asks for it. */
export const OnSend = createContext<(() => void) | null>(null);
export interface Trouble {
  message: string;
  route: Route;
  /** Does exactly what was asked about, though something is built on the
   * answer before. */
  anyway?: () => void;
}

export function useQuestionSave(
  /** What stands now: a question about something else is no longer one. */
  detail: Pick<QuestionPage, "turnsTotal" | "readAs"> & { answer?: unknown },
  /** What stands in the field, with the notes it is from: what is asked is
   * about sending this and nothing else. */
  draft: Draft | undefined,
  /** Another answer or message was in the way: read again. */
  onStale: () => void,
) {
  const onSend = useContext(OnSend);
  const [isSaving, setSaving] = useState(false);
  const [trouble, setTrouble] = useState<(Trouble & { stood: string }) | null>(
    null,
  );
  const stands = JSON.stringify([
    detail.turnsTotal,
    detail.answer,
    detail.readAs,
    draft?.words,
    draft?.notes?.of,
    draft?.photos?.map(({ bytes }) => bytes),
  ]);
  async function send<T>(
    route: Route,
    what: Record<string, unknown>,
    onSaved: (saved: T) => void,
  ) {
    if (isSaving) return;
    onSend?.();
    setSaving(true);
    setTrouble(null);
    try {
      const result = (await api(`questions/${route}`, what)) as Outcome<T>;
      if ("saved" in result) onSaved(result.saved);
      else {
        const { refused, message } = result;
        const anyway = () =>
          void send(route, { ...what, evenIfBuilt: true }, onSaved);
        setTrouble({
          message,
          route,
          stood: stands,
          ...(refused === "answer-is-built" ? { anyway } : {}),
        });
        if (refused !== "answer-is-built") onStale();
      }
    } catch (error) {
      // What became of it shows on the page, once that is read again.
      if (isNotKnown(error)) onStale();
      setTrouble({
        route,
        stood: stands,
        message: whyNot("Not saved", error),
      });
    } finally {
      setSaving(false);
    }
  }
  return {
    isSaving,
    send,
    trouble: trouble?.anyway && trouble.stood !== stands ? null : trouble,
  };
}
export type QuestionSave = ReturnType<typeof useQuestionSave>;
