// SPDX-License-Identifier: MIT
// The views of the plan, the same row in all of them. Documents is a place
// of its own and has none. They say where one is, so they stand in the first row,
// beside the name; what one asks of the list stands above that (PlanTools).
// History is reached by the menu, and on a phone, where a row has room for these
// four, its heading alone says where one is.
import { usePhone } from "./useCompactArchitecture";
import { Slot } from "./Slots";
import { Segmented } from "./ui/Segmented";

const views = [
  ["records", "List"],
  ["map", "Map"],
  ["versions", "Versions"],
  ["questions", "Talk"],
] as const;

export function PlanViews({
  current,
  waits,
  onChoose,
}: {
  current: string;
  /** How many questions wait for whoever is here. */
  waits: number;
  onChoose: (view: string) => void;
}) {
  const phone = usePhone();
  if (current === "documents") return null;
  return (
    <Slot name="where">
      <Segmented
        label="Views of the plan"
        options={[
          ...views.map(
            ([id, title]) =>
              [id, title, id === "questions" ? waits : 0] as const,
          ),
          ...(current === "changes" && !phone
            ? [["changes", "History"] as const]
            : []),
        ]}
        value={current}
        onChange={onChoose}
      />
    </Slot>
  );
}
