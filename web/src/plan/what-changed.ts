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
/** Compared by what it is; the name is only how that is shown. */
interface Field {
  is: string;
  name: string;
  value: string;
}

export function whatChanged(
  before: Version,
  after: Version,
  /** What another record is called. */
  nameOf: (target: string) => string,
): Difference[] {
  const was = before.data,
    now = after.data;
  const moved =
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
    return [
      ...moved,
      ...differences([titleOf(before)], [titleOf(after)]),
      ...(one === other
        ? []
        : relationshipText(one) === relationshipText(other)
          ? [{ says: "Only its line breaks and spaces are different." }]
          : [{ of: "Its text", was: one, now: other }]),
    ];
  }
  const [old, item] = [planned(before), planned(after)];
  if (old && item) {
    const called = toldApart([old, item], nameOf);
    return [
      ...moved,
      ...differences(fieldsOf(old, called), fieldsOf(item, called)),
      ...evidenceOf(old, item),
      ...connections(old, item, called),
      ...lost(before, after),
    ];
  }
  return [
    ...moved,
    ...differences(
      [titleOf(before), ...itsFields(anyFields(was))],
      [titleOf(after), ...itsFields(anyFields(now))],
    ),
    ...lost(before, after),
  ];
}

const titleOf = ({ entity }: Version): Field => ({
  is: "title",
  name: "Its title",
  value: entity.name,
});
/** What it is connected with by these versions, each by its name, and with its
 * ID where another has the same. */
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
    return names.filter((other) => other === name).length > 1
      ? `${name} (${shownRecordId(target)})`
      : name;
  };
}
/** New words say it themselves: they are about the version they were written
 * in. */
const evidenceOf = (old: PlanItem, item: PlanItem): Difference[] =>
  item.evidence === old.evidence &&
  item.evidenceRevision !== old.evidenceRevision
    ? [{ says: "Its evidence is about another version of the plan now." }]
    : [];
/** What was found there and is not now, or the other way round. */
function lost(before: Version, after: Version): Difference[] {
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

const planned = ({ entity, data }: Version) =>
  entity.id.startsWith("plan:")
    ? planItemSchema.safeParse(data).data
    : undefined;

function fieldsOf(item: PlanItem, nameOf: (target: string) => string): Field[] {
  const design = functionDesignOf(item);
  const ours = Object.entries({
    "Its title": item.title,
    "What it says": item.detail,
    "Its kind": item.kind.replaceAll("-", " "),
    "Its state": shownState(item.status).word,
    "Its owner": item.owner === "unassigned" ? "" : item.owner,
    "“Done when”": item.acceptance,
    "What it is part of": item.parent ? nameOf(item.parent) : "",
    "What builds it": item.requires ? "all its parts" : "",
    "Its planned file": item.location?.path ?? "",
    "Its planned name": item.location?.symbol ?? "",
    "Its planned signature": item.location?.signature ?? "",
    "Why it exists": design?.why ?? "",
    "What it is given": design?.inputs ?? "",
    "What it gives back": design?.outputs ?? "",
    "What can go wrong": design?.failures ?? "",
    "What happens then": design?.recovery ?? "",
    "Its evidence": item.evidence,
    "Its tickets": ticketsOf(item).join(", "),
  }).map(([name, value]) => ({ is: name, name, value }));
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

function connections(
  old: PlanItem,
  item: PlanItem,
  nameOf: (target: string) => string,
): Difference[] {
  const isIn =
    ({ links }: PlanItem) =>
    ({ kind, target }: PlanItem["links"][number]) =>
      links.some((link) => link.kind === kind && link.target === target);
  const says = ({ kind, target }: PlanItem["links"][number], end: string) => ({
    says: `It ${verbOf(kind)} “${nameOf(target)}” ${end}.`,
  });
  return [
    ...old.links
      .filter((link) => !isIn(item)(link))
      .map((link) => says(link, "no more")),
    ...item.links
      .filter((link) => !isIn(old)(link))
      .map((link) => says(link, "now")),
  ];
}

/** Of a record in a form of its own: each value by the names that lead to
 * it. */
function anyFields(data: unknown, path: readonly string[] = []): Field[] {
  const isList = Array.isArray(data);
  if ((isList && data.some((one) => typeof one === "object")) || object(data))
    return Object.entries(data as object).flatMap(([key, value]) =>
      anyFields(value, [...path, isList ? String(Number(key) + 1) : key]),
    );
  if (data === undefined || data === null) return [];
  return [
    {
      is: JSON.stringify(path),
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

const differences = (was: Field[], now: Field[]): Difference[] => {
  const [before, after] = [was, now].map(
      (fields) => new Map(fields.map((field) => [field.is, field])),
    ) as [Map<string, Field>, Map<string, Field>],
    all = new Map([...before, ...after]);
  return [...all.values()].flatMap(({ is, name: of }): Difference[] => {
    const one = before.get(is)?.value ?? "",
      other = after.get(is)?.value ?? "";
    if (one === other) return [];
    if ([one, other].some((text) => text.length > aSentence || /\n/.test(text)))
      return [{ of, was: one, now: other }];
    return [
      {
        says: !one
          ? `${of}: “${other}” is new.`
          : !other
            ? `${of} was “${one}”, and nothing is said there now.`
            : `${of} was “${one}”, and is “${other}” now.`,
      },
    ];
  });
};
