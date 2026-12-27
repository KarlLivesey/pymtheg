// SPDX-License-Identifier: MIT
// Studio's first screen: what to build next, what is wrong, and what changed
// since one was last here. Each part is read by itself and stands when it is
// there; one that cannot be read says why, and the others stay.
import { useState } from "react";
import type { PlanList } from "../../../src/shared/plan-list";
import type { DesignKnown } from "../../../src/studio/protocol";
import type { StudioOverview } from "../../../src/studio/overview-protocol";
import type { ViewPart, ViewRequest } from "../usePlaces";
import { FirstSteps } from "./FirstSteps";
import { NeedsAttention } from "./NeedsAttention";
import { EmptyVersion, NextToBuild } from "./NextToBuild";
import { NotRead } from "./NotRead";
import type { QuestionsWaiting } from "../questions/useQuestionsWaiting";
import { Since } from "./Since";
import { useRead } from "./useRead";
import { useOpenQuestion, WaitsForYou, withAnswers } from "./WaitsForYou";
import "./home.css";

/** The first, and as many after it as are taken in at once. */
const nextShown = 8;
const wrongShown = 3;

export function Home({
  changes,
  waiting,
  onQuestion,
  designs,
  onDesign,
  onDesigns,
  onCodeRead,
  onRecord,
  onPlan,
  onFirstRecord,
  onSetup,
  onConnect,
}: {
  /** Another number whenever the plan or its code changed. */
  changes: number;
  /** The questions that wait for whoever is here. */
  waiting: QuestionsWaiting;
  /** Opens one in the plan; none is all of them. */
  onQuestion: (question: string) => void;
  /** What the last checks found in the designs. */
  designs: readonly DesignKnown[];
  onDesign: (design: DesignKnown) => void;
  onDesigns: (first: DesignKnown) => void;
  onCodeRead: (completedRevision?: number) => void;
  onRecord: (id: string) => void;
  onPlan: (view: string, filter?: ViewRequest["filter"], at?: ViewPart) => void;
  onFirstRecord: () => void;
  /** Present when the folder is not a Pymtheg project yet. */
  onSetup?: (() => void) | undefined;
  onConnect: () => void;
}) {
  const [again, setAgain] = useState(0);
  const round = changes + again;
  const overview = useRead<StudioOverview>("overview", round);
  const data = overview.value;
  // Asked for once it is known that there is a plan.
  const planned = data?.available || overview.error ? true : null;
  // Questions have their own place, above and in the plan.
  const planOf = (view: string, limit: number) =>
    planned &&
    `architecture/plan-list?view=${view}&withoutQuestions=1&offset=0&limit=${limit}`;
  const nextRead = useRead<PlanList>(planOf("next", nextShown), round);
  const wrong = useRead<PlanList>(planOf("attention", wrongShown), round);
  const question = useOpenQuestion(waiting);
  const next = withAnswers(nextRead, waiting);
  const first = next.value?.items[0];
  const record = useRead<{ data?: { acceptance?: unknown } }>(
    next.value && first
      ? `architecture/record?${new URLSearchParams({ revision: next.value.revision, id: first.id }).toString()}`
      : null,
    round,
  );
  const acceptance = record.value?.data?.acceptance;
  const reviews = useRead<{ gates: { accepted: number; targets: number }[] }>(
    data?.reviews ? "plan-versions/reviews" : null,
    round,
  );
  const retry = () => setAgain((n) => n + 1);
  const failed =
    overview.error || data?.errors.design || data?.errors.architecture;
  // Nothing is planned here yet; a question may wait all the same, from
  // another worktree.
  const begins =
    !data || data.available || failed ? null : data.emptyVersion ? (
      <EmptyVersion
        version={data.emptyVersion}
        onPlan={() => onPlan("versions", undefined, "form")}
      />
    ) : (
      <FirstSteps
        onSetup={onSetup}
        onConnect={onConnect}
        onImport={() => onPlan("documents")}
        onRecord={onFirstRecord}
      />
    );
  if (failed && data && !data.available)
    return (
      <section className="home-unread" aria-label="Home" tabIndex={-1}>
        <NotRead error={failed} rows={0} onRetry={retry} />
      </section>
    );
  return (
    <section className="home" aria-label="Home" tabIndex={-1}>
      {failed && <NotRead error={failed} rows={0} onRetry={retry} />}
      <div className="home-main">
        {waiting.list.value || waiting.list.error ? (
          <>
            <WaitsForYou
              waiting={waiting}
              open={question}
              onQuestion={onQuestion}
              onRecord={onRecord}
            />
            {begins ?? (
              <NextToBuild
                list={next}
                onQuestions={() => onPlan("next", { kind: "question" })}
                acceptance={
                  record.value
                    ? typeof acceptance === "string"
                      ? acceptance.trim()
                      : ""
                    : undefined
                }
                onOpen={onRecord}
                onAll={() => onPlan("next", { withoutQuestions: true })}
                noRecords={data?.records === false}
                onVersion={(inForm) =>
                  onPlan("versions", undefined, inForm ? "form" : undefined)
                }
                onDocuments={() => onPlan("documents")}
                onRetry={retry}
              />
            )}
          </>
        ) : (
          // What stands first is not known yet: what is drawn does not move.
          <div className="home-first-awaited">
            <NotRead error="" rows={5} onRetry={retry} />
          </div>
        )}
      </div>
      {!begins && (
        <div className="home-beside">
          <NeedsAttention
            list={wrong}
            designs={designs}
            onDesign={onDesign}
            onDesigns={onDesigns}
            openReviews={
              reviews.value?.gates.filter((g) => g.accepted < g.targets)
                .length ?? 0
            }
            reviewsError={reviews.error}
            onReviews={() => onPlan("versions", undefined, "reviews")}
            onCodeRead={onCodeRead}
            onOpen={onRecord}
            onAll={() => onPlan("attention", { withoutQuestions: true })}
            onWithoutCheck={() => onPlan("attention", { withoutCheck: true })}
            onRetry={retry}
          />
          {data?.history ? (
            <Since
              history={data.history}
              onOpen={onRecord}
              onHistory={() => onPlan("changes")}
            />
          ) : (
            <NotRead error={data?.errors.history} rows={3} onRetry={retry} />
          )}
        </div>
      )}
    </section>
  );
}
