// SPDX-License-Identifier: MIT
// How one's coding agent comes to work with the plan: which one, the command
// that adds Pymtheg to it, and what to say to it first. Studio changes nothing
// outside the project: what is written there the person's own command writes.
import { useEffect, useState } from "react";
import type {
  AgentHere,
  AgentOffer,
  AgentOffers,
} from "../../../src/shared/agents";
import { CopyText } from "../CopyId";
import { NotRead } from "../home/NotRead";
import { usePhone } from "../useCompactArchitecture";
import { usePanelRead } from "../usePanelRead";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { hereWords, useAgentsHere } from "./useAgentsHere";
import "./connect-agent.css";

const firstWords =
  "Use Pymtheg to look at this project. Tell me in a few lines what its plan says and what waits for me. If there is no plan yet, ask me what I want to build. Change nothing for now.";

export function ConnectAgent({ onClose }: { onClose: () => void }) {
  const { last, error, retry } = usePanelRead<AgentOffers>("agents", 0);
  const [picked, setPicked] = useState<string>();
  const here = useAgentsHere();
  const found = last?.agents.filter(({ isFound }) => isFound) ?? [],
    others = last?.agents.filter(({ isFound }) => !isFound) ?? [];
  // Where there is only one there is nothing to choose.
  const id = picked ?? (found.length === 1 ? found[0]!.id : undefined),
    agent = last?.agents.find((one) => one.id === id);
  const choices = (agents: readonly AgentOffer[]) =>
    agents.map((one) => (
      <Button
        key={one.id}
        aria-pressed={one.id === id}
        onClick={() => setPicked(one.id)}
      >
        {one.name}
      </Button>
    ));
  return (
    <Dialog
      title="Connect your agent"
      wide
      onClose={onClose}
      actions={<Button onClick={onClose}>Close</Button>}
    >
      <p>
        It can then read the plan before it works, ask you what is yours to
        decide, and mark what it has built.
      </p>
      {!agent && <Here agents={here ?? []} />}
      {!last && error && <NotRead error={error} rows={0} onRetry={retry} />}
      {last && (
        <>
          {found.length > 0 && (
            <div role="group" aria-label="On this computer" className="agents">
              {choices(found)}
            </div>
          )}
          <div
            role="group"
            aria-label="Others"
            className={found.length ? "agents others" : "agents"}
          >
            <small>
              {found.length ? "Not found here:" : "None was found here. Yours:"}
            </small>
            {choices(others)}
          </div>
          {agent && (
            <Steps
              key={agent.id}
              agent={agent}
              folder={last.folder}
              isSetUp={last.isSetUp}
              here={here}
            />
          )}
        </>
      )}
    </Dialog>
  );
}

function Steps({
  agent,
  folder,
  isSetUp,
  here,
}: {
  agent: AgentOffer;
  folder: string;
  isSetUp: boolean;
  here: readonly AgentHere[] | undefined;
}) {
  const { name, command, file, allows, isAdded, entry } = agent;
  const isPhone = usePhone();
  // Which agent is which nobody knows for sure: one has come if it started
  // after all that were there when this one was chosen.
  const [before, setBefore] = useState(here);
  if (here && !before) setBefore(here);
  const hasCome = here?.some(
    ({ since }) =>
      since && before?.every((one) => !one.since || one.since < since),
  );
  const byHand = (
    <>
      <p>
        Add this to <code>{file}</code>, beside what is there:
      </p>
      <Copied text={entry} what="the entry" />
    </>
  );
  return (
    <ol className="agent-steps">
      <li>
        <h3>
          {isAdded ? `${name} has Pymtheg already` : `Add Pymtheg to ${name}`}
        </h3>
        {isPhone && (
          <p>
            This is for the computer that Studio runs on, not for this phone.
          </p>
        )}
        {command ? (
          <>
            <p>
              {isAdded
                ? "If it does not find it, run this once more in a terminal."
                : "Run this in a terminal, once for all your projects."}
              {allows && (
                <>
                  {" "}
                  It also lets {name} use Pymtheg without asking each time; with{" "}
                  <code>--no-permissions</code> at the end it does not.
                </>
              )}
            </p>
            <Copied text={command} what="the command" />
            <p className="muted">
              It writes an entry to <code>{file}</code>
              {allows && (
                <>
                  {" "}
                  and that rule to <code>{allows}</code>
                </>
              )}
              . What else is there stays, and a copy as it was is put beside it.
            </p>
            {!isPhone && (
              <details>
                <summary>Do it by hand</summary>
                {byHand}
              </details>
            )}
          </>
        ) : isPhone ? (
          <p>Open this window there.</p>
        ) : (
          byHand
        )}
      </li>
      <li>
        <h3>Start {name} in the project’s folder</h3>
        <p>If it runs there already, start it again.</p>
        <Copied text={folder} what="the folder" />
      </li>
      <li>
        <h3>Say this to it first</h3>
        <Copied text={firstWords} what="the words" isProse />
      </li>
      <li>
        <Here agents={here ?? []} />
        {!isSetUp ? (
          <p>
            Set up this project too, on Home. Studio can only tell that an agent
            has come where there is a project.
          </p>
        ) : (
          !hasCome && (
            <Waiting
              name={name}
              folder={folder}
              isAnyOn={!!here?.some(({ isOn }) => isOn)}
            />
          )
        )}
      </li>
    </ol>
  );
}

const Here = ({ agents }: { agents: readonly AgentHere[] }) => (
  <ul className="agents-here" role="status">
    {agents.map((agent) => (
      <li key={agent.name} className={agent.isOn ? "on" : undefined}>
        {hereWords(agent)}
      </li>
    ))}
  </ul>
);

/** After this it is worth a look why. */
const patientMs = 60_000;
function Waiting({
  name,
  folder,
  isAnyOn,
}: {
  name: string;
  folder: string;
  /** It may be the one that is there: then it is asked, and not said. */
  isAnyOn: boolean;
}) {
  const [isLong, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), patientMs);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      <p role="status">
        {isAnyOn
          ? `${name} is not there yet?`
          : isLong
            ? `${name} has not come yet.`
            : `Waiting for ${name}.`}{" "}
        {isLong
          ? "One of these is likely:"
          : "It says here when it is connected."}
      </p>
      {isLong && (
        <ul>
          <li>It was not started again after the command.</li>
          <li>
            It runs in another folder than <code>{folder}</code>.
          </li>
          <li>
            It asked whether it may use Pymtheg, and nobody said yes. In most
            agents <code>/mcp</code> shows that.
          </li>
        </ul>
      )}
    </>
  );
}

/** Something to take along, with its button. */
function Copied({
  text,
  what,
  isProse = false,
}: {
  text: string;
  what: string;
  isProse?: boolean;
}) {
  return (
    <div className="to-copy">
      {isProse ? <blockquote>{text}</blockquote> : <pre>{text.trimEnd()}</pre>}
      <CopyText
        key={text}
        text={text}
        label="Copy"
        accessibleName={`Copy ${what}`}
        multiline={text.includes("\n")}
      />
    </div>
  );
}
