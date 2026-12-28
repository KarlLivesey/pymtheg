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
import { shownState } from "../ui/state";
import { verbOf } from "./verb-of";

export interface Version {
  entity: ArchitectureEntity;
  data: unknown;
  /** What it was connected with there, and whether that was there. */
  edges: ArchitectureEdge[];
}
export type Difference =
  /** Told in one sentence. */
  | { says: string }
  /** Too long for one: the lines that differ. */
  | { of: string; was: string; now: string };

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
  before: Version,
  after: Version,
  /** What another record is called. */
  nameOf: (target: string) => string,
): {
  told: Difference[];
  /** Something else is different: there are no words for it. */
  isMore: boolean;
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
  if (typeof was === "string" || typeof now === "string") {
    const [one, other] = [was, now].map((text) =>
      typeof text === "string" ? text : "",
    ) as [string, string];
    told.push(...differing([titleOf(before)], [titleOf(after)]).map(inWords));
    if (one !== other)
      told.push(
        relationshipText(one) === relationshipText(other)
          ? { says: "Only its line breaks and spaces are different." }
          : { of: "Its text", was: one, now: other },
      );
    return {
      told,
      isMore: one === other && !isSame(edgesOf(before), edgesOf(after)),
    };
  }
  const [old, item] = [planned(before), planned(after)];
  let changed: Changed[], rest: unknown[];
  const isTold = new Set<string>();
  if (old && item) {
    const called = toldApart([old, item], nameOf);
    changed = differing(fieldsOf(old, called), fieldsOf(item, called));
    told.push(...changed.map(inWords));
    if (item.evidenceRevision !== old.evidenceRevision)
      told.push({
        says: "Its evidence is about another version of the plan now.",
      });
    told.push(...connections(old, item, called));
    for (const { kind, target } of [
      ...old.links.filter((link) => !isIn(item, link)),
      ...item.links.filter((link) => !isIn(old, link)),
    ])
      isTold.add(leads(kind, target));
    for (const parent of [old.parent, item.parent])
      if (parent && old.parent !== item.parent)
        isTold.add(leads("part-of", parent));
    const left = [...bookkeeping, "evidenceRevision"].map((key) => [key]);
    rest = [
      [old, item],
      [item, old],
    ].map(([one, other]) =>
      without({ ...one!, links: one!.links.filter((l) => isIn(other!, l)) }, [
        ...left,
        ...changed.map(({ at }) => at),
      ]),
    );
  } else {
    changed = differing(
      [titleOf(before), ...itsFields(anyFields(was))],
      [titleOf(after), ...itsFields(anyFields(now))],
    );
    told.push(...changed.map(inWords));
    rest = [was, now].map((data) =>
      without(
        data,
        changed.map(({ at }) => at),
      ),
    );
  }
  const found = lost(before, after);
  told.push(
    ...found.map(({ kind, targetName, unresolved }) => ({
      says: `It ${verbOf(kind)} “${targetName}”, which is ${unresolved ? "not found any more, or there twice" : "found now"}.`,
    })),
  );
  const names = new Set([
    ...changed.flatMap(otherWords),
    ...found.map(({ targetName }) => targetName),
  ]);
  const [one, other] = [before, after].map((version) =>
    edgesOf(version).filter(
      ({ kind, to, targetName }) =>
        !isTold.has(leads(kind, to)) &&
        !isTold.has(leads(kind, targetName)) &&
        !names.has(targetName),
    ),
  );
  return { told, isMore: !isSame(rest[0], rest[1]) || !isSame(one, other) };
}

const isSame = (one: unknown, other: unknown) =>
  JSON.stringify(one) === JSON.stringify(other);
const leads = (kind: string, target: string) => JSON.stringify([kind, target]);
/** What it is connected with, and whether that is there. */
const edgesOf = ({ edges }: Version) =>
  edges
    .map(({ kind, to, targetName, unresolved }) => ({
      kind,
      to,
      targetName,
      unresolved,
    }))
    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

/** The data without what was told of it, in the order it is stored in: what
 * is another here, nothing has said. */
