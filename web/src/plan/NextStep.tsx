// SPDX-License-Identifier: MIT
// The first line of a record: the one thing to do next with it, as the
// server found it, with what to press for that.
import { Fragment, type ReactNode } from "react";
import type { RecordInVersion } from "../../../src/shared/plan-list";
import type { NamedRecord, RecordNext } from "../../../src/shared/record-next";
import { writeAddress } from "../address";
import { useSavingWaits } from "../SaveButton";
import { AnsweredRecord } from "../questions/AnsweredRecord";
import { Button } from "../ui/Button";
import { Named } from "./Named";

/** Something is not as the plan has it: the sentence wears that colour, and
 * nothing below it has to. */
const wrong: ReadonlySet<RecordNext["do"]> = new Set([
  "check-code",
  "relink",
  "tell-apart",
  "look-at-code",
  "moved-code",
  "still-fits",
  "differs",
  "look-at-connections",
]);

export function NextStep({
  next,
  stands: { waitsFor, waits, answered },
  kind,
  title,
  you,
  accept,
  isAccepting,
  blocked,
  inspect,
  goTo,
  pressAt,
  faults,
  isTakenOff,
}: {
  next: RecordNext;
  stands: RecordInVersion;
  kind: string;
  title: string;
  /** Whoever looks, by name. */
  you: string | null;
  /** Keeps it as accepted. */
  accept: () => void;
  isAccepting: boolean;
  /** Why nothing can be kept on this page now. */
  blocked: string | undefined;
  inspect: (id: string) => Promise<void>;
  /** Leads to a part further down. */
  goTo: (what: string, or?: string) => void;
  /** Presses a button further down, or leads to `or`. */
  pressAt: (button: string, or: string) => void;
  /** What stands under "What needs attention". */
  faults: number;
  /** Whether the connection with it was just taken off here: a line that tells
   * of it keeps its place alone, for what is on its way. */
  isTakenOff: (target: string) => boolean;
}) {
  const savingWaits = useSavingWaits();
  const press = (words: string, onPress: () => void, off = false) => (
    <button
      type="button"
      className="text-link"
      aria-disabled={off}
      onClick={() => {
        if (!off) onPress();
      }}
    >
      {words}
    </button>
  );
  /** What saves is no press while nothing can be saved: that is said above
   * everything. */
  const saves = (words: string, onPress: () => void) =>
    savingWaits ? words : press(words, onPress, !!blocked);
  /** As its pencil does; or, open already, leads there. */
  const reword = () =>
    pressAt(
      '[data-field="title"] [aria-label="Change title"]',
      '[data-field="title"] textarea',
    );
  const heading = "#record-code-links";
  const toCode = (words: string, link: string) =>
    press(words, () => goTo(`[data-link="${CSS.escape(link)}"]`, heading));
  const toLink = (words: string) =>
    press(words, () => goTo("[data-more-code]", heading));
  /** Asks at the link itself. */
  const toRemove = (link: string) =>
    saves("remove the link", () =>
      pressAt(
        `[data-remove-link="${CSS.escape(link)}"][aria-expanded="false"]`,
        `[data-link="${CSS.escape(link)}"]`,
      ),
    );
  const toFaults = (words: string) =>
    press(words, () => goTo("[aria-label='What needs attention'] h3"));
  const many = (more: number) => (more > 0 ? ` and ${more} more` : "");
  const records = (rows: readonly NamedRecord[], more: number) => (
    <>
      {rows.map((other, i) => (
        <Fragment key={other.id}>
          {i > 0 && ", "}
          <button
            type="button"
            className="text-link"
            onClick={() => void inspect(other.id)}
          >
            <Named id={other.id} record={other} />
          </button>
        </Fragment>
      ))}
      {more > 0 && ` and ${more} more`}
    </>
  );
  const because = (reason: string | undefined) =>
    reason ? `. Somebody wrote: “${reason}”` : ".";
  const guard = () =>
    pressAt(
      '[data-field="detail"] :is([aria-label="Change what it is"], .invite)',
      '[data-field="detail"] textarea',
    );
  function said(): ReactNode {
    switch (next.do) {
      case "nothing":
        switch (next.why) {
          case "done":
            return faults ? (
              <>It is done, but {toFaults("something needs attention")}.</>
            ) : null;
          case "superseded":
            return "Nothing to do: it has been replaced.";
          case "dropped":
            return `Nothing to do: dropped from ${next.version ?? "the plan"}${because(next.reason)}`;
          case "carried":
            return `Nothing to do in ${next.version ?? "this version"}: a later one has it${because(next.reason)}`;
          case "left-out":
            return `Nothing to do: left out of ${next.version ?? "the plan"}${because(next.reason)}`;
        }
        break;
      case "wait":
        return <>Waits for {records(waitsFor, waits - waitsFor.length)}.</>;
      case "read-code":
        return (
          <>
            Its code has not been read yet, so nothing is known of {next.code}
            {many(next.more)}.{" "}
            {press("Read the code", () => pressAt("[data-read-code]", heading))}
          </>
        );
      case "check-code":
        return (
          <>
            {next.code}
            {many(next.more)} cannot be checked: {toCode("see why", next.link)}.
          </>
        );
      case "relink":
        return next.more ? (
          <>
            {next.code}
            {many(next.more)} are not found where they were:{" "}
            {toLink("link what took their place")}, or{" "}
            {toCode("remove the links", next.link)}.
          </>
        ) : (
          <>
            {next.code} is not found where it was:{" "}
            {toLink("link what took its place")}, or {toRemove(next.link)}.
          </>
        );
      case "tell-apart":
        return (
          <>
            Which {next.code} was linked can no longer be told
            {next.more > 0 && `, nor for ${next.more} more`}:{" "}
            {toLink("link the right one")}, or {toRemove(next.link)}.
          </>
        );
      case "look-at-code":
        return (
          <>
            {next.code}
            {many(next.more)} changed:{" "}
            {toCode(next.more ? "look at them" : "look at it", next.link)}, and
            say whether {next.more ? "they still fit" : "it still fits"}.
          </>
        );
      case "moved-code": {
        const fits = (words: string) =>
          saves(words, () =>
            goTo(`[data-still-fits="${CSS.escape(next.link)}"]`, heading),
          );
        return next.more ? (
          <>
            {next.code}
            {many(next.more)} moved, with the same text:{" "}
            {fits("say that they still fit")}.
          </>
        ) : (
          <>
            {next.code} moved to {next.to}, its text is the same:{" "}
            {fits("say that it still fits")}.
          </>
        );
      }
      case "still-fits":
        return (
          <>
            This record changed since {next.code}
            {many(next.more)} {next.more ? "were" : "was"} looked at:{" "}
            {toCode(
              `say whether ${next.more ? "they still fit" : "it still fits"}`,
              next.link,
            )}
            .
          </>
        );
      case "decide":
        return next.again ? (
          <>
            Its wording changed since it was accepted:{" "}
            {saves("accept it again", accept)}, or {saves("change it", reword)}.
          </>
        ) : (
          <>
            To decide: {saves("accept it", accept)}, or{" "}
            {saves("change it", reword)} first.
          </>
        );
      case "settle":
        return kind === "risk" ? (
          <>
            {saves("Say what guards against it", guard)}, or{" "}
            {saves("accept it as it is", accept)}.
          </>
        ) : (
          <>Once it is settled, {saves("accept it", accept)}.</>
        );
      case "answer":
        return "To be answered: by a decision or record that satisfies it.";
      case "evidence":
        return <>{toLink("Link the code")} that gives the evidence.</>;
      case "describe":
        return <>Give it parts, or {toLink("link its code")}.</>;
      case "add-parts":
        return "Only its parts make it, and it has none: give it some.";
      case "build":
        return next.owner ? (
          <>
            {next.owner} builds it, then {toLink("links its code")}.
          </>
        ) : (
          <>Build it, then {toLink("link its code")}.</>
        );
      case "change-code":
        return `${next.owner ? `${next.owner} changes its code` : "Change its code"}: it is as it was when it was planned in ${next.version}.`;
      case "parts":
        return (
          <>Its parts are still to do: {records(next.parts, next.more)}.</>
        );
      case "plan-parts":
        return (
          <>
            Parts of it are not planned in {next.version}:{" "}
            {records(next.parts, next.more)}. Plan them there, or drop them.
          </>
        );
      case "no-parts-left":
        return "All its parts were dropped, replaced or left out: drop it too, or give it new ones.";
      case "differs":
        return (
          <>
            {next.how} {next.more > 0 && toFaults(`And ${next.more} more`)}
          </>
        );
      case "look-at-connections":
        return (
          <>
            {records([next.first], 0)}
            {many(next.more)}, connected with it, {next.more ? "have" : "has"}{" "}
            {next.how === "renamed" ? "a new name" : next.how}:{" "}
            {press("look at it", () =>
              goTo(
                `[data-changed="${CSS.escape(next.first.id)}"] button`,
                ":is([aria-label='Its designs'], [aria-label='What needs attention']) h3",
              ),
            )}
            , and say whether it still fits.
          </>
        );
      case "plan":
        return `Not in ${next.version} yet: plan it there to work on it.`;
      case "start-version":
        return (
          <>
            No version is open:{" "}
            <a href={writeAddress({ view: "plan", show: "versions" })}>
              start one
            </a>{" "}
            to work on it.
          </>
        );
    }
  }
  const isPast =
    next.do === "wait"
      ? waitsFor.some(({ id }) => isTakenOff(id))
      : next.do === "look-at-connections" && isTakenOff(next.first.id);
  // An answer settles nothing by itself.
  if (
    answered &&
    (next.do === "settle" || (next.do === "decide" && !next.again))
  )
    return (
      <div
        className="next-step accept-answered"
        role="group"
        aria-label="What to do next"
      >
        <AnsweredRecord
          answered={answered}
          you={you}
          title={title}
          isAccepting={isAccepting}
          waits={blocked}
          onAccept={accept}
        >
          <Button reason={savingWaits ?? blocked} onClick={reword}>
            Change it
          </Button>
        </AnsweredRecord>
      </div>
    );
  const words = said();
  // Its state says it: there is nothing to do.
  if (!words) return null;
  return (
    <p
      className={`next-step ${wrong.has(next.do) ? "wrong" : next.do === "nothing" ? "quiet" : ""} ${isPast ? "awaited" : ""}`.trim()}
      role="group"
      aria-label="What to do next"
    >
      {words}
    </p>
  );
}
