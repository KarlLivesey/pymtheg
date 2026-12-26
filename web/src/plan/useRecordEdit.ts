// SPDX-License-Identifier: MIT
// One field of a record changed where it stands: shown at once, saved behind
// it, taken back with its reason when it is refused, and undone by the line
// all of Studio has. Saves of one record go one after the other, each on what
// the one before left; a change someone else made is never written over.
import { useEffect, useRef, useState, type RefObject } from "react";
import type { PlanItem } from "../../../src/architecture/schema";
import type { RecordInVersion } from "../../../src/shared/plan-list";
import { api, ApiError } from "../api";
import { planEdit, readRecord, type Detail } from "../ArchitectureViewData";
import { tellDone } from "../ui/undo";

export type RecordField =
  | "title"
  | "detail"
  | "status"
  | "owner"
  | "acceptance";
export type EditedField = RecordField | "group";
export interface Refused {
  field: EditedField;
  /** What was to be kept. */
  value: string;
  reason: string;
  /** Someone else changed the record: their text stands now. */
  elsewhere: boolean;
}
interface Told {
  value: string;
  saved: boolean;
  /** What was read when it was saved: shown until that is read anew. */
  from?: string | undefined;
}
/** The record as it was saved last. */
export interface Base {
  revision: string;
  item: PlanItem;
  target: ReturnType<typeof planEdit>["target"];
}

const words: Record<EditedField, string> = {
  title: "title",
  detail: "note",
  status: "status",
  owner: "owner",
  acceptance: "“done when”",
  group: "group",
};
const never = new AbortController().signal;
/** What stands there is not what one saw. */
class ChangedElsewhere extends Error {}
const changedSince = (field: EditedField) =>
  new ChangedElsewhere(`The ${words[field]} was changed elsewhere since.`);
const byAnother = (error: unknown) =>
  error instanceof ChangedElsewhere ||
  (error instanceof ApiError &&
    error.status === 409 &&
    error.conflictKind !== "request");
const reasonOf = (error: unknown) =>
  byAnother(error) && error instanceof ApiError
    ? "The record was changed elsewhere since."
    : error instanceof Error
      ? error.message
      : String(error);

export function useRecordEdit(
  detail: Detail,
  /** Its place in the open version, once it is read. */
  place: RecordInVersion["place"],
  /** What stands at the top of the record on the screen. */
  top: RefObject<HTMLElement | null>,
) {
  const [told, setTold] = useState<Partial<Record<EditedField, Told>>>({});
  const [refused, setRefused] = useState<Refused>();
  const now = useRef({ detail, place });
  useEffect(() => {
    now.current = { detail, place };
  });
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const waiting = useRef<Promise<unknown>>(Promise.resolve());
  /** After what is under way, which never fails here. */
  function next<T>(save: () => Promise<T>): Promise<T> {
    const saving = waiting.current.then(save);
    waiting.current = saving.catch(() => {});
    return saving;
  }
  /** What the last save left, until the record itself is read again. */
  const left = useRef<(Base & { from: string }) | undefined>(undefined);
  const id = detail.entity.id;
  const name = id.replace(/^plan:/, "");

  const readOf = (field: EditedField) =>
    field === "group" ? now.current.place?.entry : now.current.detail.revision;
  /** What to show of a field: what was kept, until it has been read. */
  function valueOf(field: EditedField, own: string) {
    const last = told[field];
    const read = field === "group" ? place?.entry : detail.revision;
    return last && (!last.saved || last.from === read) ? last.value : own;
  }

  function base(): Base {
    const { detail } = now.current;
    return left.current?.from === detail.revision
      ? left.current
      : { revision: detail.revision, ...planEdit(detail) };
  }
  async function write(at: Base, item: PlanItem, label: string) {
    const { id: revision } = (await api("architecture/plan", {
      revision: at.revision,
      target: at.target,
      item,
      label: label.slice(0, 150),
      answer: "saved",
    })) as { id: string };
    // As it is stored: a save can change more than it was given.
    const stored = await readRecord(revision, id, never);
    return (left.current = {
      ...planEdit(stored),
      revision,
      from: now.current.detail.revision,
    });
  }
  async function saveField(field: RecordField, value: string, was: string) {
    const before = base();
    if (before.item[field] !== was) throw changedSince(field);
    const after = await write(
      before,
      { ...before.item, [field]: value },
      `Update: ${field === "title" ? value : before.item.title}`,
    );
    // The wording agreed to before is not kept with an accepted one.
    if (field === "status" && before.item.previousDecision) return undefined;
    return async () => {
      await write(
        { ...after, item: before.item },
        before.item,
        `Undo: ${before.item.title}`,
      );
    };
  }
  async function saveGroup(group: string, was: string) {
    const { place } = now.current;
    if (!place || place.group !== was) throw changedSince("group");
    const put = (group: string, entry: string) =>
      api("plan-versions", {
        action: "plan",
        expectedVersion: place.version,
        items: [{ item: name, group, expectedEntry: entry }],
      });
    await put(group, place.entry);
    const after = (await api(
      "architecture/record-in-version?" +
        new URLSearchParams({ id }).toString(),
    )) as RecordInVersion;
    return async () => {
      if (after.place) await put(was, after.place.entry);
    };
  }

  /** Keeps `value` where one saw `was`. */
  function keep(field: EditedField, value: string, was: string) {
    setRefused(undefined);
    setTold((old) => ({ ...old, [field]: { value, saved: false } }));
    const settle = (value: string) =>
      setTold((old) => ({
        ...old,
        [field]: { value, saved: true, from: readOf(field) },
      }));
    void next(() =>
      field === "group" ? saveGroup(value, was) : saveField(field, value, was),
    ).then(
      (undo) => {
        settle(value);
        tellDone({
          text: `Changed the ${words[field]} of ${name}`,
          undo:
            undo &&
            (async () => {
              try {
                await next(undo);
              } catch (error) {
                throw error instanceof ApiError
                  ? Error(reasonOf(error))
                  : error;
              }
              settle(was);
            }),
          here: () => !!top.current?.getClientRects().length,
          focus: () =>
            top.current?.parentElement
              ?.querySelector<HTMLElement>(`[data-field="${field}"] button`)
              ?.focus(),
        });
      },
      (error: unknown) => {
        const reason = reasonOf(error);
        setTold((old) => ({ ...old, [field]: undefined }));
        setRefused({ field, value, reason, elsewhere: byAnother(error) });
        // Someone who has gone on hears of it where they are.
        if (!shown.current)
          tellDone({
            text: `The ${words[field]} of ${name} was not saved: ${reason}`,
            here: () => false,
          });
      },
    );
  }
  /** Goes on with the record as it is saved, once all saves are done, if it
   * is still on the page. */
  const whenSaved = (then: (last: Base) => void) =>
    void next(() => Promise.resolve()).then(() => {
      if (shown.current) then(base());
    });
  return {
    valueOf,
    keep,
    refused,
    forget: () => setRefused(undefined),
    whenSaved,
  };
}
