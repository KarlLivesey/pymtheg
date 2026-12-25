// SPDX-License-Identifier: MIT
// What is wrong with the plan, the worst first: the plan's own list of it,
// with its number.
import type { PlanList } from "../../../src/shared/plan-list";
import { shownRecordId } from "../display";
import { NotRead } from "./NotRead";
import { RecordLink } from "./RecordLink";
import type { Read } from "./useRead";

export function NeedsAttention({
  list,
  onOpen,
  onAll,
  onWithoutCheck,
  onRetry,
}: {
  list: Read<PlanList>;
  onOpen: (record: string) => void;
  onAll: () => void;
  onWithoutCheck: () => void;
  onRetry: () => void;
}) {
  const { value } = list;
  const unsaid = value?.withoutCheck ?? 0;
  // What the code would say of the plan is not known: that is not nothing.
  const unread = value?.unread
    ? `What the code says of the plan is not known: ${value.unread}`
    : value?.noCode
      ? "The code has not been read yet, so what it says of the plan is not known."
      : "";
  return (
    <section className="home-attention" aria-labelledby="home-attention-title">
      <header>
        <h2 id="home-attention-title">Needs attention</h2>
        {!!value?.total && (
          <span className="home-number">
            {value.total.toLocaleString("en")}
          </span>
        )}
      </header>
      {!value ? (
        <NotRead error={list.error} rows={3} onRetry={onRetry} />
      ) : (
        <>
          {value.items.length > 0 && (
            <ul>
              {value.items.map(({ id, name, trouble }) => (
                <li key={id}>
                  <RecordLink id={id} className="home-wrong" onOpen={onOpen}>
                    <strong>
                      {name} <code>{shownRecordId(id)}</code>
                    </strong>
                    <span>
                      {trouble?.brief}
                      {!!trouble?.more && `, and ${trouble.more} more`}
                    </span>
                  </RecordLink>
                </li>
              ))}
            </ul>
          )}
          {unread ? (
            <p className="home-look">{unread}</p>
          ) : (
            !value.total && <p>Nothing. Plan and code agree.</p>
          )}
          {value.total > value.items.length && (
            <button type="button" className="text-link" onClick={onAll}>
              {(value.total - value.items.length).toLocaleString("en")} more
            </button>
          )}
          {unsaid > 0 && (
            <button
              type="button"
              className="text-link"
              onClick={onWithoutCheck}
            >
              {unsaid === 1
                ? "1 record does not say when it is done"
                : `${unsaid.toLocaleString("en")} records do not say when they are done`}
            </button>
          )}
        </>
      )}
    </section>
  );
}
