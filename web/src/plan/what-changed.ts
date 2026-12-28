// SPDX-License-Identifier: MIT
// What is different between two versions of something a record is connected
// with, by the names its page uses. What no page shows is left out.
import {
  planItemSchema,
  type ArchitectureEntity,
  type PlanItem,
} from "../../../src/architecture/schema";
import { functionDesignOf } from "../../../src/architecture/function-design";
import { relationshipText } from "../../../src/architecture/relationship-text";
import { ticketsOf } from "../../../src/shared/ticket-names";
import { object } from "../ArchitectureViewData";
import { shownState } from "../ui/state";
import { verbOf } from "./AddConnection";

export interface Version {
  entity: ArchitectureEntity;
  data: unknown;
}
export type Difference =
  /** Told in one sentence. */
  | { says: string }
  /** Too long for one: the lines that differ. */
  | { of: string; was: string; now: string };

/** Longer ones, and those of several lines, are shown by their lines. */
const aSentence = 160;
type Fields = Record<string, string>;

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
      ...differences(
        { "Its title": before.entity.name },
        { "Its title": after.entity.name },
      ),
      ...(one === other
        ? []
        : relationshipText(one) === relationshipText(other)
          ? [{ says: "Only its line breaks and spaces are different." }]
          : [{ of: "Its text", was: one, now: other }]),
    ];
  }
  const [old, item] = [planned(before), planned(after)];
  if (old && item)
    return [
      ...moved,
      ...differences(fieldsOf(old, nameOf), fieldsOf(item, nameOf)),
      ...connections(old, item, nameOf),
    ];
  return [
    ...moved,
    ...differences(
      { "Its title": before.entity.name, ...itsFields(anyFields(was)) },
      { "Its title": after.entity.name, ...itsFields(anyFields(now)) },
    ),
  ];
}

const planned = ({ entity, data }: Version) =>
  entity.id.startsWith("plan:")
    ? planItemSchema.safeParse(data).data
    : undefined;

function fieldsOf(item: PlanItem, nameOf: (target: string) => string): Fields {
  const design = functionDesignOf(item);
  return {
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
    ...itsFields(ownFields(item)),
  };
}

/** What somebody added of their own, or keeps under a name Pymtheg uses for
 * something else. The rest is shown in its place, or is bookkeeping. */
export const ownFields = (item: PlanItem): Fields =>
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
 * it, as words. */
function anyFields(data: unknown, path: readonly string[] = []): Fields {
  if (Array.isArray(data) && data.every((one) => typeof one !== "object"))
    return { [nameAt(path)]: data.join(", ") };
  if (Array.isArray(data) || object(data))
    return Object.assign(
      {},
      ...Object.entries(data).map(([key, value]) =>
        anyFields(value, [
          ...path,
          Array.isArray(data) ? String(Number(key) + 1) : asWords(key),
        ]),
      ),
    ) as Fields;
  return data === undefined || data === null
    ? {}
    : {
        [nameAt(path)]: typeof data === "string" ? data : JSON.stringify(data),
      };
}
const nameAt = (path: readonly string[]) => path.join(", ") || "text";
const itsFields = (fields: Fields): Fields =>
  Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [`Its ${name}`, value]),
  );
const asWords = (key: string) =>
  key
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll(/[_-]+/g, " ")
    .toLowerCase();

const differences = (was: Fields, now: Fields): Difference[] =>
  [...new Set([...Object.keys(was), ...Object.keys(now)])].flatMap(
    (of): Difference[] => {
      const one = was[of] ?? "",
        other = now[of] ?? "";
      if (one === other) return [];
      if (
        [one, other].some((text) => text.length > aSentence || /\n/.test(text))
      )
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
    },
  );
