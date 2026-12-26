// SPDX-License-Identifier: MIT
// One question: what was changed, and the choices beside each other with what
// each of them does.
import type { ReactNode } from "react";
import type {
  DesignAnswer,
  DesignQuestion,
  DesignSide,
  DesignWaiting,
} from "../../../src/shared/design-questions";
import { shortMoment } from "../home/since-sentence";
import { differing, marked, titleOf } from "./version-fields";

/** What a file is of, for one that is no record. */
function fileWords(path: string): string | undefined {
  if (path === "plan/order") return "The order of the records";
  if (path === "plan/document.json") return "What the plan says of itself";
  const document = /^documents\/(.+)$/.exec(path)?.[1];
  if (document) return `The document ${document}`;
  const version = /^versions\/([^/]+)\/version\.json$/.exec(path)?.[1];
  return version && `The version ${decodeURIComponent(version)}`;
}
export function subjectOf(question: DesignQuestion): string {
  switch (question.of) {
    case "text": {
      const { path, name, saved, files } = question;
      const version = /^versions\/([^/]+)\/entries\//.exec(path)?.[1];
      if (version) return `${name} in ${decodeURIComponent(version)}`;
      const title = titleOf(saved) || titleOf(files);
      return fileWords(path) ?? (title ? `${name} ${title}` : name);
    }
    case "deleted":
      return `${question.name} ${titleOf(question.text)}`.trim();
    case "link":
      return `A code link of ${question.name}`;
    case "circle":
      return "Which is part of which";
    case "renamed":
      return `Which ID ${question.name} has from now on`;
    case "twins":
      return `Two new records are called ${question.name}`;
    case "versions":
      return "Which version is open";
    case "whole":
      return "The whole design";
  }
}
export function answerWords(
  question: DesignQuestion,
  answer: DesignAnswer,
): string {
  if (answer === "saved-first" || answer === "files-first")
    return question.of === "text" ? firstWords(question, answer) : "Both";
  if (question.of === "twins")
    return answer === "both"
      ? keepBothWords(question).replace(/^Keep both/, "Both")
      : `One record, with the text ${answer === "saved" ? "saved here" : "in the files"}`;
  if (answer === "both") return "Both changes";
  if (question.of === "deleted")
    return answer === question.by ? "Deleted" : "Kept";
  return answer === "saved" ? "Saved here" : "In the files";
}

/** "Both: title and description from the files": of the fields both changed,
 * whose goes on; what only one side changed is that side's. */
function firstWords(
  question: TextQuestion,
  answer: "saved-first" | "files-first",
) {
  const { saved, files, before } = question;
  const twice = differing(saved, files, before)
    .filter(({ asBefore }) => !asBefore)
    .map(({ label }) => label.toLowerCase());
  const last = twice.pop() ?? "text";
  return `Both: ${twice.length ? `${twice.join(", ")} and` : "the"} ${last} ${answer === "saved-first" ? "saved here" : "from the files"}`;
}
type TextQuestion = Pick<
  Extract<DesignQuestion, { of: "text" }>,
  "saved" | "files" | "before" | "both" | "first"
>;
const movesFrom = (side: DesignSide) =>
  side === "saved" ? "from here" : "from the files";

interface Option {
  answer: DesignAnswer;
  label: string;
  body: ReactNode;
}
const amount = (names: readonly string[]) =>
  `${names.length.toLocaleString("en")} ${names.length === 1 ? "record or document" : "records or documents"}`;
const some = (names: readonly string[]) =>
  names.slice(0, 6).join(", ") +
  (names.length > 6
    ? ` and ${(names.length - 6).toLocaleString("en")} more`
    : "");

const Field = ({
  label,
  note,
  children,
}: {
  label: string;
  note?: string | undefined;
  children: ReactNode;
}) => (
  <span className="version-field">
    <small>
      {label}
      {note && ` · ${note}`}
    </small>
    <span className="version-value">{children}</span>
  </span>
);

/** A value with the part that is not `other` marked. */
function Marked({ value, other }: { value: string; other: string }) {
  if (!value) return <em>nothing</em>;
  const [start, different, end] = marked(value, other);
  return (
    <>
      {start}
      {different && <mark>{different}</mark>}
      {end}
    </>
  );
}

