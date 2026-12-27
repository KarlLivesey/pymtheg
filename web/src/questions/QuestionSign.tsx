// SPDX-License-Identifier: MIT
// The sign of a question: full while it waits for you, else an outline. The
// words beside it say the same. Broken: it is only on this machine.
export function QuestionSign({
  look,
  isFeedback = false,
}: {
  look: "yours" | "others" | "answered" | "here";
  /** A flag: something said of the project. */
  isFeedback?: boolean;
}) {
  return (
    <svg
      className={`question-sign ${look}`}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
    >
      <path
        d={
          isFeedback
            ? "M3.5 14.2V2.8h9.2l-2 3.1 2 3.1H3.5"
            : "M2 2.8h12v8H7.4L4.2 13.6v-2.8H2z"
        }
      />
    </svg>
  );
}
