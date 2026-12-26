// SPDX-License-Identifier: MIT
// The design files cannot be read as they are, mostly for a pull that met a
// change: the plan is shown as it was before, and this says so.
import { Button } from "./ui/Button";
import { Notice } from "./ui/Notice";

export const LastPlanNotice = ({
  refused,
  questions,
  onLook,
}: {
  refused: string;
  /** How many wait for a person's choice. */
  questions: number;
  onLook: () => void;
}) => (
  <Notice
    level="first"
    role="alert"
    actions={
      questions > 0 && (
        <Button bar onClick={onLook}>
          Look at both
        </Button>
      )
    }
  >
    {questions > 0
      ? `Saving waits for ${questions === 1 ? "one choice" : `${questions.toLocaleString("en")} choices`}: the plan was changed here and in the files. Until then neither you nor an agent can save. You can go on reading the plan as it was saved here.`
      : `You see the plan as it was last read. Saving waits until the design files are mended. ${refused}`}
  </Notice>
);

/** In the place of the plan where there is no earlier one: a clone that was
 * never read here. */
export const NoPlanToShow = ({ refused }: { refused: string }) => (
  <section className="empty-state" role="alert">
    <h2>The design files cannot be read</h2>
    <p>{refused}</p>
    <p>
      There is no earlier plan to show here. Mend the files that are named, or
      undo the pull in Git (<code>git merge --abort</code> or{" "}
      <code>git rebase --abort</code>). The plan appears as soon as they can be
      read.
    </p>
  </section>
);
