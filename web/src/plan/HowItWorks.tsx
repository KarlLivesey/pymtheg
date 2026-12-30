// SPDX-License-Identifier: MIT
// How a function is meant to work: what it is given, what it gives back, what
// can go wrong and what happens then, each changed in its place.
import type { ComponentProps, ReactNode } from "react";
import { planTextLimit } from "../../../src/architecture/schema";
import { InPlace } from "./InPlace";

export const designFields = [
  "why",
  "inputs",
  "outputs",
  "failures",
  "recovery",
] as const;
export type DesignField = (typeof designFields)[number];

const said: Record<DesignField, { word: string; label: string; add: string }> =
  {
    why: {
      word: "Why",
      label: "why it exists",
      add: "Say what problem it solves",
    },
    inputs: {
      word: "Given",
      label: "what it is given",
      add: "Say what it is given",
    },
    outputs: {
      word: "Gives back",
      label: "what it gives back",
      add: "Say what it gives back",
    },
    failures: {
      word: "Can go wrong",
      label: "what can go wrong",
      add: "Say what can go wrong",
    },
    recovery: {
      word: "Then",
      label: "what happens then",
      add: "Say what happens then",
    },
  };

export function HowItWorks({
  field,
  isWritten,
  add,
}: {
  field: (
    name: DesignField,
  ) => Pick<
    ComponentProps<typeof InPlace>,
    "value" | "notNow" | "isFixed" | "of" | "onKeep"
  >;
  isWritten: (name: DesignField) => boolean;
  /** Offers what is not said yet; null where nothing can be. */
  add: (name: DesignField, words: string) => ReactNode;
}) {
  return (
    <section className="how-it-works" aria-label="How it works">
      <h3>How it works</h3>
      <dl>
        {designFields.map((name) => {
          const { word, label, add: offer } = said[name],
            its = field(name);
          const shown =
            its.value || isWritten(name) ? (
              <InPlace label={label} long most={planTextLimit} {...its} />
            ) : (
              add(name, offer)
            );
          return (
            shown && (
              <div key={name}>
                <dt>{word}</dt>
                <dd data-field={name}>{shown}</dd>
              </div>
            )
          );
        })}
      </dl>
    </section>
  );
}
