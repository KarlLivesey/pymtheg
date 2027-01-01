// SPDX-License-Identifier: MIT
// What is different between two versions of something a record is connected
// with, by the names its page uses. What no page has words for is left out: who
// finds nothing here says so, and not that nothing is different.
import {
  planItemSchema,
  type ArchitectureEdge,
  type ArchitectureEntity,
  type PlanItem,
} from "../../../src/architecture/schema";
import { functionDesignOf } from "../../../src/architecture/function-design";
import { relationshipText } from "../../../src/architecture/relationship-text";
import { ticketsOf } from "../../../src/shared/ticket-names";
import { object } from "../../../src/shared/guards";
import { shownRecordId } from "../display";
import { shownItemState } from "../ui/state";
import { verbOf } from "./verb-of";

/** As far as it is compared. */
interface Compared {
  entity: Pick<ArchitectureEntity, "id" | "kind" | "name" | "document">;
  data: unknown;
  /** What it was connected with there, and whether that was there. */
  edges: ArchitectureEdge[];
}
export interface Version extends Compared {
  entity: ArchitectureEntity;
}
type Side = "was" | "now";
type Called = (target: string, side: Side) => string;
export type Difference =
  /** Told in one sentence; `now` is what stands there since. */
  | {
      says: string;
      now?: string;
      of?: string;
      was?: string;
      /** It is somebody's words, and no value of a few: both are seen at once. */
      isText?: boolean;
      /** What it is connected with, and whether that came or went. */
      link?: { is: string; came: boolean };
    }
  /** Too long for one: the lines that differ. */
  | { of: string; was: string; now: string };

/** What is no text in a record's own fields: a word, a name or a place. */
const values = new Set([
  ...["title", "kind", "status", "owner", "parent", "requires", "tickets"],
  ...["location.path", "location.symbol", "location.signature"],
]);
/** What is said there in somebody's words. */
const texts = new Set(["detail", "acceptance", "evidence", "functionDesign"]);
/** Longer ones, and those of several lines, are shown by their lines. */
const aSentence = 160;
/** Compared by where it is stored; the name is only how that is shown. */
interface Field {
  at: string[];
  name: string;
  value: string;
}
/** What a record keeps beside what its page shows: when and by what it was
 * looked at. Another of these is no change of the record. */
const bookkeeping = [
  "originRevision",
  "linkReviewRevision",
  "linkBaselines",
  "sourceExpectations",
  "sourceRoots",
  "sourceHashes",
  "sourceReviewSnapshot",
  "sourceSelectionSnapshot",
  "sourceSelections",
  "sourceReviewSelection",
  "previousIds",
  "previousDecision",
  "fromHeading",
];

export function whatChanged(
  before: Compared,
  after: Compared,
  /** What another record is called: it can be another name in each of them. */
  nameOf: (target: string, side: Side) => string,
): {
  told: Difference[];
  /** Whether something else is different that there are no words for. It cannot
   * be said of what is stored in a form of its own. */
  isMore: boolean | undefined;
} {
  const was = before.data,
    now = after.data;
  const told: Difference[] =
    before.entity.document === after.entity.document
      ? []
      : [
          {
            says: `It was in ${before.entity.document}, and is in ${after.entity.document} now.`,
          },
        ];
  const [old, item] = [planned(before), planned(after)];
  let isMore: boolean | undefined;
  if (old && item) {
    const called = toldApart([old, item], nameOf),
      // Part of the same one it is, whatever that is called.
      isSame = old.parent === item.parent,
      changed = differing(
        fieldsOf(old, (target) => called(target, "was")),
        fieldsOf(item, (target) => called(target, isSame ? "was" : "now")),
      );
    told.push(
      ...changed.map(inWords),
      ...evidenceOf(old, item),
      ...connections(old, item, called),
    );
    const known = [
      ...[...bookkeeping, "evidenceRevision"].map((key) => [key]),
      ...changed.map(({ at }) => at),
    ];
    const rest = (one: PlanItem, other: PlanItem) =>
      JSON.stringify(
        without(
          { ...one, links: one.links.filter((link) => isIn(other, link)) },
          known,
        ),
      );
    isMore = rest(old, item) !== rest(item, old);
  } else if (typeof was === "string" || typeof now === "string") {
    const [one, other] = [was, now].map((text) =>
      typeof text === "string" ? text : "",
    ) as [string, string];
    told.push(...differing([titleOf(before)], [titleOf(after)]).map(inWords));
    if (one !== other) {
      told.push(
        relationshipText(one) === relationshipText(other)
          ? { says: "Only its line breaks and spaces are different." }
          : { of: "Its text", was: one, now: other },
      );
      // It is all there is of a document or a part of one, and of nothing else.
      if ([before, after].every(isDocument)) isMore = false;
    }
  } else
    told.push(
      ...differing(
        [titleOf(before), ...itsFields(anyFields(was))],
        [titleOf(after), ...itsFields(anyFields(now))],
      ).map(inWords),
    );
  told.push(...lost(before, after));
  return { told, isMore };
}

