// SPDX-License-Identifier: MIT
// The guide: what each of the five places is for, and what a slate says.
import { places, type Place } from "./address";
import { placeNames, signs } from "./Rail";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { StateMark } from "./ui/StateMark";
import { shownState, waitsForYou, type ShownState } from "./ui/state";
import { usePhone } from "./useCompactArchitecture";
import "./guide-dialog.css";

const isFor: Record<Place, string> = {
  home: "What to build next, what waits for you, and what changed.",
  plan: "What the software shall do, one record for each thing. You and your agent write it.",
  documents: "The texts it comes from. Their headings can become records.",
  designs: "One hard decision worked out and checked before it is code.",
  code: "What the code does today, and which record it was built for.",
};
const slates = [
  [shownState("planned")],
  [shownState("undecided"), "to decide: a choice that nobody took yet"],
  [shownState("built")],
  [waitsForYou],
  [shownState("changed"), "drifted: its code changed since"],
] satisfies [ShownState, string?][];

export function GuideDialog({
  onKeys,
  onClose,
}: {
  onKeys: () => void;
  onClose: () => void;
}) {
  // Which has none.
  const onPhone = usePhone();
  return (
    <Dialog
      title="How Studio works"
      light
      closeLabel="Close guide"
      onClose={onClose}
      actions={
        <Button look="primary" onClick={onClose}>
          Got it
        </Button>
      }
    >
      <dl className="guide-places">
        {places.map((place) => (
          <div key={place}>
            {signs[place]}
            <dt>{placeNames[place]}</dt>
            <dd>{isFor[place]}</dd>
          </div>
        ))}
      </dl>
      <h3>A slate says how far a record is</h3>
      <ul className="guide-slates">
        {slates.map(([state, words = state.word]) => (
          <li key={words}>
            <StateMark state={state}>{words}</StateMark>
          </li>
        ))}
      </ul>
      {!onPhone && (
        <button type="button" className="text-link" onClick={onKeys}>
          All keys
        </button>
      )}
    </Dialog>
  );
}
