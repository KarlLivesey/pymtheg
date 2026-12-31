// SPDX-License-Identifier: MIT
// Home of a project that holds nothing yet: what to do first, in order. What
// is done is ticked, and the first thing that is not stands out.
import type { ReactNode } from "react";
import { hereWords, useAgentsHere } from "../agents/useAgentsHere";
import { Button } from "../ui/Button";
import "./first-steps.css";

export function FirstSteps({
  isSetUp,
  onSetup,
  onConnect,
  onImport,
  onRecord,
}: {
  /** Undefined while nobody knows it: a tick says that somebody looked. */
  isSetUp: boolean | undefined;
  onSetup: () => void;
  onConnect: () => void;
  onImport: () => void;
  onRecord: () => void;
}) {
  const look = (now: boolean | undefined) => (now ? "primary" : "secondary");
  // Connected once, one knows how: that is what the step is for.
  const agent = useAgentsHere()?.[0];
  return (
    <section className="first-steps" aria-label="First steps">
      <h2>Three steps to a first plan</h2>
      <ol>
        <Step
          number={1}
          done={isSetUp}
          now={isSetUp === false}
          title={isSetUp ? "This folder is set up" : "Set up this folder"}
          say={
            isSetUp === undefined
              ? "Whether that is done is not known yet: the project was not read."
              : "Adds a small folder for the plan. Your code stays as it is."
          }
        >
          {isSetUp === false && (
            <Button look="primary" onClick={onSetup}>
              Set up this project
            </Button>
          )}
        </Step>
        <Step
          number={2}
          done={!!agent}
          now={isSetUp && !agent}
          title={agent ? hereWords(agent) : "Connect your agent"}
          say="It can then read the plan, and write to it, while it works."
        >
          <Button look={look(isSetUp && !agent)} onClick={onConnect}>
            {agent ? "Connect another" : "Connect agent"}
          </Button>
        </Step>
        <Step
          number={3}
          now={isSetUp && !!agent}
          title="Say what you want to build"
          say="Bring documents you have, or write the first record."
        >
          <Button look={look(isSetUp && !!agent)} onClick={onImport}>
            Add documents
          </Button>
          <Button look="secondary" onClick={onRecord}>
            Write the first record
          </Button>
        </Step>
      </ol>
    </section>
  );
}

function Step({
  number,
  done = false,
  now = false,
  title,
  say,
  children,
}: {
  number: number;
  done?: boolean | undefined;
  now?: boolean | undefined;
  title: string;
  say: string;
  children: ReactNode;
}) {
  return (
    <li
      className={done ? "done" : now ? "now" : undefined}
      aria-current={now ? "step" : undefined}
    >
      <span className="step-number" aria-hidden="true">
        {done ? (
          // Drawn: not every machine has a letter for it.
          <svg viewBox="0 0 14 14" width="14" height="14">
            <path d="M2.5 7.5l3 3 6-7" />
          </svg>
        ) : (
          number
        )}
      </span>
      <div>
        <h3>
          {title}
          {done && <span className="sr-only"> (done)</span>}
        </h3>
        {!done && <p>{say}</p>}
        <div className="step-actions">{children}</div>
      </div>
    </li>
  );
}