function without(
  data: unknown,
  told: readonly string[][],
  path: readonly string[] = [],
): unknown {
  if (told.some((at) => isSame(at, path))) return undefined;
  const isList = Array.isArray(data);
  if (!isList && !object(data)) return data;
  const all = Object.entries(data as object),
    left = all
      .map(
        ([key, value]) =>
          [key, without(value, told, [...path, keyAt(key, isList)])] as const,
      )
      .filter(([, value]) => value !== undefined);
  if (all.length && !left.length) return undefined;
  return isList ? left.map(([, value]) => value) : left;
}
/** As one counts: the first of a list is 1. */
const keyAt = (key: string, isList: boolean) =>
  isList ? String(Number(key) + 1) : key;

const titleOf = ({ entity }: Version): Field => ({
  at: ["", "title"],
  name: "Its title",
  value: entity.name,
});
/** What it is connected with by these versions, each by its name, and where
 * another has the same with its ID, or its file. */
function toldApart(items: PlanItem[], nameOf: (target: string) => string) {
  const all = new Set(
      items.flatMap(({ parent, links }) => [
        ...(parent ? [parent] : []),
        ...links.map(({ target }) => target),
      ]),
    ),
    names = [...all].map(nameOf);
  return (target: string) => {
    const name = nameOf(target);
    if (names.filter((other) => other === name).length < 2) return name;
    const apart = target.startsWith("source:")
      ? target.slice("source:".length, target.lastIndexOf("#"))
      : shownRecordId(target);
    return `${name} (${apart})`;
  };
}
/** What was found there and is not now, or the other way round. */
function lost(before: Version, after: Version): ArchitectureEdge[] {
  const was = new Map(
    before.edges.map(({ kind, targetName, unresolved }) => [
      leads(kind, targetName),
      unresolved,
    ]),
  );
  return after.edges.filter(({ kind, targetName, unresolved }) => {
    const before = was.get(leads(kind, targetName));
    return before !== undefined && before !== unresolved;
  });
}

const planned = ({ entity, data }: Version) =>
  entity.id.startsWith("plan:")
    ? planItemSchema.safeParse(data).data
    : undefined;

function fieldsOf(item: PlanItem, nameOf: (target: string) => string): Field[] {
  const design = functionDesignOf(item);
  const ours = [
    ["title", "Its title", item.title],
    ["detail", "What it says", item.detail],
    ["kind", "Its kind", item.kind.replaceAll("-", " ")],
    ["status", "Its state", shownState(item.status).word],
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
export const ownFields = (item: PlanItem): Field[] =>
  anyFields(
    Object.fromEntries(
      Object.entries(item).filter(
        ([key]) =>
          !(key in planItemSchema.shape) ||
          (key === "functionDesign" && !functionDesignOf(item)) ||
          (key === "tickets" && !ticketsOf(item).length),
      ),
    ),
  );

const isIn = (
  { links }: PlanItem,
  { kind, target }: PlanItem["links"][number],
) => links.some((link) => link.kind === kind && link.target === target);
function connections(
  old: PlanItem,
  item: PlanItem,
  nameOf: (target: string) => string,
): Difference[] {
  const says =
    (end: string) =>
    ({ kind, target }: PlanItem["links"][number]) => ({
      says: `It ${verbOf(kind)} “${nameOf(target)}” ${end}.`,
    });
  return [
    ...old.links.filter((link) => !isIn(item, link)).map(says("no more")),
    ...item.links.filter((link) => !isIn(old, link)).map(says("now")),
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
/** The words that are in one of the two alone. */
function otherWords({ was, now }: Changed) {
  const [one, other] = [was, now].map((text) => text.split(/[\s,<>()[\]|]+/));
  return [
    ...one!.filter((word) => !other!.includes(word)),
    ...other!.filter((word) => !one!.includes(word)),
  ];
}
function inWords({ name: of, was, now }: Changed): Difference {
  if ([was, now].some((text) => text.length > aSentence || /\n/.test(text)))
    return { of, was, now };
  return {
    says: !was
      ? `${of}: “${now}” is new.`
      : !now
        ? `${of} was “${was}”, and nothing is said there now.`
        : `${of} was “${was}”, and is “${now}” now.`,
  };
}
