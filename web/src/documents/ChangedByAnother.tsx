// SPDX-License-Identifier: MIT
// Somebody else changed the document that is written here: said in one place,
// between its path and its text.
import { ChangedLines } from "../plan/ChangedLines";
import { Button } from "../ui/Button";
import type { Theirs } from "./useTheirs";
import "./changed-by-another.css";

export function ChangedByAnother({
  theirs,
  error,
  isAsked,
  onMine,
  onTheirs,
  onAgain,
}: {
  /** None while it is read. */
  theirs: Theirs | null;
  error: string;
  /** Saving was refused for it: one has to choose. */
  isAsked: boolean;
  onMine: (theirs: Theirs) => void;
  onTheirs: (text: string, theirs: Theirs) => void;
  onAgain: () => void;
}) {
  if (!isAsked)
    return (
      theirs && (
        <p role="status" className="changed-by-another">
          {theirs.text === undefined
            ? "Somebody else removed this document. Saved, it is there again."
            : "Somebody else changed this document. You can go on; it is compared when you save."}
        </p>
      )
    );
  const text = theirs?.text;
  return (
    <section
      className="changed-by-another"
      role="alert"
      aria-label="Changed by somebody else"
    >
      <strong>
        {theirs && text === undefined
          ? "Somebody else removed this document."
          : "Somebody else changed this document."}
      </strong>
      {error && (
        <p>
          What was changed could not be read. {error}{" "}
          <Button bar onClick={onAgain}>
            Try again
          </Button>
        </p>
      )}
      {theirs && text !== undefined && (
        <ChangedLines was={theirs.was} now={text} />
      )}
      {theirs && (
        <div className="changed-by-another-ways">
          <Button bar look="primary" onClick={() => onMine(theirs)}>
            Go on with mine
          </Button>
          {text !== undefined && (
            <Button bar onClick={() => onTheirs(text, theirs)}>
              Take theirs
            </Button>
          )}
          <small>
            {text === undefined
              ? "Saved, it is there again."
              : "Whichever you take, History keeps theirs."}
          </small>
        </div>
      )}
    </section>
  );
}
