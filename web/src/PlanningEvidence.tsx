// SPDX-License-Identifier: MIT
import { object, status, type Detail } from "./ArchitectureViewData";
import { QuestionAnswer } from "./QuestionAnswer";
import { RecordTitle } from "./RecordTitle";
import type { EntityLookup } from "./useEntityLookup";
import { shownState } from "./ui/state";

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
  const data = object(detail.data) ? detail.data : {};
  const { answeredBy } = detail;
  const answers = new Set(answeredBy);
  const question = detail.entity.kind === "question";
  return (
    <>
      <h3>Evidence and review</h3>
      {typeof data.evidence === "string" && data.evidence ? (
        <p>{data.evidence}</p>
      ) : (
        !incoming.length && <p>No supporting evidence recorded.</p>
      )}
      {typeof data.evidenceRevision === "string" && data.evidenceRevision && (
        <p>
          Concerns revision <code>{data.evidenceRevision.slice(0, 12)}</code>
        </p>
      )}
      {question && (!answers.size || !incoming.length) && (
        <QuestionAnswer
          answers={answeredBy ?? []}
          byId={byId}
          inspect={inspect}
        />
      )}
      {incoming.length > 0 && (
        <section aria-label="Direct planning links">
          {incoming.slice(0, limit).map(({ from, kind }, i) => {
            const source = byId.get(from);
            const answersQuestion = kind === "satisfies" && answers.has(from);
            return (
              <button
                className="architecture-call planning-evidence"
                key={i}
                onClick={() => void inspect(from)}
              >
                <strong>
                  {source ? (
                    <RecordTitle record={source} identifier={from} />
                  ) : (
                    from
                  )}
                </strong>
                <span>
                  {kind} this {detail.entity.kind}
                  {source && (
                    <>
                      {" "}
                      · {status(source.kind)} · recorded as{" "}
                      {shownState(source.status).word}
                    </>
                  )}
                </span>
                {answersQuestion && (
                  <span className="answer-label">Answers this question</span>
                )}
              </button>
            );
          })}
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
