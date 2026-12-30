// SPDX-License-Identifier: MIT
// Takes the plan back to the version that is shown: it says first what would
// be different, and whose changes those are. It is a save like any other.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { TakenBack } from "../../../src/shared/plan-changes";
import { capital, few } from "../../../src/shared/project-sentence";
import { writeAddress } from "../address";
import { api } from "../api";
import { moment } from "../home/moment";
import { useRead } from "../home/useRead";
import { SaveButton } from "../SaveButton";
import { Button } from "../ui/Button";

interface Asked {
  /** The version it goes back to, and when that was saved. */
  revision: string;
  saved: string | undefined;
  /** The plan did not come from it: its review says what is different. */
  isBranch: boolean;
  onDone: () => void;
}
export function TakeBack(asked: Asked) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Take the plan back…</Button>
      {isOpen && <Preview {...asked} onClose={() => setOpen(false)} />}
    </>
  );
}

function Preview({
  revision,
  saved,
  isBranch,
  onDone,
  onClose,
}: Asked & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null),
    title = useId();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  const read = useRead<TakenBack>(
    `plan-changes/back?${new URLSearchParams({ to: revision }).toString()}`,
    0,
  );
  const found = read.value,
    close = () => dialog.current?.close();
  const take = ({ active }: TakenBack) => {
    setBusy(true);
    setError("");
    api("architecture/restore", { revision, expected: active })
      .then(onDone)
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason));
        setBusy(false);
      });
  };
  return (
    <dialog
      ref={dialog}
      className="modal take-back"
      aria-labelledby={title}
      onClose={onClose}
    >
      {found?.inUse.length ? (
        // What it would do need not be read where it cannot be done.
        <>
          <h2 id={title}>The plan cannot go back to this yet</h2>
          <p>{inTheWay(found.inUse.length)}</p>
          <Named
            all={found.inUse}
            count={found.inUse.length}
            nameOf={({ id, title: name }) => (
              <a
                className="text-link"
                href={writeAddress({ view: "plan", record: `plan:${id}` })}
              >
                {name}
              </a>
            )}
          />
          <div className="modal-actions">
            <Button autoFocus onClick={close}>
              Close
            </Button>
          </div>
        </>
      ) : (
        <>
          <h2 id={title}>
            Take the plan back to {saved ? moment(saved) : "this version"}?
          </h2>
          {found ? (
            <>
              <p>
                {isBranch
                  ? "The plan would be as it is in this branch. What is different there is said in its review, on the page behind this."
                  : backSentence(found)}
              </p>
              {found.others > 0 && (
                <>
                  <p>
                    {capital(few(found.others, "of them has", "of them have"))}{" "}
                    been changed by others since:
                  </p>
                  <Named all={found.first} count={found.others} />
                </>
              )}
              <p>
                The documents go back as well. Versions and what is linked to
                code stay as they are. It is saved as a change of its own, so
                you can take that back in the same way.
              </p>
            </>
          ) : (
            <p role={read.error ? "alert" : "status"}>
              {read.error
                ? `What would be different could not be read: ${read.error}`
                : "Looking what would be different…"}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="modal-actions">
            <Button autoFocus onClick={close}>
              Leave it as it is
            </Button>
            <SaveButton
              type="button"
              disabled={busy || !found}
              onClick={() => found && take(found)}
            >
              Take the plan back
            </SaveButton>
          </div>
        </>
      )}
    </dialog>
  );
}

const inTheWay = (n: number) => {
  const [these, them] =
    n === 1 ? ["This record", "it"] : ["These records", "them"];
  return `${these} would be gone, and the open version still plans ${them}, or code is linked to ${them}. Drop ${them} from the version, or take off the link, first:`;
};

interface One {
  id: string;
  title: string;
}
/** The first of them; the others are a press away. */
function Named({
  all,
  count,
  nameOf = ({ title }) => title,
}: {
  all: readonly One[];
  /** There can be more than are named. */
  count: number;
  nameOf?: (one: One) => ReactNode;
}) {
  const lines = all.map((one) => <li key={one.id}>{nameOf(one)}</li>);
  return (
    <>
      <ul>{lines.slice(0, named)}</ul>
      {count > named && (
        <details>
          <summary>and {few(count - named, "more", "more")}</summary>
          <ul>
            {lines.slice(named)}
            {count > all.length && (
              <li>and {(count - all.length).toLocaleString("en")} others</li>
            )}
          </ul>
        </details>
      )}
    </>
  );
}
const named = 5;

/** "Four records will be as they were, two will be gone and one comes back." */
export function backSentence({ counts, isPartly }: TakenBack): string {
  const known = knownSentence(counts);
  if (!isPartly) return known ?? "No record will be different.";
  return known
    ? `${known} More can be different: not all that changed since is known.`
    : "Which records will be different is not known.";
}
function knownSentence(counts: TakenBack["counts"]): string | undefined {
  const all = counts.changed + counts.new + counts.gone;
  if (counts.isMore)
    return `More than ${all.toLocaleString("en")} records will be different.`;
  if (!all) return undefined;
  const parts = (
    [
      [counts.changed, "will be as it was", "will be as they were"],
      [counts.new, "will be gone", "will be gone"],
      [counts.gone, "comes back", "come back"],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, one, more], i) =>
      i ? few(n, one, more) : few(n, `record ${one}`, `records ${more}`),
    );
  const last = parts.pop()!;
  return `${capital(parts.length ? `${parts.join(", ")} and ${last}` : last)}.`;
}
