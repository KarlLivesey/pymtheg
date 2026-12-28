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
/** What one said of a field, and what it is newer than. */
interface Told {
  value: string;
  saved: boolean;
  /** What the field had as one said it. */
  over: string[];
  /** The versions read by then, and those one's own saves made. */
  versions: (string | undefined)[];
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
    /** Nobody could say whether it was kept. */
    isUnknown: boolean;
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
  async function takeBack<T>(undo: () => Promise<T>, focus: () => void) {
    hasLooked.current = false;
    try {
      return await next(undo);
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
  /** Tries until Studio answers; between, one looks again. What it refuses is
   * an answer. */
  async function untilAnswered<T>(
    isKept: boolean,
    ask: () => Promise<T>,
  ): Promise<T> {
    for (;;)
      try {
        const answer = await ask();
        setUnsure(undefined);
        return answer;
      } catch (error) {
        if (isAnswer(error)) {
          setUnsure(undefined);
          // The Studio it was sent to has ended, and what it knew with it.
          throw error instanceof ApiError && error.status === 401
            ? new NotKnown()
            : error;
        }
        await untilAsked(isKept);
      }
  }
  /** Saves with a key of its own. Where no answer comes, what became of it is
   * asked by that key: nothing is ever sent to be done a second time. */
  async function saveOnce<T extends object>(
    path: string,
    data: object,
  ): Promise<T> {
    const once = { key: crypto.randomUUID(), again: false };
    let lost: unknown;
    try {
      return (await api(path, { ...data, once })) as T;
    } catch (error) {
      if (isAnswer(error)) throw error;
      lost = error;
    }
    const answer = await untilAnswered(
      false,
      () =>
        api(path, {
          ...data,
          once: { ...once, again: true, asks: true },
        }) as Promise<T | { neverCame: true } | { notKnown: true }>,
    );
    if ("neverCame" in answer) throw lost;
    if ("notKnown" in answer) throw new NotKnown();
    return answer;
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
  const ownOf = (field: EditedField) =>
    field === "group"
      ? (now.current.place?.group ?? "")
      : stored(field, isIn(planEdit(now.current.detail).item, field));
  /** What to show of a field: what one said, until anything newer is read. Not
   * yet saved, that is another value than the ones one said it over. */
  function valueOf(field: EditedField, own: string) {
    const last = told[field];
    const read = field === "group" ? place?.entry : detail.revision;
    return last &&
      (last.versions.includes(read) || (!last.saved && last.over.includes(own)))
      ? last.value
      : own;
  }
  /** A save of one's own made this version. What one has said since stays. */
  function settle(
    field: EditedField,
    value: string,
    made: (string | undefined)[],
    said?: Told,
  ) {
    setTold((old) => {
      const last = old[field],
        versions = [...(last?.versions ?? []), ...made];
      return {
        ...old,
        [field]:
          last && !last.saved && last !== said
            ? { ...last, over: [...last.over, value], versions }
            : { value, saved: true, over: [], versions },
      };
    });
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
    const seenAt = now.current.detail.revision;
    const saved = await saveOnce<{ id: string; record: string }>(
      "architecture/plan",
      {
        revision: at.revision,
        target: { ...at.target, backTo },
        item,
        label: label.slice(0, 150),
        answer: "saved",
      },
    );
    // As it is stored: a save can change more than it was given.
    const stored = await untilAnswered(true, () =>
        readRecord(saved.id, saved.record, never, (path, signal) =>
          api(path, undefined, signal),
        ),
      ),
      edit = planEdit(stored);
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
    const after: Base = {
      ...edit,
      shown: record,
      revision: stored.revision,
    };
    // Another version was read while the answer was on its way: whether it is
    // older than this save or newer cannot be told. The next one goes by what
    // stands there now.
    const from = now.current.detail.revision;
    left.current =
      from === seenAt || from === saved.id
        ? { ...after, from }
        : await standsNow(record, from);
    return after;
  }
  async function standsNow(record: string, from: string) {
    try {
      const { activeRevision } = (await api("architecture?summary=1")) as {
          activeRevision: string;
        },
        read = await readRecord(activeRevision, record, never, (path, signal) =>
          api(path, undefined, signal),
        );
      return {
        ...planEdit(read),
        shown: record,
        revision: read.revision,
        from,
      };
    } catch {
      // What the page has read goes for it.
      return undefined;
    }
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
    return {
      made: after.revision,
      undo: async () =>
        (
          await write(
            after,
            before.item,
            `Undo: ${before.item.title}`,
            before.revision,
          )
        ).revision,
    };
  }
  async function saveGroup(group: string, was: string) {
    const { place } = now.current;
    if (!place || place.group !== was) throw changedSince("group");
    // Each save says what it made of the entry: what somebody else made of it
    // since is another, and is not gone back over.
    const put = async (group: string, expectedEntry: string) => {
      const { entered } = await saveOnce<{ entered: Record<string, string> }>(
        "plan-versions",
        {
          action: "plan",
          expectedVersion: place.version,
          items: [{ item: name, group, expectedEntry }],
        },
      );
      return entered[name]!;
    };
    const entry = await put(group, place.entry);
    return { made: entry, undo: () => put(was, entry) };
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
    const before = told[field];
    const said: Told = {
      value,
      saved: false,
      over: [ownOf(field), was],
      versions: [...(before?.versions ?? []), readOf(field)],
    };
    setTold((old) => ({ ...old, [field]: said }));
    const toField = () =>
      top.current?.parentElement
        ?.querySelector<HTMLElement>(
          `[data-field="${field}"] :is(button, select, input)`,
        )
        ?.focus();
    const ofNow = () => (field === "id" ? of : editOf(nowAs.current, field));
    void next(() =>
      field === "group" ? saveGroup(value, was) : saveField(field, value, was),
    ).then(
      ({ made, undo }) => {
        settle(field, value, [made], said);
        dropEdit(ofNow(), sent);
        if (isFocusFree()) toField();
        tellDone({
          text: `Changed the ${words[field]} of ${name}`,
          undo: async () => {
            const seen = readOf(field);
            settle(field, was, [seen, await takeBack(undo, toField)]);
          },
          here: () => !!top.current?.getClientRects().length,
          focus: toField,
        });
      },
      (error: unknown) => {
        const reason = reasonOf(error);
        if (isFocusFree()) toField();
        setTold((old) =>
          old[field] === said ? { ...old, [field]: undefined } : old,
        );
        const newer = editNow(ofNow());
        if (isChosen(field))
          setRefused({
            field,
            value,
            reason,
            isUnknown: error instanceof NotKnown,
          });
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
      throw error instanceof NotKnown ? error : Error(reason);
    });
    const focus = () => toAdd(top.current?.parentElement);
    tellDone({
      text: done,
      undo: async () => {
        await takeBack(back, focus);
      },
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
