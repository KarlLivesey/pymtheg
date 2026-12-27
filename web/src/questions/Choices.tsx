// SPDX-License-Identifier: MIT
import type { Choice } from "../../../src/architecture/question";

/** What was offered, to be read; where one answers, they are buttons. */
export const Choices = ({
  title,
  choices,
}: {
  title: string;
  choices: readonly Choice[];
}) => (
  <section>
    <h3>{title}</h3>
    <dl className="question-others">
      {choices.map((one) => (
        <div key={one.id}>
          <dt>{one.title}</dt>
          {one.means && <dd>{one.means}</dd>}
        </div>
      ))}
    </dl>
  </section>
);
