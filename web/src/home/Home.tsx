// SPDX-License-Identifier: MIT
// Studio's first screen: what to build next, what is wrong, and what changed
// since one was last here. Each part is read by itself and stands when it is
// there; one that cannot be read says why, and the others stay.
import { useState } from "react";
import type { PlanList } from "../../../src/shared/plan-list";
import type { DesignKnown } from "../../../src/studio/protocol";
import type { StudioOverview } from "../../../src/studio/overview-protocol";
import type { ViewPart, ViewRequest } from "../usePlaces";
import type { Address } from "../address";
import { DayByDay } from "./DayByDay";
import { FirstSteps } from "./FirstSteps";
import { NeedsAttention } from "./NeedsAttention";
import { EmptyVersion, NextToBuild } from "./NextToBuild";
import { NotRead } from "./NotRead";
import type { QuestionsWaiting } from "../questions/useQuestionsWaiting";
import type { Happened } from "../../../src/architecture/happened";
import { sentenceOf } from "./happened-words";
import { HappenedNow } from "./HappenedNow";
import { periodOf, periodsOf, useToday, type PeriodId } from "./periods";
import { WhatHappened } from "./WhatHappened";
import { usePhone } from "../useCompactArchitecture";
import { useRead } from "./useRead";
import { useOpenQuestion, WaitsForYou, withAnswers } from "./WaitsForYou";
import "./home.css";

/** The first, and as many after it as are taken in at once. */
const nextShown = 8;
const wrongShown = 3;

export function Home({
  address,
  onAddress,
  changes,
  waiting,
  onQuestion,
  designs,
  cleanDesigns,
  onDesign,
  onDesigns,
  onCodeRead,
  onRecord,
  onPlan,
  onFirstRecord,
  onSetup,
  onConnect,
}: {
  /** Home itself, or the days behind it. */
  address: Address;
  onAddress: (address: Address) => void;
  /** Another number whenever the plan or its code changed. */
  changes: number;
  /** The questions that wait for whoever is here. */
  waiting: QuestionsWaiting;
  /** Opens one in the plan; none is all of them. */
  onQuestion: (question: string) => void;
  /** What the last checks found in the designs. */
  designs: readonly DesignKnown[];
  /** How many of them the last checks found nothing in. */
  cleanDesigns: number;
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
  const isPhone = usePhone(),
    feedback =
      waiting.list.value?.yours?.filter((one) => one.isFeedback).length ?? 0;
  const isDays = address.show === "days";
  const today = useToday();
  const periods = periodsOf(today, data?.history?.since ?? null);
  const [chosen, setPeriod] = useState<PeriodId>();
  // Coming back, one is told what happened since; else the last days.
  const period = periodOf(periods, chosen);
  const happened = useRead<Happened>(
    planned && !isDays
      ? `happened?lines=6&bounds=${period.bounds.join()}`
      : null,
    // Also when the questions are: another worktree can have answered one.
    round + waiting.round,
    "happened",
  );
  // Until those of another time are read, what stands there is of the one
  // before, and says so.
  const told =
    periods.find(({ bounds }) => bounds[0] === happened.value?.since) ?? period;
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
  const isFirstKnown = !!(
    (data || overview.error) &&
    (waiting.list.value || waiting.list.error)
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
  if (isDays && !begins)
    return data || overview.error ? (
      <DayByDay
        address={address}
        since={data?.history?.since ?? null}
        round={round + waiting.round}
        you={waiting.list.value?.readAs ?? null}
        onAddress={onAddress}
        onHome={() => onAddress({ view: "home" })}
        onRecord={onRecord}
        onQuestion={onQuestion}
      />
    ) : null;
  return (
    <section className="home" aria-label="Home" tabIndex={-1}>
      {!begins && (
        <div className="home-top">
          {failed && <NotRead error={failed} rows={0} onRetry={retry} />}
          <HappenedNow
            sentence={sentenceOf(nextRead.value, happened.value, told, {
              questions: waiting.count - feedback,
              feedback,
              isShort: isPhone,
            })}
            isAwaited={
              !isFirstKnown ||
              !(nextRead.value || nextRead.error) ||
              !(happened.value || happened.error)
            }
            found={happened.value}
            cleanDesigns={designs.length ? 0 : cleanDesigns}
          />
        </div>
      )}
      <div className="home-main">
        {isFirstKnown ? (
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
          {/* What is wrong comes first, and waits for nothing else. */}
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
          <WhatHappened
            read={happened}
            periods={periods}
            period={period}
            told={told}
            onPeriod={setPeriod}
            you={waiting.list.value?.readAs ?? null}
            onRecord={onRecord}
            onQuestion={onQuestion}
            onDays={onAddress}
            onHistory={() => onPlan("changes")}
            onRetry={retry}
          />
        </div>
      )}
    </section>
  );
}
