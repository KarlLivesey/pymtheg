// SPDX-License-Identifier: MIT
// What is wrong, the worst first: the plan's own list of it, with its number,
// then the designs and the reviews that are open. Nothing is: nothing is said.
import { useRef } from "react";
import { LeftOutOnHome, useLeftOutUnsaid } from "../LeftOut";
import type { PlanList } from "../../../src/shared/plan-list";
import { capital, few } from "../../../src/shared/project-sentence";
import type { DesignKnown } from "../../../src/studio/protocol";
import { shownRecordId } from "../display";
import { basename } from "../app-helpers";
import { saidOf } from "../design-words";
import { ReindexCode } from "../ReindexCode";
import { attentionInWords } from "./attention-words";
import { keepFocus, NotRead } from "./NotRead";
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
  onDesign,
  onDesigns,
  onReviews,
  onCodeRead,
  onRetry,
}: {
  list: Read<PlanList>;
  designs: readonly DesignKnown[];
  openReviews: number;
  reviewsError: string;
  onOpen: (record: string) => void;
  onAll: () => void;
  onDesign: (design: DesignKnown) => void;
  onDesigns: (first: DesignKnown) => void;
  onReviews: () => void;
  onCodeRead: (completedRevision?: number) => void;
  onRetry: () => void;
}) {
  const { value } = list,
    onMeant = useLeftOutUnsaid();
  const part = useRef<HTMLElement>(null);
  const moreDesigns = designs.length - designsShown;
  const { lines = [], counts = {} } = value?.causes ?? {},
    inWords = attentionInWords(counts),
    named = new Set(lines.filter((l) => l.resting < 2).map((l) => l.id)).size;
  if (
    value &&
    !(value.total || value.unread || value.noCode) &&
    !(designs.length || openReviews || reviewsError || onMeant)
  )
    return null;
  return (
    <section
      ref={part}
      className="home-attention"
      aria-labelledby="home-attention-title"
      tabIndex={-1}
    >
      <header>
        <h2 id="home-attention-title">Needs attention</h2>
      </header>
      {onMeant && (
        <LeftOutOnHome
          onMeant={() => {
            // The button goes from under the focus.
            part.current?.focus({ preventScroll: true });
            onMeant();
          }}
        />
      )}
      {!value ? (
        <NotRead error={list.error} rows={2} onRetry={onRetry} />
      ) : (
        <>
          {inWords && <p className="home-quiet">{inWords}</p>}
          {lines.length > 0 && (
            <ul>
              {lines.map(({ id, name, brief, more, resting }) => (
                <li key={`${id} ${brief}`}>
                  <RecordLink id={id} className="home-wrong" onOpen={onOpen}>
                    {resting > 1 ? (
                      <>
                        <strong>{capital(brief)}</strong>
                        <span>
                          {few(resting, "record rests", "records rest")} on it
                        </span>
                      </>
                    ) : (
                      <>
                        <strong>
                          {name} <code>{shownRecordId(id)}</code>
                        </strong>
                        <span>
                          {brief}
                          {more > 0 && `, and ${more} more`}
                        </span>
                      </>
                    )}
                  </RecordLink>
                </li>
              ))}
            </ul>
          )}
          {value.total > named && (
            <button type="button" className="text-link" onClick={onAll}>
              See all
            </button>
          )}
          {value.unread ? (
            <p className="home-look">
              What the code says of the plan is not known: {value.unread}
            </p>
          ) : value.noCode ? (
            <div className="home-unread-code" ref={keepFocus}>
              <p>
                The code has not been read yet, so this cannot tell what is out
                of step.
              </p>
              <ReindexCode first onIndexed={onCodeRead} focusTarget={part} />
            </div>
          ) : null}
        </>
      )}
      {designs.slice(0, designsShown).map((design) => (
        <button
          key={design.file}
          type="button"
          className="home-wrong"
          title={design.file}
          onClick={() => onDesign(design)}
        >
          <strong>{basename(design.file)}</strong>
          <span>{saidOf(design)}</span>
        </button>
      ))}
      {moreDesigns > 0 && (
        <button
          type="button"
          className="text-link"
          onClick={() => onDesigns(designs[designsShown]!)}
        >
          {moreDesigns === 1
            ? "1 more design"
            : `${moreDesigns.toLocaleString("en")} more designs`}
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
    </section>
  );
}