/** The sides of a text: only what differs, with what was changed marked. */
function textOptions(question: TextQuestion): Option[] {
  const { saved, files, before, both, first } = question;
  const fields = differing(saved, files, before);
  /** Each field from the side that changed it; one both changed, from `rather`. */
  const together = (
    answer: DesignAnswer,
    label: string,
    rather: DesignSide,
  ): Option => ({
    answer,
    label,
    body: fields.map((field, i) => {
      const from = field.asBefore
        ? field.asBefore === "saved"
          ? "files"
          : "saved"
        : rather;
      return (
        <Field
          key={i}
          label={field.label}
          note={from === "saved" ? "from here" : "from the files"}
        >
          <Marked
            value={field[from] ?? ""}
            other={field.before ?? field[from] ?? ""}
          />
        </Field>
      );
    }),
  });
  const side = (of: "saved" | "files", label: string): Option => ({
    answer: of,
    label,
    body:
      question[of] === null ? (
        <span className="version-value">Removed</span>
      ) : (
        fields.map((field, i) => {
          const value = field[of] ?? "",
            isAsBefore = field.asBefore === of;
          return (
            <Field
              key={i}
              label={field.label}
              note={isAsBefore ? "not changed" : undefined}
            >
              <Marked
                value={value}
                other={
                  isAsBefore
                    ? value
                    : (field[of === "saved" ? "files" : "saved"] ?? value)
                }
              />
            </Field>
          );
        })
      ),
  });
  return [
    side("saved", "Saved here"),
    side("files", "In the files"),
    ...(both === null ? [] : [together("both", "Keep both changes", "saved")]),
    ...(["saved", "files"] as const).flatMap((of) =>
      first[of] === null
        ? []
        : [together(`${of}-first`, firstWords(question, `${of}-first`), of)],
    ),
  ];
}

/** "Keep both: “Choose the day” becomes R13, “Pay by card” stays R12". */
function keepBothWords({
  name,
  saved,
  files,
  moves,
  to,
  document,
}: Extract<DesignQuestion, { of: "twins" }>) {
  const quoted = (text: string, or: string) =>
    titleOf(text) ? `“${titleOf(text)}”` : or;
  const [moving, staying] = moves === "saved" ? [saved, files] : [files, saved];
  return `Keep both: ${quoted(moving, `the one ${movesFrom(moves)}`)} becomes ${to}, ${document ? "the one in the document" : quoted(staying, "the other")} stays ${name}`;
}

/** Two things or one: both texts are there to see which it is. */
function twinOptions(
  question: Extract<DesignQuestion, { of: "twins" }>,
): Option[] {
  const { name, document } = question;
  const keepBoth: Option = {
    answer: "both",
    label: keepBothWords(question),
    body: `Its connections, code links and place in the plan go with it; the history says that it was ${name}. Where a text says ${name}, the text stays as it is.`,
  };
  const texts = textOptions({
    ...question,
    before: null,
    both: null,
    first: { saved: null, files: null },
  });
  if (document) return [keepBoth];
  return [
    keepBoth,
    ...texts.map((option) => ({
      ...option,
      label: `It is one record: the text ${option.answer === "saved" ? "saved here" : "in the files"}`,
    })),
  ];
}

