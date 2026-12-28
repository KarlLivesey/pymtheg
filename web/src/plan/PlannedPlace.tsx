// SPDX-License-Identifier: MIT
// Where the code of a record will be, as the plan has it: a path, a name in it
// and how it is called, each changed in its place.
import type { ComponentProps, ReactNode } from "react";
import { InPlace } from "./InPlace";

export const placeFields = ["path", "symbol", "signature"] as const;
export type PlaceField = (typeof placeFields)[number];

const said: Record<PlaceField, { label: string; add: string; most: number }> = {
  path: { label: "its file or folder", add: "Say in which file", most: 4096 },
  symbol: { label: "its name in the code", add: "Say its name", most: 1000 },
  signature: {
    label: "how it is called",
    add: "Say how it is called",
    most: 2000,
  },
};

export function PlannedPlace({
  field,
  isWritten,
  add,
}: {
  field: (
    name: PlaceField,
  ) => Pick<
    ComponentProps<typeof InPlace>,
    "value" | "notNow" | "of" | "onKeep"
  >;
  isWritten: (name: PlaceField) => boolean;
  /** Offers what is not said yet. */
  add: (name: PlaceField, words: string) => ReactNode;
}) {
  return (
    <dl className="planned-place" aria-label="Where its code will be">
      <dt>Planned in</dt>
      {placeFields.map((name) => {
        const { label, add: offer, most } = said[name],
          its = field(name);
        return (
          <dd key={name} data-field={name}>
            {its.value || isWritten(name) ? (
              <InPlace label={label} most={most} {...its}>
                <code>{its.value}</code>
              </InPlace>
            ) : (
              // How it is called is said of something with a name.
              (name !== "signature" || field("symbol").value) &&
              add(name, offer)
            )}
          </dd>
        );
      })}
    </dl>
  );
}

/** Whether linked code is where the plan has it: then the plan's place says
 * nothing more. */
export function isWhereItWasPlanned(
  { path, symbol }: Partial<Record<PlaceField, string>>,
  links: readonly { path: string; name: string }[],
) {
  return links.some(
    (link) =>
      (!path || link.path === path || link.path.startsWith(`${path}/`)) &&
      (!symbol ||
        link.name === symbol ||
        link.name.endsWith(`.${symbol}`) ||
        symbol.endsWith(`.${link.name}`)),
  );
}