/** The data without what is known of it: what is another here, nothing has
 * said. An empty list says as much as none. */
function without(
  data: unknown,
  known: readonly string[][],
  path: readonly string[] = [],
): unknown {
  if (known.some((at) => at.join("\0") === path.join("\0"))) return undefined;
  const isList = Array.isArray(data);
  if (!isList && !object(data)) return data;
  const left = Object.entries(data as object)
    .map(([key, value]) => [
      key,
      without(value, known, [...path, keyAt(key, isList)]),
    ])
    .filter(([, value]) => value !== undefined);
  return left.length
    ? isList
      ? left.map(([, value]) => value)
      : left
    : undefined;
}
/** As one counts: the first of a list is 1. */
const keyAt = (key: string, isList: boolean) =>
  isList ? String(Number(key) + 1) : key;

const titleOf = ({ entity }: Compared): Field => ({
  at: ["", "title"],
  name: "Its title",
  value: entity.name,
});
/** What it is connected with by these versions, each by its name, and where
 * another has the same with its ID, or its file. */
function toldApart(items: [PlanItem, PlanItem], nameOf: Called): Called {
  const all = items.flatMap(({ parent, links }, i) =>
    [...(parent ? [parent] : []), ...links.map(({ target }) => target)].map(
      (target) => ({ target, name: nameOf(target, i ? "now" : "was") }),
    ),
  );
  return (target, side) => {
    const name = nameOf(target, side);
    if (!all.some((one) => one.name === name && one.target !== target))
      return name;
    const apart = target.startsWith("source:")
      ? target.slice("source:".length, target.lastIndexOf("#"))
      : shownRecordId(target);
    return `${name} (${apart})`;
  };
}
/** Where there is evidence still. */
const evidenceOf = (old: PlanItem, item: PlanItem): Difference[] =>
  !item.evidence || item.evidenceRevision === old.evidenceRevision
    ? []
    : [
        {
          says: item.evidenceRevision
            ? "Its evidence is about another version of the plan now."
            : "Its evidence does not say any more which version of the plan it is about.",
        },
      ];
/** What was found there and is not now, or the other way round. */
function lost(before: Compared, after: Compared): Difference[] {
  const keyOf = ({ kind, targetName }: ArchitectureEdge) =>
      JSON.stringify([kind, targetName]),
    was = new Map(before.edges.map((edge) => [keyOf(edge), edge.unresolved]));
  return after.edges
    .filter((edge) => was.has(keyOf(edge)))
    .filter((edge) => was.get(keyOf(edge)) !== edge.unresolved)
    .map(({ kind, targetName, unresolved }) => ({
      says: `It ${verbOf(kind)} “${targetName}”, which is ${unresolved ? "not found any more, or there twice" : "found now"}.`,
    }));
}

const isDocument = ({ entity, data }: Compared) =>
  typeof data === "string" && ["document", "heading"].includes(entity.kind);
const planned = ({ entity, data }: Compared) =>
  entity.id.startsWith("plan:")
    ? planItemSchema.safeParse(data).data
    : undefined;

