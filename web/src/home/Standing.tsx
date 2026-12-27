// SPDX-License-Identifier: MIT
// How the project stands, at the top of Home: two sentences, and the open
// version as a roof below them.
import type { PlanList } from "../../../src/shared/plan-list";
import { Roof } from "../plan/Roof";
import { lookOf, type IsYours } from "../plan/slates";
import {
  sentencesOf,
  versionName,
  type Standing as Facts,
} from "../../../src/shared/project-sentence";
import "./standing.css";

export function Standing({
  list,
  isAwaited,
  waits,
  isYours,
  isPhone,
  onOpen,
  onGroup,
}: {
  /** None where it could not be read; what waits is known all the same. */
  list: PlanList | null;
  /** Not all it says is read yet: only its place is there. */
  isAwaited: boolean;
  waits: Facts["waits"] | undefined;
  isYours: IsYours;
  isPhone: boolean;
  onOpen: (record: string) => void;
  onGroup: (group: string) => void;
}) {
  if (isAwaited)
    return (
      <div className="standing standing-awaited" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    );
  if (!list) return null;
  const { version, roof } = list,
    name = version ? versionName(version) : "";
  const held = roof && heldBy(roof, isYours);
  return (
    <div className="standing">
      <h2>
        {sentencesOf({
          ...(version
            ? {
                version: {
                  name,
                  isOpen: version.open,
                  total: version.total,
                  done: version.done,
                  ...((list.noCode || list.unread) && version.unchecked
                    ? { code: "not-read" as const }
                    : {}),
                },
              }
            : {}),
          ...(waits ? { waits } : {}),
          ...(held ? { held } : {}),
        }).map((sentence, i) => (
          <span key={i}>{sentence} </span>
        ))}
      </h2>
      {roof && (
        <Roof
          roof={roof}
          name={name}
          isYours={isYours}
          isPhone={isPhone}
          onOpen={onOpen}
          onGroup={onGroup}
        />
      )}
    </div>
  );
}

/** The records that wait for an answer of whoever looks, and their group if
 * it is one. */
function heldBy(
  { counts, courses }: NonNullable<PlanList["roof"]>,
  isYours: IsYours,
): Facts["held"] {
  const held = (of: typeof counts) =>
    of.filter(
      (one) => one.kind !== "question" && lookOf(one, isYours).look === "waits",
    );
  const sum = (of: typeof counts) =>
    held(of).reduce((n, { count }) => n + count, 0);
  const records = sum(counts);
  if (!records) return undefined;
  const group = courses.find((one) => sum(one.counts) === records)?.name;
  return {
    ...(group ? { group } : {}),
    records,
    answers: new Set(
      held(counts).flatMap(
        ({ waitsForAnswers }) => waitsForAnswers?.filter(isYours) ?? [],
      ),
    ).size,
  };
}
