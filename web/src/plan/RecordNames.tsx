// SPDX-License-Identifier: MIT
// Records that stand beside something else, a line for each: by name, with the
// sign of how it stands, which is read out with it.
import type { PlanSlate } from "../../../src/shared/plan-list";
import { RecordLink } from "../home/RecordLink";
import { StateMark } from "../ui/StateMark";
import { howItStands } from "../ui/state";
import type { IsYours } from "./slates";

export const recordNames = (
  slates: readonly PlanSlate[],
  isYours: IsYours,
  onOpen: (record: string) => void,
) =>
  slates.map((slate) => {
    const { id, title } = slate,
      shown = howItStands(slate, isYours);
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
