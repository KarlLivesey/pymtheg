// SPDX-License-Identifier: MIT
// The open version at a glance: its roof, and beside what comes next all that
// stands between it and being finished, each leading to where it is.
import type { ReactNode } from "react";
import type { PlanList } from "../../../src/shared/plan-list";
import { writeAddress, type Address } from "../address";
import { versionName } from "../../../src/shared/project-sentence";
import type { Gate } from "../ReviewTargets";
import { usePanelRead } from "../usePanelRead";
import { usePhone } from "../useCompactArchitecture";
import { StateMark } from "../ui/StateMark";
import { shownState, waitsForYou, type ShownState } from "../ui/state";
import { Roof } from "./Roof";
import { countLooks, type IsYours } from "./slates";

const roofOf = "architecture/plan-list?view=next&withRoof=1&offset=0&limit=1";

/** The open version by its groups, read again with every read of the panel. */
export const useVersionRoof = (reads: number) =>
  usePanelRead<PlanList>(roofOf, reads);

export function VersionRoof({
  list,
  isYours,
  onOpenRecord,
  onOpenGroup,
}: {
  list: PlanList | undefined;
  isYours: IsYours;
  onOpenRecord: (item: string) => void;
  onOpenGroup: (group: string) => void;
}) {
  const isPhone = usePhone();
  if (!list?.roof || !list.version) return null;
  return (
    <Roof
      roof={list.roof}
      name={versionName(list.version)}
      isYours={isYours}
      isPhone={isPhone}
      onOpen={(id) => onOpenRecord(id.replace(/^plan:/, ""))}
      onGroup={onOpenGroup}
    />
  );
}

/** Nothing stands between: it says so. */
export function BeforeFinished({
  roof,
  isYours,
  reads,
  missingCode,
  isCodeStale,
  onReviews,
  onCode,
  onMissing,
}: {
  roof: ReturnType<typeof useVersionRoof>;
  isYours: IsYours;
  reads: number;
  /** Records whose linked code is gone. */
  missingCode: number;
  /** Files changed since the code was read. */
  isCodeStale: boolean;
  onReviews: () => void;
  /** To where it is read anew. */
  onCode: () => void;
  onMissing: () => void;
}) {
  const read = usePanelRead<{ gates: Gate[] }>("plan-versions/reviews", reads),
    reviews = read.last,
    list = roof.last;
  if (!list?.roof && !roof.error) return null;
  const counts = list?.roof?.counts ?? [];
  const { half, slipped } = countLooks(counts, isYours);
  const rows: ReactNode[] = [];
  const many = (n: number, one: string, more: string) =>
    n === 1 ? `1 record ${one}` : `${n.toLocaleString("en")} records ${more}`;
  // Questions of one's own, and what cannot be built before.
  const held = counts.filter((one) => one.waitsForAnswers?.some(isYours)),
    asked = new Set(
      held.flatMap(({ waitsForAnswers = [] }) =>
        waitsForAnswers.filter(isYours),
      ),
    ).size,
    behind = held.reduce(
      (n, { kind, count }) => n + (kind === "question" ? 0 : count),
      0,
    );
  if (asked)
    rows.push(
      <Row
        key="waits"
        state={waitsForYou}
        title={`${asked.toLocaleString("en")} ${asked === 1 ? "question waits" : "questions wait"} for you`}
        to={{ view: "plan", show: "questions" }}
      >
        {behind
          ? `${behind.toLocaleString("en")} ${behind === 1 ? "record" : "records"} behind ${asked === 1 ? "it" : "them"}`
          : "nothing else waits for that"}
      </Row>,
    );
  if (half)
    rows.push(
      <Row
        key="half"
        state={shownState("unverified")}
        title={many(half, "is not checked", "are not checked")}
        to={{ view: "plan", state: "unverified" }}
      >
        code is linked, and could not be compared
      </Row>,
    );
  if (slipped)
    rows.push(
      <Row
        key="slipped"
        state={shownState("changed")}
        title={many(slipped, "drifted", "drifted")}
        to={{ view: "plan", show: "attention" }}
      >
        the code changed after it was looked at
      </Row>,
    );
  if (missingCode)
    rows.push(
      <Row
        key="missing"
        state={shownState("missing")}
        title={many(missingCode, "lost its code", "lost their code")}
        onOpen={onMissing}
      >
        what was linked is no longer there
      </Row>,
    );
  // What is not known is said first: all else is said on that ground.
  if (isCodeStale || list?.builtUnknown)
    rows.unshift(
      <Row
        key="code"
        state={shownState("unverified")}
        title={
          list?.builtUnknown
            ? "The code was not read yet"
            : "The code changed since it was read"
        }
        onOpen={onCode}
      >
        {list?.builtUnknown
          ? "read it, and what is built is known"
          : "read it again, and this is as it is now"}
      </Row>,
    );
  if (roof.error)
    rows.push(
      <Row
        key="roof"
        state={shownState("unverified")}
        title="How the version stands could not be read"
        onOpen={roof.retry}
      >
        try again
      </Row>,
    );
  if (read.error)
    rows.push(
      <Row
        key="reviews"
        state={shownState("unverified")}
        title="Reviews could not be read"
        onOpen={read.retry}
      >
        try again
      </Row>,
    );
  for (const gate of reviews?.gates ?? [])
    if (gate.accepted < gate.targets)
      rows.push(
        <Row
          key={`gate ${gate.id}`}
          state={shownState("planned")}
          title={gate.title || gate.id}
          onOpen={onReviews}
        >
          {gate.accepted.toLocaleString("en")} of{" "}
          {gate.targets.toLocaleString("en")} accepted
        </Row>,
      );
  return (
    <section
      className="version-before"
      aria-labelledby="version-before-heading"
    >
      <h3 id="version-before-heading">Before it is finished</h3>
      {rows.length ? (
        <ul>{rows}</ul>
      ) : (
        <p className="muted">
          {/* What was read before a change says nothing of now. */}
          {!roof.data || !read.data
            ? "Reading how it stands…"
            : roof.data.version?.done === roof.data.version?.total
              ? "Nothing: it can be finished."
              : "Only what is still to build."}
        </p>
      )}
    </section>
  );
}

function Row({
  state,
  title,
  to,
  onOpen,
  children,
}: {
  state: ShownState;
  title: string;
  to?: Address;
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <li>
      <StateMark state={state}>{""}</StateMark>
      {to ? (
        <a
          href={writeAddress(to)}
          onClick={() =>
            // It goes on in what the line leads to, once that is there.
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                // Whoever has gone on to another field stays there.
                if (document.activeElement === document.body)
                  (
                    document.querySelector<HTMLElement>(
                      ".tools [data-filter]",
                    ) ?? document.querySelector("main")
                  )?.focus();
              }),
            )
          }
        >
          {title}
        </a>
      ) : (
        <button type="button" className="text-link opens" onClick={onOpen}>
          {title}
        </button>
      )}
      <small>{children}</small>
    </li>
  );
}
