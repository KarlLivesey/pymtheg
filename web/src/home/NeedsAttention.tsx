// SPDX-License-Identifier: MIT
// What is wrong, the worst first: the plan's own list of it, with its number,
// then the designs and the reviews that are open.
import type { PlanList } from "../../../src/shared/plan-list";
import { basename } from "../app-helpers";
import { shownRecordId } from "../display";
import { ReindexCode } from "../ReindexCode";
import type { DesignTrouble } from "./design-troubles";
import { NotRead } from "./NotRead";
import { RecordLink } from "./RecordLink";
import type { Read } from "./useRead";

const designsShown = 3;

export function NeedsAttention({
  list,
  designs,
  openReviews,
  reviewsError,
  onOpen,
  onAll,
  onWithoutCheck,
  onDesign,
  onReviews,
  onCodeRead,
  onRetry,
}: {
  list: Read<PlanList>;
  designs: readonly DesignTrouble[];
  openReviews: number;
  reviewsError: string;
  onOpen: (record: string) => void;
  onAll: () => void;
  onWithoutCheck: () => void;
  onDesign: (trouble: DesignTrouble) => void;
  onReviews: () => void;
  onCodeRead: (completedRevision?: number) => void;
  onRetry: () => void;
}) {
  const { value } = list;
  const unsaid = value?.withoutCheck ?? 0;
  const moreDesigns = designs.length - designsShown;
  return (
    <section
      className="home-attention"
      aria-labelledby="home-attention-title"
      tabIndex={-1}
    >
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
          {value.total > value.items.length && (
            <button type="button" className="text-link" onClick={onAll}>
              {(value.total - value.items.length).toLocaleString("en")} more
            </button>
          )}
          {value.unread ? (
            <p className="home-look">
              What the code says of the plan is not known: {value.unread}
            </p>
          ) : value.noCode ? (
            <div className="home-unread-code">
              <p>
                The code has not been read yet, so this cannot tell what is out
                of step.
              </p>
              <ReindexCode first onIndexed={onCodeRead} />
            </div>
          ) : (
            !value.total && <p>{compared(value.compared ?? 0)}</p>
          )}
        </>
      )}
      {designs.slice(0, designsShown).map((trouble) => (
        <button
          key={trouble.file}
          type="button"
          className="home-wrong"
          title={trouble.file}
          onClick={() => onDesign(trouble)}
        >
          <strong>{basename(trouble.file)}</strong>
          <span>{trouble.says}</span>
        </button>
      ))}
      {moreDesigns > 0 && (
        <button
          type="button"
          className="text-link"
          onClick={() => onDesign(designs[designsShown]!)}
        >
          {moreDesigns === 1 ? "1 more design" : `${moreDesigns} more designs`}
        </button>
      )}
      {openReviews > 0 && (
        <button type="button" className="text-link" onClick={onReviews}>
          {openReviews === 1
            ? "1 review not accepted yet"
            : `${openReviews.toLocaleString("en")} reviews not accepted yet`}
        </button>
      )}
      {reviewsError && (
        <NotRead
          error={`the reviews. ${reviewsError}`}
          rows={0}
          onRetry={onRetry}
        />
      )}
      {unsaid > 0 && (
        <button type="button" className="text-link" onClick={onWithoutCheck}>
          {unsaid === 1
            ? "1 record does not say when it is done"
            : `${unsaid.toLocaleString("en")} records do not say when they are done`}
        </button>
      )}
    </section>
  );
}

/** Nothing was found: among what. */
const compared = (records: number) =>
  "Nothing found. " +
  (records === 0
    ? "No record has code yet, so there was nothing to compare."
    : records === 1
      ? "1 record was compared with its code."
      : `${records.toLocaleString("en")} records were compared with their code.`);
