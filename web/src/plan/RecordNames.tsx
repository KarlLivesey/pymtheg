// SPDX-License-Identifier: MIT
// Records that stand beside something else, a line for each: by name, with the
// sign of how it stands, which is read out with it.
import type { PlanSlate } from "../../../src/shared/plan-list";
import { RecordLink } from "../home/RecordLink";
import { StateMark } from "../ui/StateMark";
import { drifted, shownItemState, waitsForYou } from "../ui/state";
import type { IsYours } from "./slates";

export const recordNames = (
  slates: readonly PlanSlate[],
  isYours: IsYours,
  onOpen: (record: string) => void,
) =>
  slates.map(({ id, title, state, kind, drift, waitsForAnswers }) => {
    const own = shownItemState(state, kind),
      shown = waitsForAnswers?.some(isYours)
        ? waitsForYou
        : drift
          ? drifted(own)
          : own;
    return (
      <li key={id}>
        <StateMark state={shown}>
          <RecordLink
            id={id}
            className="record-name"
            onOpen={onOpen}
            label={`${title}, ${shown.word}`}
          >
            {title}
          </RecordLink>
        </StateMark>
      </li>
    );
  });
