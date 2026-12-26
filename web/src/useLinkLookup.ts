// SPDX-License-Identifier: MIT
// A link of a planning record is added or replaced once the server has said
// which record its text means. A save pressed before that waits for it here,
// and saves the record with it.
import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { PlanItem } from "../../src/architecture/schema";
import { api } from "./api";

type Answer = { change: (old: PlanItem) => PlanItem } | { refused: string };
interface Asked {
  /** The text of a new link that is looked up: it stands in its field. */
  added: string | undefined;
  answer: Promise<Answer>;
}

export function useLinkLookup(
  revision: string,
  setItem: Dispatch<SetStateAction<PlanItem>>,
  setError: (message: string) => void,
) {
  const asked = useRef<Asked | null>(null);
  const [isAsking, setAsking] = useState(false);
  /** An exact ID, or the one record with that key or name. */
  const find = async (text: string) =>
    (await api(
      "architecture/resolve?revision=" +
        encodeURIComponent(revision) +
        "&target=" +
        encodeURIComponent(text),
    )) as { ok: true; id: string } | { ok: false; message: string };
  /** `edit` puts the record found for the text into the links. */
  function ask(
    text: string,
    edit: (old: PlanItem, id: string) => PlanItem,
    onFound: () => void,
    isNew: boolean,
  ) {
    setError("");
    const earlier = asked.current;
    const look = async (): Promise<Answer> => {
      let one: Answer;
      try {
        const found = await find(text);
        one = found.ok
          ? { change: (old) => edit(old, found.id) }
          : { refused: found.message };
      } catch (error) {
        one = { refused: String(error) };
      }
      if ("refused" in one) setError(one.refused);
      else {
        setItem(one.change);
        onFound();
      }
      const before = await earlier?.answer;
      if (asked.current === mine) {
        asked.current = null;
        setAsking(false);
      }
      if (!before || "refused" in one) return one;
      if ("refused" in before) return before;
      return { change: (old) => one.change(before.change(old)) };
    };
    const mine: Asked = {
      added: isNew ? text : earlier?.added,
      answer: look(),
    };
    asked.current = mine;
    setAsking(true);
  }
  /** What a save has to wait for, and whether there is any. */
  return { ask, isAsking, waitsFor: () => asked.current };
}
