// SPDX-License-Identifier: MIT
// What was said about a record, on its own page: what is open of it, each one
// press from its thread, and how much is resolved. Nothing where nothing was
// said.
import { useState } from "react";
import type { SaidPage } from "../../../src/studio/questions-protocol";
import { NotRead } from "../home/NotRead";
import { useRead } from "../home/useRead";
import { SaidList, useBackFrom } from "./SaidRows";
import { asYou, useYourName } from "./your-name";
import "./said-about.css";

const most = 500;

export function SaidAbout({
  record,
  round,
}: {
  /** By its ID in the plan. */
  record: string;
  /** Another whenever something may have been said. */
  round: string;
}) {
  const back = useBackFrom(),
    resolvedOnes = `resolved of ${record}`;
  const [withResolvedNow, setWithResolved] = useState<boolean>(),
    [again, setAgain] = useState(0);
  const as = asYou(useYourName());
  const { value, error } = useRead<SaidPage>(
    `questions/said?record=${encodeURIComponent(record)}&limit=${most}${withResolvedNow || back ? "&resolved=1" : ""}${as}`,
    `${round} ${again}`,
    record + as,
  );
  if (error)
    return (
      <NotRead error={error} rows={1} onRetry={() => setAgain((n) => n + 1)} />
    );
  if (!value || !(value.open + value.resolved)) return null;
  const { items, resolved, readAs } = value,
    over = items.filter(({ waitsFor }) => waitsFor === undefined);
  // What one came from can be resolved by now.
  const withResolved =
    withResolvedNow ??
    (!!back &&
      [record, resolvedOnes].includes(back.list) &&
      over.some(({ question }) => question === back.question));
  return (
    <section className="said-about" aria-label="Said about it">
      <h3>Said about it</h3>
      <SaidList
        list={record}
        rows={items.filter(({ waitsFor }) => waitsFor !== undefined)}
        you={readAs}
      />
      {resolved > 0 && (
        <button
          type="button"
          className="text-link"
          aria-expanded={withResolved}
          onClick={() => setWithResolved(!withResolved)}
        >
          {resolved} resolved
        </button>
      )}
      {withResolved && (
        <SaidList
          list={resolvedOnes}
          goesOn={record}
          rows={over}
          atFirst={most}
          you={readAs}
        />
      )}
    </section>
  );
}