function fieldsOf(item: PlanItem, nameOf: (target: string) => string): Field[] {
  const design = functionDesignOf(item);
  const ours = [
    ["title", "Its title", item.title],
    ["detail", "What it says", item.detail],
    ["kind", "Its kind", item.kind.replaceAll("-", " ")],
    ["status", "Its state", shownItemState(item.status, item.kind).word],
    ["owner", "Its owner", item.owner === "unassigned" ? "" : item.owner],
    ["acceptance", "“Done when”", item.acceptance],
    ["parent", "What it is part of", item.parent ? nameOf(item.parent) : ""],
    ["requires", "What builds it", item.requires ? "all its parts" : ""],
    ["location.path", "Its planned file", item.location?.path ?? ""],
    ["location.symbol", "Its planned name", item.location?.symbol ?? ""],
    [
      "location.signature",
      "Its planned signature",
      item.location?.signature ?? "",
    ],
    ["functionDesign.why", "Why it exists", design?.why ?? ""],
    ["functionDesign.inputs", "What it is given", design?.inputs ?? ""],
    ["functionDesign.outputs", "What it gives back", design?.outputs ?? ""],
    ["functionDesign.failures", "What can go wrong", design?.failures ?? ""],
    ["functionDesign.recovery", "What happens then", design?.recovery ?? ""],
    ["evidence", "Its evidence", item.evidence],
    ["tickets", "Its tickets", ticketsOf(item).join(", ")],
  ].map(([at, name, value]) => ({
    at: at!.split("."),
    name: name!,
    value: value!,
  }));
  const taken = new Set(ours.map(({ name }) => name));
  return [
    ...ours,
    ...itsFields(ownFields(item)).map((field) =>
      taken.has(field.name)
        ? { ...field, name: `${field.name} (its own field)` }
        : field,
    ),
  ];
}

/** What somebody added of their own, or keeps under a name Pymtheg uses for
 * something else. The rest is shown in its place, or is bookkeeping. */
export const ownFields = (item: PlanItem): Field[] => {
  const isOurs = (key: string) =>
    key === "functionDesign"
      ? !!functionDesignOf(item)
      : key === "tickets"
        ? ticketsOf(item).length > 0
        : key in planItemSchema.shape;
  return anyFields(
    Object.fromEntries(Object.entries(item).filter(([key]) => !isOurs(key))),
  );
};

const isIn = (
  { links }: PlanItem,
  { kind, target }: PlanItem["links"][number],
) => links.some((link) => link.kind === kind && link.target === target);
function connections(
  old: PlanItem,
  item: PlanItem,
  nameOf: Called,
): Difference[] {
  const says =
    (came: boolean) =>
    ({ kind, target }: PlanItem["links"][number]) => {
      const is = `It ${verbOf(kind)} “${nameOf(target, came ? "now" : "was")}”`;
      return {
        says: `${is} ${came ? "now" : "no more"}.`,
        link: { is, came },
      };
    };
  return [
    ...old.links.filter((link) => !isIn(item, link)).map(says(false)),
    ...item.links.filter((link) => !isIn(old, link)).map(says(true)),
  ];
}

/** Of a record in a form of its own: each value by the names that lead to
 * it. */
function anyFields(data: unknown, path: readonly string[] = []): Field[] {
  const isList = Array.isArray(data);
  if ((isList && data.some((one) => typeof one === "object")) || object(data))
    return Object.entries(data as object).flatMap(([key, value]) =>
      anyFields(value, [...path, keyAt(key, isList)]),
    );
  if (data === undefined || data === null) return [];
  return [
    {
      at: [...path],
      name: path.map(asWords).join(", ") || "text",
      value: isList
        ? data.join(", ")
        : typeof data === "string"
          ? data
          : JSON.stringify(data),
    },
  ];
}
const itsFields = (fields: Field[]): Field[] =>
  fields.map((field) => ({ ...field, name: `Its ${field.name}` }));
const asWords = (key: string) =>
  key
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll(/[_-]+/g, " ")
    .toLowerCase();

interface Changed extends Omit<Field, "value"> {
  was: string;
  now: string;
}
function differing(was: Field[], now: Field[]): Changed[] {
  const [before, after] = [was, now].map(
      (fields) => new Map(fields.map((one) => [JSON.stringify(one.at), one])),
    ) as [Map<string, Field>, Map<string, Field>],
    all = new Map([...before, ...after]);
  return [...all].flatMap(([key, { at, name }]) => {
    const was = before.get(key)?.value ?? "",
      now = after.get(key)?.value ?? "";
    return was === now ? [] : [{ at, name, was, now }];
  });
}
function inWords({ at, name: of, was, now }: Changed): Difference {
  if ([was, now].some((text) => text.length > aSentence || /\n/.test(text)))
    return { of, was, now };
  return {
    ...{ of, was, now },
    isText: !!was && !!now && !values.has(at.join(".")),
    says: !was
      ? texts.has(at[0]!)
        ? `${at.join() === "detail" ? "It" : of} said nothing. Now: “${now}”.`
        : `${of} was empty and is “${now}” now.`
      : !now
        ? `${of} was “${was}” and is empty now.`
        : `${of} was “${was}” and is “${now}” now.`,
  };
}
