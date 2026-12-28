// SPDX-License-Identifier: MIT
// One field of a record changed where it stands: shown at once, saved behind
// it, taken back with its reason when it is refused, and undone by the line
// all of Studio has. Saves of one record go one after the other, each on what
// the one before left; a change someone else made is never written over.
import { useEffect, useRef, useState, type RefObject } from "react";
import type { PlanItem } from "../../../src/architecture/schema";
import type { RecordInVersion } from "../../../src/shared/plan-list";
import {
  namesTyped,
  ticketsOf,
  wrongTickets,
} from "../../../src/shared/ticket-names";
import { api, ApiError, NotKnown } from "../api";
import { planEdit, readRecord, type Detail } from "../ArchitectureViewData";
import { readAddress, writeAddress } from "../address";
import { tellDone } from "../ui/undo";
import { placeFields, type PlaceField } from "./PlannedPlace";
import { functionDesignOf } from "../../../src/architecture/function-design";
import { designFields, type DesignField } from "./HowItWorks";
import { toAdd } from "./to-add";
import { isFocusFree } from "./focus-free";
import { isJustAsSent, whatStands } from "./what-stands";
import {
  dropEdit,
  dropIfKept,
  moveEdits,
  editNow,
  editOf,
  holdUntilKnown,
  keepEdit,
  type Edit,
} from "./edit-drafts";

export type RecordField =
  | "title"
  | "detail"
  | "status"
  | "owner"
  | "acceptance"
  | "tickets"
  | "kind"
  | "parent"
  | "requires"
  | "evidence"
  | "evidenceRevision"
  | "id"
  | DesignField
  | PlaceField;
export type EditedField = RecordField | "group";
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
  /** By what its page is found: with `plan:`. */
  shown: string;
}

const words: Record<EditedField, string> = {
  title: "title",
  detail: "note",
  status: "status",
  owner: "owner",
  acceptance: "“done when”",
  tickets: "tickets",
  group: "group",
  kind: "kind",
  parent: "parent",
  requires: "rule",
  path: "planned file",
  symbol: "planned name",
  signature: "planned signature",
  evidence: "evidence",
  evidenceRevision: "version its evidence is about",
  id: "ID",
  why: "reason",
  inputs: "“given”",
  outputs: "“gives back”",
  failures: "“can go wrong”",
  recovery: "“then”",
};
/** Chosen, not written: why one was not kept is told at the top, of all else
 * beside its words (InPlace.tsx). */
export type ChosenField =
  | "status"
  | "kind"
  | "parent"
  | "requires"
  | "evidenceRevision";
const isChosen = (field: EditedField): field is ChosenField =>
  ["status", "kind", "parent", "requires", "evidenceRevision"].includes(field);
const isPlace = (field: RecordField): field is PlaceField =>
  (placeFields as readonly string[]).includes(field);
const isDesign = (field: RecordField): field is DesignField =>
  (designFields as readonly string[]).includes(field);
/** What was typed, as it is stored: nobody is written another way. */
const stored = (field: RecordField, words: string) =>
  field === "owner" ? words || "unassigned" : words;
const asKept = (field: EditedField, typed: string) =>
  field === "tickets" ? namesTyped(typed).join(" ") : typed;
const isIn = (item: PlanItem, field: RecordField) =>
  field === "tickets"
    ? ticketsOf(item).join(" ")
    : isPlace(field)
      ? (item.location?.[field] ?? "")
      : isDesign(field)
        ? (functionDesignOf(item)?.[field] ?? "")
        : (item[field] ?? "");
function changedItem(
  item: PlanItem,
  field: RecordField,
  value: string,
): PlanItem {
  if (isPlace(field)) {
    const { location, ...rest } = item,
      next = { ...location };
    if (value) next[field] = value;
    else delete next[field];
    return Object.keys(next).length ? { ...rest, location: next } : rest;
  }
  if (isDesign(field)) {
    const { functionDesign, ...rest } = item,
      next = { ...functionDesignOf(item) };
    if (functionDesign !== undefined && !functionDesignOf(item))
      throw Error("This record uses “functionDesign” for something else.");
    if (value) next[field] = value;
    else delete next[field];
    return Object.keys(next).length ? { ...rest, functionDesign: next } : rest;
  }
  if (field === "parent" || field === "requires") {
    const next = { ...item };
    delete next[field];
    return value ? { ...next, [field]: value } : next;
  }
  if (field !== "tickets") return { ...item, [field]: value };
  const { tickets, ...rest } = item;
  if (tickets !== undefined && !ticketsOf(item).length)
    throw Error("This record uses “tickets” for something else.");
  if (!value) return rest;
  const names = value.split(" "),
    wrong = wrongTickets(names);
  if (wrong) throw Error(wrong);
  return { ...rest, tickets: names };
}
const never = new AbortController().signal;
/** Going back would take away what somebody else did since. */
const noWayBack =
  ". The record was changed elsewhere since, so there is no Undo here.";
/** What stands there is not what one saw. */
class ChangedElsewhere extends Error {}
const changedSince = (field: EditedField) =>
  new ChangedElsewhere(`The ${words[field]} was changed elsewhere since.`);
