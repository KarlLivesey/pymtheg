// SPDX-License-Identifier: MIT
// Two versions of a document: which one stays? One is asked by itself; of many
// it can be said at once, and of each by itself.
import { useState } from "react";
import { useAnalysisPage } from "../AnalysisList";
import { headingOf } from "../markdown-words";
import type { Choice, Conflict } from "./useBringing";
import "./which-stays.css";

const planned = /^(?:architecture\/plan(?:\/|\.json$)|\.pymtheg)/;

/** Why it is asked, in the words of whoever has the files. */
function why({ path, local, incoming, choices }: Conflict): string {
  if (planned.test(path))
    return "is the plan itself. Files do not replace it; they can be kept beside it.";
  if (incoming === null)
    return "was changed here, and is no longer among your files.";
  if (local !== null && !choices.includes("take-incoming"))
    return "is here with other words, and came from somewhere else. To replace it, choose that under More.";
  return "is here with other words than in your file.";
}
const said: Record<Choice, (conflict: Conflict) => string> = {
  "keep-local": ({ local }) =>
    local === null ? "Yours stays out" : "The one here",
  "take-incoming": ({ incoming }) =>
    incoming === null ? "Neither: take it out" : "The one from your files",
  "keep-both": () => "Both, side by side",
};

export function WhichStays({
  conflicts,
  choices,
  onChoose,
  isRenewed,
}: {
  conflicts: Conflict[];
  choices: Record<string, Choice>;
  onChoose: (more: Record<string, Choice>) => void;
  isRenewed: boolean;
}) {
  const [isOfEach, setIsOfEach] = useState(false);
  /** What an answer for all is for one of them. */
  const forOne = (one: Conflict, choice: Choice) =>
    one.choices.includes(choice) ? choice : "keep-local";
  // It shows what was said, and nothing once one of them is open again.
  const ofAll = isOfEach
    ? "each"
    : (["keep-local", "take-incoming"] as const).find((choice) =>
        conflicts.every((one) => choices[one.path] === forOne(one, choice)),
      );
  const isOne = conflicts.length === 1;
  const { page, pager } = useAnalysisPage({
    label: "Documents with two versions",
    rows: conflicts,
    pageSize: 10,
  });
  const fixed = conflicts.filter(
    (one) => !one.choices.includes("take-incoming"),
  ).length;
  function sayOfAll(choice: Choice) {
    setIsOfEach(false);
    onChoose(
      Object.fromEntries(
        conflicts.map((one) => [one.path, forOne(one, choice)]),
      ),
    );
  }
  return (
    <div className="which-stays">
      {!isOne && (
        <fieldset>
          <legend>
            {conflicts.length.toLocaleString("en")} are here with other words
            than in your files. Which ones stay?
          </legend>
          {(
            [
              ["keep-local", "The ones here"],
              ["take-incoming", "The ones from your files"],
              ["each", "I say it of each"],
            ] as const
          ).map(([value, words]) => (
            <label key={value}>
              <input
                type="radio"
                name="which-stay"
                checked={ofAll === value}
                onChange={() =>
                  value === "each" ? setIsOfEach(true) : sayOfAll(value)
                }
              />
              <strong>{words}</strong>
              {value === "take-incoming" && fixed > 0 && (
                <span>
                  {fixed === 1
                    ? "One cannot be replaced, and stays."
                    : `${fixed.toLocaleString("en")} cannot be replaced, and stay.`}
                </span>
              )}
            </label>
          ))}
        </fieldset>
      )}
      {(isOne || ofAll === "each") && (
        <>
          {pager}
          {page.map((one) => (
            <fieldset key={one.path}>
              <legend>
                <strong>
                  {headingOf(one.incoming ?? one.local ?? "") ?? ""}
                </strong>{" "}
                <code>{one.path}</code> {why(one)} Which one stays?
              </legend>
              {one.choices.map((choice) => (
                <label key={choice}>
                  <input
                    type="radio"
                    name={`which-stays ${one.path}`}
                    checked={choices[one.path] === choice}
                    onChange={() => onChoose({ [one.path]: choice })}
                  />
                  <strong>{said[choice](one)}</strong>
                  {choice === "keep-both" && (
                    <span>
                      {isRenewed
                        ? "Yours is added beside it, and follows your file when it is added again."
                        : "Yours is added beside it."}
                    </span>
                  )}
                </label>
              ))}
              <Both conflict={one} />
            </fieldset>
          ))}
        </>
      )}
    </div>
  );
}

const read = 32_768;
/** Both texts, one under the other. */
function Both({ conflict: { local, incoming, path } }: { conflict: Conflict }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <details onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary>Look at both</summary>
      {isOpen &&
        (
          [
            ["Here", local],
            ["In your files", incoming],
          ] as const
        ).map(([where, text]) => (
          <section key={where} aria-label={where}>
            <h3>{where}</h3>
            {text === null ? (
              <p>It is not there.</p>
            ) : (
              <pre>{text.slice(0, read)}</pre>
            )}
            {text !== null && text.length > read && (
              <p>
                This is its beginning.{" "}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => save(text, path)}
                >
                  Download all of it
                </button>
              </p>
            )}
          </section>
        ))}
    </details>
  );
}
function save(text: string, path: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = path.split("/").at(-1)!;
  link.click();
  URL.revokeObjectURL(url);
}
