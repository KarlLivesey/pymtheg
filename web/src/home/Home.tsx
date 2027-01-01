// SPDX-License-Identifier: MIT
// Studio's first screen: how the project stands, what waits for whoever is
// here, what to build next, what is wrong and what happened. Each part is read
// by itself; one that cannot be read says why, and the others stay. What was
// read before stands until it is read again, also when one comes back.
import { LeftOutOnHome } from "../LeftOut";
import { useState } from "react";
import type { PlanList } from "../../../src/shared/plan-list";
import type { DesignKnown } from "../../../src/studio/protocol";
import type { PlanChangesRead } from "../../../src/studio/server-plan-changes";
import type { StudioOverview } from "../../../src/studio/overview-protocol";
import type { ViewPart, ViewRequest } from "../usePlaces";
import type { Address } from "../address";
import { counted } from "../app-helpers";
import { DayByDay } from "./DayByDay";
import { FirstSteps } from "./FirstSteps";
import { NeedsAttention } from "./NeedsAttention";
import { EmptyVersion, NextToBuild } from "./NextToBuild";
import { NotRead } from "./NotRead";
import { changedPath, PlanChanged } from "./PlanChanged";
import type { QuestionsWaiting } from "../questions/useQuestionsWaiting";
import type { Happened } from "../../../src/architecture/happened";
import { periodOf, periodsOf, useToday } from "./periods";
import { Standing } from "./Standing";
import { linesShown, WhatHappened } from "./WhatHappened";
import { usePhone } from "../useCompactArchitecture";
import { builtLast, useElsewhere } from "../plan/useElsewhere";
import { orBefore, useKeptRead } from "./useRead";
import { useOpenQuestion, WaitsForYou, withAnswers } from "./WaitsForYou";
import "./home.css";
import { Awaited, FromBefore } from "../ui/Awaited";

/** The first, and as many after it as are taken in at once; fewer below a
 * question. */
const nextShown = 6;
const nextBelow = 4;
const wrongShown = 3;