function optionsOf(question: DesignQuestion): Option[] {
  switch (question.of) {
    case "twins":
      return twinOptions(question);
    case "text":
      return textOptions(question);
    case "renamed":
    case "link":
      return [
        { answer: "saved", label: "Saved here", body: question.saved },
        { answer: "files", label: "In the files", body: question.files },
      ];
    case "deleted": {
      const { by, other, text, before, users } = question;
      const keeps = by === "saved" ? "files" : "saved";
      const changes =
        other === "changed" ? differing(text, before, before) : [];
      const options: Option[] = [
        {
          answer: keeps,
          label: "Keep it",
          body: (
            <>
              {changes.map((field, i) => (
                <Field key={i} label={field.label} note="changed">
                  <Marked value={field.saved ?? ""} other={field.files ?? ""} />
                </Field>
              ))}
              {users.length > 0 && (
                <Field
                  label={`Used ${keeps === "saved" ? "here" : "in the files"} by`}
                >
                  {some(users)}
                </Field>
              )}
              <Field label="With it">
                Its place in the plan, its versions and its code links.
              </Field>
            </>
          ),
        },
        {
          answer: by,
          label: "Delete it",
          body:
            other === "used"
              ? `With it goes what was changed ${keeps === "saved" ? "here" : "in the files"} to use it.`
              : `The change made ${keeps === "saved" ? "here" : "in the files"} stays in the history.`,
        },
      ];
      return options;
    }
    case "circle":
      return [
        {
          answer: "saved",
          label: "Saved here",
          body: question.saved.join("\n"),
        },
        {
          answer: "files",
          label: "In the files",
          body: question.files.join("\n"),
        },
      ];
    case "versions": {
      const opens = (id: string | null) =>
        id === null ? "No version is open." : `${id} is open.`;
      return [
        {
          answer: "saved",
          label: "Saved here",
          body: `${opens(question.saved)} All versions are as they were saved here.`,
        },
        {
          answer: "files",
          label: "In the files",
          body: `${opens(question.files)} All versions are as in the files.`,
        },
      ];
    }
    case "whole": {
      const { without } = question;
      const goesOn = (names: readonly string[], where: string) =>
        names.length
          ? `Goes on without ${amount(names)} ${where}: ${some(names)}.`
          : `Leaves out nothing ${where}.`;
      return [
        {
          answer: "saved",
          label: "All that was saved here",
          body: goesOn(without.saved, "changed in the files"),
        },
        {
          answer: "files",
          label: "All that is in the files",
          body: goesOn(without.files, "saved here"),
        },
      ];
    }
  }
}

function asked(question: DesignQuestion): string {
  switch (question.of) {
    case "renamed":
      return "It got another ID here and in the files. All that leads to it goes with the one you choose.";
    case "twins":
      return question.document
        ? `One was made ${question.moves === "saved" ? "here" : "in the files"}, the other came with the document ${question.document.replace(/^documents\//, "")}.`
        : "One was made here and one in the files. Are they two things, or the same one twice?";
    case "text":
      return question.both === null
        ? "It was changed here and in the files. Which text goes on?"
        : "It was changed here and in the files, each in another place. Read whether both changes still go together.";
    case "link":
      return "Both linked it to the same code. Which link goes on?";
    case "deleted":
      return `It was deleted ${question.by === "saved" ? "here" : "in the files"}, and ${question.other} ${question.by === "saved" ? "in the files" : "here"}.`;
    case "circle":
      return "Each was put under the other. Only one of the two can be.";
    case "versions":
      return question.saved === question.files
        ? "Each side finished a version, or started one, by itself. What is planned goes on as one of them has it."
        : "What is planned was changed in both, and not the same version is open.";
    case "whole":
      return `${question.problem} Each side holds by itself, and not both together.`;
  }
}

const savedBy = {
  studio: "you",
  agent: "an agent",
  command: "the command line",
  files: "a pull or an editor",
} as const;

export function Question({
  question,
  saved,
  answer,
  onAnswer,
}: {
  question: DesignQuestion;
  /** Who saved the record here last, and when, where that is known. */
  saved: DesignWaiting["saved"][string] | undefined;
  answer: DesignAnswer | undefined;
  onAnswer: (answer: DesignAnswer) => void;
}) {
  return (
    <fieldset className="version-choice">
      <legend>{subjectOf(question)}</legend>
      <p>{asked(question)}</p>
      {saved && (
        <p className="version-who">
          Saved here{saved.by && ` by ${savedBy[saved.by]}`},{" "}
          <time dateTime={saved.created}>{shortMoment(saved.created)}</time>
        </p>
      )}
      <div className="version-sides">
        {optionsOf(question).map((option) => (
          <label
            key={option.answer}
            className={`version-side ${option.answer} ${answer === option.answer ? "chosen" : ""}`.trim()}
          >
            <span className="version-side-head">
              <input
                type="radio"
                name="two-versions"
                checked={answer === option.answer}
                onChange={() => onAnswer(option.answer)}
              />
              <strong>{option.label}</strong>
            </span>
            <span className="version-value">{option.body}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
