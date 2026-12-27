// SPDX-License-Identifier: MIT
// The plan's questions: what waits for you, then for others, then what is
// answered, in the order the core gives them.
import type { QuestionRow } from "../../../src/architecture/questions-read";
import type { QuestionsPage } from "../../../src/studio/questions-protocol";
import { counted } from "../app-helpers";
import { QuestionSign } from "./QuestionSign";
import { rowWords } from "./question-words";

export function QuestionList({
  list,
  selected,
  onSelect,
  onMore,
}: {
  list: QuestionsPage;
  selected: string;
  onSelect: (question: string) => void;
  onMore: () => void;
}) {
  const groups: [
    string,
    number,
    "yours" | "others" | "answered",
    QuestionRow[],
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
      "Set aside",
      list.setAside,
      "others",
      list.items.filter((one) => one.stands === "set-aside"),
    ],
  ];
  return (
    <nav className="question-list" aria-label="Questions">
      {!list.waitsForYou && (
        <p className="question-none">None waits for you.</p>
      )}
      {groups.map(
        ([name, count, look, rows]) =>
          rows.length > 0 && (
            <section key={name} aria-label={name}>
              <h2>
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
                      <QuestionSign look={look} />
                      <span>
                        <strong>{row.title}</strong>
                        <small>{rowWords(row, list.readAs)}</small>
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
