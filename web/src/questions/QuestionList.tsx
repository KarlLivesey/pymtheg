// SPDX-License-Identifier: MIT
// The plan's questions: what waits for you, then for others, then what is
// answered, in the order the core gives them.
import type { TalkPage } from "../../../src/studio/questions-protocol";
import { counted } from "../app-helpers";
import { QuestionSign } from "./QuestionSign";
import { feedbackWords, rowWords } from "./question-words";

export function QuestionList({
  list,
  selected,
  isSaidAbove,
  onSelect,
  onMore,
}: {
  list: TalkPage;
  /** How many wait for you stands in the row of tools. */
  isSaidAbove: boolean;
  selected: string;
  onSelect: (question: string) => void;
  onMore: () => void;
}) {
  const groups: [
    string,
    number,
    "yours" | "others" | "answered",
    TalkPage["items"],
  ][] = [
    [
      "Wait for you",
      list.waitsForYou,
      "yours",
      list.items.filter((one) => one.waitsForYou),
    ],
    [
      "Wait for others",
      list.waitsForOthers,
      "others",
      list.items.filter((one) => one.stands === "waits" && !one.waitsForYou),
    ],
    [
      "Answered",
      list.answered,
      "answered",
      list.items.filter((one) => one.stands === "answered" && !one.waitsForYou),
    ],
    [
      "Resolved",
      list.resolved,
      "answered",
      list.items.filter((one) => one.stands === "resolved"),
    ],
    [
      "Set aside",
      list.setAside,
      "others",
      list.items.filter((one) => one.stands === "set-aside"),
    ],
  ];
  return (
    <nav className="question-list" aria-label="Talk">
      {!list.waitsForYou && !isSaidAbove && (
        <p className="question-none">Nothing waits for you.</p>
      )}
      {groups.map(
        ([name, count, look, rows]) =>
          rows.length > 0 && (
            <section key={name} aria-label={name}>
              <h2
                className={
                  isSaidAbove && look === "yours" ? "sr-only" : undefined
                }
              >
                {name} <span>{count}</span>
              </h2>
              <ul>
                {rows.map((row) => (
                  <li key={row.question}>
                    <button
                      type="button"
                      data-question={row.question}
                      aria-current={row.question === selected || undefined}
                      onClick={() => onSelect(row.question)}
                    >
                      <QuestionSign
                        look={look}
                        isFeedback={row.kind === "feedback"}
                      />
                      <span>
                        <strong>{row.title}</strong>
                        <small>
                          {row.kind === "feedback"
                            ? feedbackWords(row, list.readAs)
                            : rowWords(row, list.readAs)}
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
      {list.draftsOnlyIn?.map(({ worktree, drafts }) => (
        <p key={worktree} className="question-none">
          {counted(drafts, "note is", "notes are")} only in worktree {worktree}:
          gone with it when it is removed.
        </p>
      ))}
      {list.nextOffset !== null && (
        <button type="button" className="text-link" onClick={onMore}>
          Show more
        </button>
      )}
    </nav>
  );
}
