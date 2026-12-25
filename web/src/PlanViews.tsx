// SPDX-License-Identifier: MIT
// The views of the plan, the same row in all of them. Documents is a place
// of its own and has none; History is reached by the menu.
import { Slot } from "./Slots";
import { Segmented } from "./ui/Segmented";

const views = [
  ["records", "List"],
  ["map", "Map"],
  ["versions", "Versions"],
  ["work", "Needs attention"],
] as const;

export function PlanViews({
  current,
  onChoose,
}: {
  current: string;
  onChoose: (view: string) => void;
}) {
  if (current === "documents") return null;
  return (
    <Slot name="views">
      <Segmented
        label="Views of the plan"
        options={
          current === "changes" ? [...views, ["changes", "History"]] : views
        }
        value={current}
        onChange={onChoose}
      />
    </Slot>
  );
}