export function Home({
  address,
  onAddress,
  changes,
  waiting: asked,
  onQuestion,
  designs,
  cleanDesigns,
  onDesign,
  onDesigns,
  onCodeRead,
  onRecord,
  onPlan,
  onFirstRecord,
  isSetUp,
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
  /** Whether the folder is a Pymtheg project; undefined while that is not
   * known, as where Studio cannot open it. */
  isSetUp: boolean | undefined;
  onSetup: () => void;
  onConnect: () => void;
}) {
  const [again, setAgain] = useState(0);
  const list = orBefore(asked.list),
    waiting = { ...asked, list, count: list.value?.waitsForYou ?? 0 };
  const round = changes + again;
  const overview = useKeptRead<StudioOverview>("overview", round);
  const data = overview.value;
  // Asked for once it is known that there is a plan.
  const planned = data?.available || overview.error ? true : null;
  // Questions have their own place, above and in the plan.
  const planOf = (view: string, limit: number) =>
    planned &&
    `architecture/plan-list?view=${view}&withoutQuestions=1&offset=0&limit=${limit}`;
  const nextRead = useKeptRead<PlanList>(
    planned && `${planOf("next", nextShown)}&withRoof=1`,
    round,
  );
  const wrong = useKeptRead<PlanList>(
    planned && `${planOf("attention", wrongShown)}&withCauses=1`,
    round,
  );
  const elsewhere = useElsewhere(
    round + waiting.round,
    !!(nextRead.value && (wrong.value || wrong.error)),
  );
  const question = useOpenQuestion(waiting);
  const isPhone = usePhone(),
    feedback =
      waiting.list.value?.yours?.filter((one) => one.isFeedback).length ?? 0;
  const isDays = address.show === "days";
  const week = periodOf(periodsOf(useToday(), null), "week");
  const happened = useKeptRead<Happened>(
    planned && !isDays
      ? `happened?lines=${linesShown}&bounds=${week.bounds.join()}`
      : null,
    // Also when the questions are: another worktree can have answered one.
    round + waiting.round,
    "happened",
  );
  // It comes last: Home does not wait for it.
  const planChanged = useKeptRead<PlanChangesRead>(
    !isDays && (happened.value || happened.error) ? changedPath(week) : null,
    round,
    "plan-changes",
  );
  const yours = new Set(waiting.list.value?.yours?.map((one) => one.question));
  const most = question.id ? nextBelow : nextShown;
  const next = withAnswers(
    nextRead.value
      ? { ...nextRead, value: builtLast(nextRead.value, elsewhere, most) }
      : nextRead,
    waiting,
  );
  const first = next.value?.items[0];
  const record = useKeptRead<{ data?: { acceptance?: unknown } }>(
    next.value && first
      ? `architecture/record?${new URLSearchParams({ revision: next.value.revision, id: first.id }).toString()}`
      : null,
    round,
  );
  const acceptance = record.value?.data?.acceptance;
  const reviews = useKeptRead<{
    gates: { accepted: number; targets: number }[];
  }>(data?.reviews ? "plan-versions/reviews" : null, round);
  const isFirstKnown = !!(
    (data || overview.error) &&
    (waiting.list.value || waiting.list.error)
  );
  // What stands on top is there before what is below it: nothing moves.
  const isTopKnown = !!(nextRead.value || nextRead.error);
  const retry = () => {
    setAgain((n) => n + 1);
    if (asked.list.error) asked.readAgain();
  };
  const notAgain = [
    ...[overview, list, nextRead, wrong, happened, record, reviews],
    planChanged,
  ]
    .map((read) => read.notAgain)
    .find(Boolean);
  const failed =
    overview.error || data?.errors.design || data?.errors.architecture;
  // Nothing is planned here yet; a question may wait all the same, from
  // another worktree.
  const begins =
    !data || data.available || failed ? null : data.emptyVersion ? (
      <EmptyVersion version={data.emptyVersion} onRecord={onFirstRecord} />
    ) : (
      <FirstSteps
        isSetUp={isSetUp}
        onSetup={onSetup}
        onConnect={onConnect}
        onImport={() => onPlan("documents")}
        onRecord={onFirstRecord}
      />
    );
  /** Nothing can be said of the plan: once for all that would stand here. */
  const isUnread =
    !!(failed && data && !data.available) ||
    !!(overview.error && nextRead.error && !isDays);
  const isKnown = isDays
    ? !!(data || overview.error)
    : isFirstKnown && (isTopKnown || !!begins);
  if (isUnread || !isKnown)
    return (
      <section className="home-unread" aria-label="Home" tabIndex={-1}>
        <Awaited
          what="how the project stands"
          rows={8}
          error={isUnread ? failed || nextRead.error : ""}
          onRetry={retry}
        />
        {isUnread && list.value && (
          <WaitsForYou
            waiting={waiting}
            open={question}
            onQuestion={onQuestion}
            onRecord={onRecord}
          />
        )}
      </section>
    );
  if (isDays && !begins)
    return (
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
    );
  const old = notAgain && (
    <FromBefore
      what="how the project stands"
      error={notAgain}
      onRetry={retry}
    />
  );
  return (
    <section className="home" aria-label="Home" tabIndex={-1}>
      {!begins && (
        <div className="home-top">
          {old}
          {failed && <NotRead error={failed} rows={0} onRetry={retry} />}
          <Standing
            list={nextRead.value}
            waits={
              waiting.list.value
                ? {
                    questions: waiting.count - feedback,
                    feedback,
                    ...(waiting.list.value.unreadable?.length ||
                    waiting.list.value.unread?.length
                      ? { isPartly: true }
                      : {}),
                  }
                : undefined
            }
            isYours={(one) => yours.has(one)}
            isPhone={isPhone}
            onOpen={onRecord}
            onGroup={(group) => onPlan("all", { group })}
          />
        </div>
      )}
      <div className="home-main">
        {begins && <LeftOutOnHome />}
        {begins && old}
        <WaitsForYou
          waiting={waiting}
          open={question}
          onQuestion={onQuestion}
          onRecord={onRecord}
        />
        {begins ?? (
          <NextToBuild
            list={next}
            elsewhere={elsewhere}
            most={most}
            onQuestions={() => onPlan("next", { kind: "question" })}
            acceptance={typeof acceptance === "string" ? acceptance.trim() : ""}
            unsaid={wrong.value?.withoutCheck ?? 0}
            onWithoutCheck={() => onPlan("attention", { withoutCheck: true })}
            onOpen={onRecord}
            onAll={() => onPlan("next", { withoutQuestions: true })}
            noRecords={data?.records === false}
            isYours={(one) => yours.has(one)}
            onVersion={() => onPlan("versions", undefined, "form")}
            onDocuments={() => onPlan("documents")}
            onNew={onFirstRecord}
            onRetry={retry}
          />
        )}
      </div>
      {!begins && (
        <div className="home-beside">
          {/* What is wrong comes first, where something is. */}
          <LeftOutOnHome />
          {(wrong.value || wrong.error) && (
            <>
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
                onRetry={retry}
              />
              {!designs.length && cleanDesigns > 0 && (
                <p className="home-quiet">
                  {counted(
                    cleanDesigns,
                    "design passes its",
                    "designs pass their",
                  )}{" "}
                  last check.
                </p>
              )}
              <WhatHappened
                read={happened}
                period={week}
                you={waiting.list.value?.readAs ?? null}
                onRecord={onRecord}
                onQuestion={onQuestion}
                onDays={onAddress}
                onRetry={retry}
              />
              <PlanChanged period={week} read={planChanged} />
            </>
          )}
        </div>
      )}
    </section>
  );
}