/** It says what became of what was asked. */
const isAnswer = (error: unknown) =>
  error instanceof ApiError && error.status < 500;
const byAnother = (error: unknown) =>
  error instanceof ChangedElsewhere ||
  (error instanceof ApiError && error.conflictKind === "architecture");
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
  /** What stands there is of another version than the one that is stored: an
   * earlier one is open, or was until now. */
  isOfAnother: boolean,
) {
  const [told, setTold] = useState<Partial<Record<EditedField, Told>>>({});
  const [refused, setRefused] = useState<{
    field: ChosenField;
    value: string;
    reason: string;
  }>();
  const now = useRef({ detail, place });
  useEffect(() => {
    now.current = { detail, place };
  });
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      giveUp.current?.();
    };
  }, []);
  /** Set while no answer says what became of a save: it and all after it wait
   * until one has looked again. */
  const [unsure, setUnsure] = useState<{
    /** It was kept, and only the record could not be read since. */
    isKept: boolean;
    lookAgain: () => void;
  }>();
  const giveUp = useRef<(() => void) | undefined>(undefined);
  /** The focus was on "Look again", which goes with the answer. */
  const hasLooked = useRef(false);
  /** Takes back, and leaves the focus where it was unless one had to look. */
  async function takeBack(undo: () => Promise<unknown>, focus: () => void) {
    hasLooked.current = false;
    try {
      await next(undo);
    } catch (error) {
      throw error instanceof ApiError ? Error(reasonOf(error)) : error;
    } finally {
      if (hasLooked.current && isFocusFree()) focus();
    }
  }
  const untilAsked = (isKept: boolean) =>
    new Promise<void>((resolve, reject) => {
      const end = () => (giveUp.current = undefined);
      giveUp.current = () => {
        end();
        reject(new NotKnown());
      };
      // Whoever has gone on is told where they are.
      if (!shown.current) return giveUp.current();
      setUnsure({
        isKept,
        // Its button stays, and the focus on it, until that is answered.
        lookAgain: () => {
          end();
          hasLooked.current = true;
          resolve();
        },
      });
    });
  /** Reads the record, by the first of its names that is there, until that is
   * answered. */
  async function readSurely(
    revision: string | undefined,
    [name, ...others]: readonly string[],
  ): Promise<Detail> {
    for (;;)
      try {
        const at =
          revision ??
          ((await api("architecture?summary=1")) as { activeRevision: string })
            .activeRevision;
        const read = await readRecord(at, name!, never, (path, signal) =>
          api(path, undefined, signal),
        );
        setUnsure(undefined);
        return read;
      } catch (error) {
        if (others.length && error instanceof ApiError && error.status === 404)
          return readSurely(revision, others);
        if (isAnswer(error)) {
          setUnsure(undefined);
          throw error;
        }
        await untilAsked(revision !== undefined);
      }
  }
  const waiting = useRef<Promise<unknown>>(Promise.resolve());
  /** After what is under way, which never fails here. */
  function next<T>(save: () => Promise<T>): Promise<T> {
    const saving = waiting.current.then(save);
    holdUntilKnown(saving);
    waiting.current = saving.catch(() => {});
    return saving;
  }
  /** What the last save left, until the record itself is read again. */
  const left = useRef<(Base & { from: string }) | undefined>(undefined);
  const id = detail.entity.id;
  /** What it is called by now: with another ID its page is another, and this one
   * still ends what it began. */
  const nowAs = useRef(id);
  const name = id.replace(/^plan:/, "");

  // An answer can be lost with the page it was for: what came back with the
  // next one may be kept already.
  const group = place?.group;
  useEffect(() => {
    if (isOfAnother) return;
    const { item } = planEdit(detail);
    for (const field of Object.keys(words) as EditedField[])
      dropIfKept(editOf(id, field), (typed) => {
        const value = asKept(field, typed.trim());
        return field === "group"
          ? value === group
          : stored(field, value) === isIn(item, field);
      });
  }, [detail, id, group, isOfAnother]);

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
      : {
          revision: detail.revision,
          ...planEdit(detail),
          shown: detail.entity.id,
        };
  }
  async function write(
    at: Base,
    item: PlanItem,
    label: string,
    /** Puts the record back as this revision has it. */
    backTo?: string,
  ) {
    let saved: { id: string; record: string } | undefined, lost: unknown;
    try {
      saved = (await api("architecture/plan", {
        revision: at.revision,
        target: { ...at.target, backTo },
        item,
        label: label.slice(0, 150),
        answer: "saved",
      })) as { id: string; record: string };
    } catch (error) {
      if (isAnswer(error)) throw error;
      lost = error;
    }
    // As it is stored: a save can change more than it was given.
    const stored = saved
        ? await readSurely(saved.id, [saved.record])
        : // Where nobody said whether its ID is another by now, it is one of two.
          await readSurely(undefined, [`plan:${item.id}`, at.shown]),
      edit = planEdit(stored);
    if (!saved) {
      const stands = whatStands(at.item, item, edit.item);
      if (stands === "not kept") throw lost;
      if (stands === "not known") throw new NotKnown();
      if (stands === "another")
        throw new ChangedElsewhere("The record was changed elsewhere since.");
    }
    // Under another ID it has another page: whoever still is on this one goes
    // along.
    const record = stored.entity.id,
      here = readAddress(location.hash);
    if (record !== at.shown) {
      moveEdits(at.shown, record);
      nowAs.current = record;
      if (here?.record === at.shown)
        location.hash = writeAddress({ ...here, record });
    }
    left.current = {
      ...edit,
      shown: record,
      revision: stored.revision,
      from: now.current.detail.revision,
    };
    return {
      ...left.current,
      isChangedSince: !saved && !isJustAsSent(item, edit.item),
    };
  }
  async function saveField(field: RecordField, next: string, seen: string) {
    const value = stored(field, next),
      was = stored(field, seen);
    const before = base();
    if (isIn(before.item, field) !== was) throw changedSince(field);
    const after = await write(
      before,
      {
        ...changedItem(before.item, field, value),
        // It is about the plan as one sees it while one writes it.
        ...(field === "evidence"
          ? { evidenceRevision: value && before.revision }
          : {}),
      },
      `Update: ${field === "title" ? value : before.item.title}`,
    );
    if (after.isChangedSince) return undefined;
    return async () => {
      await write(
        after,
        before.item,
        `Undo: ${before.item.title}`,
        before.revision,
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
  function keep(field: EditedField, typed: string, was: string) {
    setRefused(undefined);
    const value = asKept(field, typed);
    // The words stay until it is known that they are kept.
    const of = editOf(id, field);
    if (value === was && field === "tickets") return dropEdit(of, editNow(of));
    const sent: Edit = { words: value, was, isSent: true };
    if (!isChosen(field)) keepEdit(of, sent);
    setTold((old) => ({ ...old, [field]: { value, saved: false } }));
    const settle = (value: string) =>
      setTold((old) => ({
        ...old,
        [field]: { value, saved: true, from: readOf(field) },
      }));
    const toField = () =>
      top.current?.parentElement
        ?.querySelector<HTMLElement>(
          `[data-field="${field}"] :is(button, select, input)`,
        )
        ?.focus();
    const ofNow = () => (field === "id" ? of : editOf(nowAs.current, field));
    void next<(() => Promise<void>) | undefined>(() =>
      field === "group" ? saveGroup(value, was) : saveField(field, value, was),
    ).then(
      (undo) => {
        settle(value);
        dropEdit(ofNow(), sent);
        if (isFocusFree()) toField();
        const text = `Changed the ${words[field]} of ${name}`;
        tellDone({
          ...(undo
            ? {
                text,
                undo: async () => {
                  await takeBack(undo, toField);
                  settle(was);
                },
              }
            : { text: text + noWayBack }),
          here: () => !!top.current?.getClientRects().length,
          focus: toField,
        });
      },
      (error: unknown) => {
        const reason = reasonOf(error);
        if (isFocusFree()) toField();
        setTold((old) => ({ ...old, [field]: undefined }));
        const newer = editNow(ofNow());
        if (isChosen(field)) setRefused({ field, value, reason });
        else if (newer && newer !== sent) {
          // One writes on already: against what stands there after all.
          if (!newer.isSent) keepEdit(ofNow(), { ...newer, was });
        } else
          keepEdit(ofNow(), {
            words: value,
            was,
            refused: {
              reason,
              elsewhere: byAnother(error),
              isUnknown: error instanceof NotKnown,
            },
          });
        // Someone who has gone on hears of it where they are.
        if (!shown.current)
          tellDone({
            text:
              error instanceof NotKnown
                ? `${name}, the ${words[field]}: ${reason}`
                : `The ${words[field]} of ${name} was not saved: ${reason}`,
            here: () => false,
          });
      },
    );
  }
  /** Changes more than one field holds, after what is under way: fails where
   * that is not kept, and can be undone by the line all of Studio has. */
  async function change(
    edit: (item: PlanItem) => PlanItem,
    { label, done }: { label: string; done: string },
  ) {
    const back = await next(async () => {
      const before = base();
      const after = await write(before, edit(before.item), label);
      if (after.isChangedSince) return undefined;
      return () =>
        write(
          after,
          before.item,
          `Undo: ${before.item.title}`,
          before.revision,
        );
    }).catch((error: unknown) => {
      const reason = reasonOf(error);
      if (!shown.current)
        tellDone({
          text:
            error instanceof NotKnown
              ? `${name}: ${reason}`
              : `Not kept of ${name}: ${reason}`,
          here: () => false,
        });
      throw Error(reason);
    });
    const focus = () => toAdd(top.current?.parentElement);
    tellDone({
      ...(back
        ? {
            text: done,
            undo: () => takeBack(back, focus),
          }
        : { text: done + noWayBack }),
      here: () => !!top.current?.getClientRects().length,
      focus,
    });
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
    change,
    refused,
    unsure,
    whenSaved,
  };
}
