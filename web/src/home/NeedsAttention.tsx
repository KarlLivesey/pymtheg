// SPDX-License-Identifier: MIT
// What is wrong, the worst first: the plan's own list of it, with its number,
// then the designs and the reviews that are open.
import { useRef } from "react";
import type { PlanList } from "../../../src/shared/plan-list";
import type { DesignKnown } from "../../../src/studio/protocol";
import { shownRecordId } from "../display";
import { basename } from "../app-helpers";
import { ReindexCode } from "../ReindexCode";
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
  onWithoutCheck,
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
  onWithoutCheck: () => void;
  onDesign: (design: DesignKnown) => void;
  onDesigns: (first: DesignKnown) => void;
  onReviews: () => void;
  onCodeRead: (completedRevision?: number) => void;
  onRetry: () => void;
}) {
  const { value } = list;
  const part = useRef<HTMLElement>(null);
  const moreDesigns = designs.length - designsShown;
  const unsaid = value?.withoutCheck ?? 0;
  return (
    <section
      ref={part}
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
            <div className="home-unread-code" ref={keepFocus}>
              <p>
                The code has not been read yet, so this cannot tell what is out
                of step.
              </p>
              <ReindexCode first onIndexed={onCodeRead} focusTarget={part} />
            </div>
          ) : (
            !value.total && <p>{compared(value.compared ?? 0)}</p>
          )}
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

const checked = {
  check: "checked",
  simulate: "simulated",
  verify: "verified",
} as const;
const running = { simulate: "simulating", verify: "verifying" } as const;
const counted = (n: number, one: string, more: string) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;
/** "1 finding, verifying outer failed: 1 finding in lib.pym, 3 checks not
 * settled, not verified since it changed" */
const saidOf = ({ findings, elsewhere, unsettled, changed }: DesignKnown) =>
  [
    findings ? counted(findings, "finding", "findings") : "",
    ...elsewhere.map(
      (one) =>
        `${running[one.check]} ${one.entry} failed: ${counted(one.findings, "finding", "findings")} in ${one.files.length === 1 ? basename(one.files[0]!) : `${one.files.length} files`}`,
    ),
    unsettled ? counted(unsettled, "check", "checks") + " not settled" : "",
    changed.length
      ? `not ${changed.map((kind) => checked[kind]).join(" or ")} since it changed`
      : "",
  ]
    .filter(Boolean)
    .join(", ");

/** Nothing was found: among what. */
const compared = (records: number) =>
  "Nothing found in the plan. " +
  (records === 0
    ? "No record has code yet, so there was nothing to compare."
    : records === 1
      ? "1 record was compared with its code."
      : `${records.toLocaleString("en")} records were compared with their code.`);
