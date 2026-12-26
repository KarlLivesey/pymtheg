// SPDX-License-Identifier: MIT
// The first line of a record: the one thing to do next with it, as the
// server found it, with what to press for that.
import { Fragment, type ReactNode } from "react";
import type { RecordInVersion } from "../../../src/shared/plan-list";
import type { NamedRecord, RecordNext } from "../../../src/shared/record-next";
import { shownRecordId } from "../display";

export const Named = ({
  id,
  record,
}: {
  id: string;
  record:
    | { name?: string; key?: string; kind?: string; document?: string }
    | undefined;
}) => (
  <>
    {id.startsWith("plan:") && <code>{shownRecordId(id)}</code>}{" "}
    {record?.name || record?.key || (id.startsWith("plan:") ? "" : id)}
    {record?.kind === "heading" && ` (section of ${record.document})`}
  </>
);

export function NextStep({
  next,
  stands: { waitsFor, waits },
  accept,
  blocked,
  onEdit,
  inspect,
  goTo,
}: {
  next: RecordNext;
  stands: RecordInVersion;
  /** Keeps it as accepted. */
  accept: () => void;
  blocked: boolean;
  onEdit: () => void;
  inspect: (id: string) => Promise<void>;
  /** Leads to a part further down. */
  goTo: (what: string, or?: string) => void;
}) {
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
  const edited = (words: string) => press(words, onEdit, blocked);
  const toCode = (words: string) =>
    press(words, () => goTo("#record-code-links"));
  const toLink = (words: string) =>
    press(words, () => goTo("[aria-labelledby=record-code-links] summary"));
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
  function said(): ReactNode {
    switch (next.do) {
      case "nothing":
        switch (next.why) {
          case "done":
            return "Nothing to do: it is done.";
          case "superseded":
            return "Nothing to do: it has been replaced.";
          case "dropped":
            return `Nothing to do: dropped from ${next.version ?? "the plan"}.`;
          case "carried":
            return `Nothing to do in ${next.version ?? "this version"}: a later one has it.`;
          case "left-out":
            return `Nothing to do: left out of ${next.version ?? "the plan"}.`;
        }
        break;
      case "wait":
        return <>Waits for {records(waitsFor, waits - waitsFor.length)}.</>;
      case "read-code":
        return (
          <>
            Its code has not been read yet, so nothing is known of {next.code}.{" "}
            {press("Read the code", () =>
              goTo(".reindex-code button", "#record-code-links"),
            )}
          </>
        );
      case "check-code":
        return (
          <>
            {next.code} cannot be checked: {toCode("see why")}.
          </>
        );
      case "relink":
        return (
          <>
            {next.code} is not found where it was:{" "}
            {toLink("link what took its place")}, or remove the link.
          </>
        );
      case "tell-apart":
        return (
          <>
            {next.code} is there more than once: {toLink("link the right one")},
            or remove the link.
          </>
        );
      case "look-at-code":
        return (
          <>
            {next.code} changed: {toCode("look at it")}, and say whether it
            still fits.
          </>
        );
      case "still-fits":
        return (
          <>
            This record changed since {next.code} was looked at:{" "}
            {toCode("say whether it still fits")}.
          </>
        );
      case "decide":
        return next.again ? (
          <>
            Its wording changed since it was accepted:{" "}
            {press(
              "accept it again",
              accept,
              blocked,
            )}
            , or {edited("change it")}.
          </>
        ) : (
          <>
            To be decided:{" "}
            {press("accept it", accept, blocked)},
            or {edited("change it")} first.
          </>
        );
      case "settle":
        return <>Once it is settled, {edited("set its status")}.</>;
      case "answer":
        return "To be answered: by a decision or record that satisfies it.";
      case "evidence":
        return (
          <>
            {edited("Add the evidence")}, or {toLink("link the code")} that
            gives it.
          </>
        );
      case "describe":
        return <>Give it parts, or {toLink("link its code")}.</>;
      case "build":
        return next.owner ? (
          <>
            {next.owner} builds it, then {toLink("links its code")}.
          </>
        ) : (
          <>Build it, then {toLink("link its code")}.</>
        );
      case "change-code":
        return `${next.owner ? `${next.owner} changes its code` : "Change its code"}: it is as it was when ${next.version} began.`;
      case "parts":
        return (
          <>Its parts are still to build: {records(next.parts, next.more)}.</>
        );
      case "no-parts-left":
        return "All its parts were dropped: drop it too, or give it new ones.";
      case "differs":
        return (
          <>
            {next.how}{" "}
            {next.more > 0 &&
              press(`And ${next.more} more`, () =>
                goTo("[aria-label='What needs attention'] h3"),
              )}
          </>
        );
      case "look-at-connections":
        return (
          <>
            {next.count === 1
              ? "A record it is connected with"
              : `${next.count} records it is connected with`}{" "}
            changed: {press("look at it", () => goTo(".link-changed button"))},
            and say whether it still fits.
          </>
        );
      case "plan":
        return `Not in ${next.version} yet: plan it there to work on it.`;
      case "start-version":
        return "No version is open: start one to work on it.";
    }
  }
  return (
    <p className="next-step" role="group" aria-label="What to do next">
      {said()}
    </p>
  );
}
