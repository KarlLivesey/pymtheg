// SPDX-License-Identifier: MIT
// What is to become of another line of the plan: the plan of today is kept, or
// that one is taken. Who looked at it before, and why, is said in its place.
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { z } from "zod";
import type {
  acknowledgementPageSchema,
  Acknowledgement,
} from "../../../src/architecture/acknowledgements";
import type { TakenBack } from "../../../src/shared/plan-changes";
import { api, whyNot } from "../api";
import { BranchWithdrawals } from "../BranchWithdrawals";
import { moment } from "../home/moment";
import { useRead } from "../home/useRead";
import { SaveButton } from "../SaveButton";
import { Button } from "../ui/Button";
import { usePages } from "../ui/usePages";
import { takenSentence } from "./change-words";
import { backPath, TakeBack } from "./TakeBack";

export interface Branch {
  id: string;
  label: string;
  reviewed: boolean;
}
type Page = z.infer<typeof acknowledgementPageSchema>;
type Look = Page["items"][number];

export function BranchAnswers({
  ref,
  branch,
  isSame,
  comparedWith,
  waits,
  onChanged,
  onTaken,
}: {
  ref: RefObject<HTMLElement | null>;
  branch: Branch;
  /** It says what the plan of today says: there is nothing to take. */
  isSame: boolean;
  /** The version of the plan of today that what is different was read of: what
   * one has read is what one confirms. */
  comparedWith: string;
  /** Why neither can be done now. */
  waits: string | undefined;
  onChanged: () => Promise<unknown>;
  onTaken: () => void;
}) {
  const [round, setRound] = useState(0),
    // What one writes is of the page: it stays whatever is offered meanwhile.
    [words, setWords] = useState(noWords),
    [error, setError] = useState("");
  const pathAt = (offset: number) =>
    `architecture/review-history?${new URLSearchParams({ revision: branch.id, offset: String(offset) }).toString()}`;
  const read = useRead<Page>(pathAt(0), `${round} ${branch.reviewed}`),
    { pages, hasMore, isAwaited, readOn } = usePages(
      read.value,
      ({ nextOffset }) =>
        nextOffset === null ? undefined : pathAt(nextOffset),
    ),
    looks = pages.flatMap(({ items }) => items),
    // The ones that hold come first.
    standing = branch.reviewed ? looks.find(isOpen) : undefined,
    before = looks.filter((one) => one !== standing);
  const would = useRead<TakenBack>(backPath(branch.id), comparedWith);
  const send = (path: string, tip: string, said: Words) => {
    setError("");
    return api(path, {
      ...{ tip, active: comparedWith },
      ...(said.reviewer.trim() ? { reviewer: said.reviewer.trim() } : {}),
      ...(said.reason.trim() ? { reason: said.reason.trim() } : {}),
    })
      .then(() => {
        setWords(noWords);
        hasSent.current = true;
        return onChanged();
      })
      .then(() => setRound((n) => n + 1))
      .catch((reason: unknown) => setError(whyNot("Not saved", reason)));
  };
  // The button that was pressed is gone: one goes on where it is said by now
  // how it stands.
  const hasSent = useRef(false),
    stands = useRef<HTMLParagraphElement>(null),
    isKnown = branch.reviewed ? !!standing : !read.value?.items.some(isOpen);
  useEffect(() => {
    if (!hasSent.current || !isKnown) return;
    hasSent.current = false;
    if (document.activeElement === document.body)
      (stands.current ?? ref.current)?.focus({ preventScroll: true });
  }, [isKnown, branch.reviewed, ref]);
  const take = !isSame && (
    <TakeBack
      revision={branch.id}
      saved={undefined}
      branch={{ label: branch.label, comparedWith }}
      waits={waits}
      onDone={onTaken}
    />
  );
  const writing = { words, onWords: setWords, waits };
  return (
    <section
      ref={ref}
      className="branch-answers"
      aria-label="What to do with it"
      tabIndex={-1}
    >
      {branch.reviewed ? (
        <Kept
          key={standing?.id}
          ref={stands}
          look={standing}
          writing={writing}
          take={take}
          onWithdraw={(said) =>
            standing && send("architecture/withdraw-review", standing.id, said)
          }
        />
      ) : (
        <Choice
          isSame={isSame}
          would={would.value}
          writing={writing}
          take={take}
          onKeep={(said) => send("architecture/review-branch", branch.id, said)}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {read.error && (
        <p role="alert">
          Who looked at it before could not be read. {read.error}
        </p>
      )}
      {before.length > 0 && (
        <details>
          <summary>Who looked at it before</summary>
          <ul>
            {before.map((one) => (
              <li key={one.id}>
                <Before look={one} />
              </li>
            ))}
          </ul>
          {hasMore && (
            <Button aria-disabled={isAwaited} onClick={readOn}>
              {isAwaited ? "Reading…" : "Show older"}
            </Button>
          )}
        </details>
      )}
    </section>
  );
}

/** It holds: nobody has withdrawn it. */
const isOpen = ({ withdrawal }: Look) => !withdrawal;

interface Words {
  reviewer: string;
  reason: string;
}
const noWords: Words = { reviewer: "", reason: "" };
/** For the forms that ask who and why. */
interface Writing {
  words: Words;
  onWords: (words: Words) => void;
  waits: string | undefined;
}
/** One is chosen before anything is done, and then says what it takes. */
function Choice({
  isSame,
  would,
  writing,
  take,
  onKeep,
}: {
  /** Then all that is left is that somebody looked at it. */
  isSame: boolean;
  /** What taking that plan does; none while it is read. */
  would: TakenBack | null;
  writing: Writing;
  take: React.ReactNode;
  onKeep: (said: Words) => Promise<void>;
}) {
  const [chosen, setChosen] = useState<"keep" | "take">();
  const name = useId();
  const answer = (which: "keep" | "take", title: string, means: string) => (
    <label className="branch-answer">
      <input
        type="radio"
        name={name}
        checked={chosen === which}
        onChange={() => setChosen(which)}
      />
      <span>
        <strong>{title}</strong>
        <small>{means}</small>
      </span>
    </label>
  );
  return (
    <>
      {!isSame && (
        <fieldset>
          <legend>What to do with it</legend>
          {answer(
            "keep",
            "Keep the plan of today",
            "It stays as it is. This line stays to be opened, marked as looked at.",
          )}
          {answer(
            "take",
            "Take that plan",
            `${would ? `${takenSentence(would)} ` : ""}You can take it back.`,
          )}
        </fieldset>
      )}
      {(isSame || chosen === "keep") && (
        <Said
          who="Who looked at it (optional)"
          why="Why, for those who come later (optional)"
          does={isSame ? "Mark as looked at" : "Keep the plan of today"}
          {...writing}
          onSend={onKeep}
        />
      )}
      {chosen === "take" && take}
    </>
  );
}

function Said({
  who,
  why,
  does,
  words,
  onWords,
  waits,
  onSend,
}: Writing & {
  who: string;
  why: string;
  does: string;
  onSend: (said: Words) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="branch-said">
      <label>
        {who}
        <input
          value={words.reviewer}
          maxLength={200}
          onChange={(event) =>
            onWords({ ...words, reviewer: event.target.value })
          }
        />
      </label>
      <label>
        {why}
        <textarea
          value={words.reason}
          maxLength={4000}
          onChange={(event) =>
            onWords({ ...words, reason: event.target.value })
          }
        />
      </label>
      <SaveButton
        look="primary"
        disabled={busy}
        reason={waits}
        onClick={() => {
          setBusy(true);
          void onSend(words).finally(() => setBusy(false));
        }}
      >
        {does}
      </SaveButton>
    </div>
  );
}

/** Somebody looked at it. */
function Kept({
  ref,
  look,
  writing,
  take,
  onWithdraw,
}: {
  ref: RefObject<HTMLParagraphElement | null>;
  look: Look | undefined;
  writing: Writing;
  take: React.ReactNode;
  onWithdraw: (said: Words) => Promise<void> | undefined;
}) {
  const [isAsked, setAsked] = useState(false);
  return (
    <>
      <p ref={ref} tabIndex={-1}>
        {look ? lookedAt(look) : "Somebody looked at it."}
      </p>
      {isAsked ? (
        <Said
          who="Who withdraws it (optional)"
          why="Why, for those who come later (optional)"
          does="Withdraw it"
          {...writing}
          onSend={(said) => onWithdraw(said) ?? Promise.resolve()}
        />
      ) : (
        <div className="branch-ways">
          {look && !look.isTaken && (
            <Button onClick={() => setAsked(true)}>Withdraw that…</Button>
          )}
          {take}
        </div>
      )}
    </>
  );
}
/** "Robin looked at it on 28 December, 16:20: “We stay with one stall.”" What
 * was different then is not kept with it, so it is not said that the plan of
 * today was kept: perhaps there was nothing to choose. */
const lookedAt = ({ reviewer, created, reason, isTaken }: Look) =>
  isTaken
    ? `${reviewer || "Somebody"} took that plan${created ? ` ${moment(created)}` : ""}.`
    : `${reviewer || "Somebody"} looked at it${created ? ` ${moment(created)}` : ""}${reason ? `: “${reason}”` : "."}`;
const withdrawn = ({
  reviewer,
  reason,
}: NonNullable<Acknowledgement["withdrawal"]>) =>
  `${reviewer || "Somebody"} withdrew that${reason ? `: “${reason}”` : "."}`;

function Before({ look }: { look: Look }) {
  const { withdrawal, withdrawalCount = 1 } = look;
  return (
    <>
      <p>{lookedAt(look)}</p>
      {withdrawal &&
        (withdrawalCount > 1 ? (
          <BranchWithdrawals id={look.id} count={withdrawalCount} />
        ) : (
          <p>{withdrawn(withdrawal)}</p>
        ))}
    </>
  );
}
