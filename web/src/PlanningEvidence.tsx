// SPDX-License-Identifier: MIT
import { status, type Detail } from "./ArchitectureViewData";
import { QuestionAnswer } from "./QuestionAnswer";
import { Named } from "./plan/Named";
import { verbOf } from "./plan/verb-of";
import type { EntityLookup } from "./useEntityLookup";
import { shownRecordState } from "./ui/state";

/** A decision can settle a question without delivering a requirement.
 * Only the question's recorded answers say which links actually settled it. */
export function PlanningEvidence({
  detail,
  incoming,
  byId,
  inspect,
  limit,
  showMore,
}: {
  detail: Detail;
  /** What names it, without what stands elsewhere on the page. */
  incoming: Detail["incoming"];
  byId: EntityLookup["byId"];
  inspect: (id: string) => Promise<void>;
  limit: number;
  showMore: () => void;
}) {
  const { answeredBy } = detail;
  const answers = new Set(answeredBy);
  const question = detail.entity.kind === "question";
  return (
    <>
      <h3>{question ? "Its answer" : "What speaks of it"}</h3>
      {question && (!answers.size || !incoming.length) && (
        <QuestionAnswer
          answers={answeredBy ?? []}
          byId={byId}
          inspect={inspect}
        />
      )}
      {incoming.length > 0 && (
        <section className="inspector-links" aria-label="Direct planning links">
          <ul>
            {incoming.slice(0, limit).map(({ from, kind }, i) => {
              const source = byId.get(from);
              return (
                <li key={i}>
                  <small className="verb">
                    {verbOf(kind)} this {detail.entity.kind}
                  </small>
                  <button
                    type="button"
                    className="text-link opens"
                    onClick={() => void inspect(from)}
                  >
                    <Named id={from} record={source} />
                  </button>
                  {source && (
                    <small>
                      {status(source.kind)},{" "}
                      {
                        shownRecordState(from, {
                          state: source.status,
                          kind: source.kind,
                        }).word
                      }
                      {kind === "satisfies" &&
                        answers.has(from) &&
                        ", answers this question"}
                    </small>
                  )}
                </li>
              );
            })}
          </ul>
          {incoming.length > limit && (
            <button className="text-link" onClick={showMore}>
              Show more links ({limit} of {incoming.length} shown)
            </button>
          )}
          {!question && (
            <p className="muted">
              {incoming.every((link) => link.kind === "supports")
                ? "Supporting links explain the design without changing build progress."
                : "A satisfies link can settle planned work. Check the linked code and verification results separately."}
            </p>
          )}
        </section>
      )}
    </>
  );
}
