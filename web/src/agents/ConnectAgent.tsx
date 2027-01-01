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
import { hereWords, useAgentsHere, whenHere } from "./useAgentsHere";
import "./connect-agent.css";

const firstWords =
  "Use Pymtheg to look at this project. Tell me in a few lines what its plan says and what waits for me. If there is no plan yet, ask me what I want to build. Change nothing for now.";

export function ConnectAgent({ onClose }: { onClose: () => void }) {
  const { last, error, retry } = usePanelRead<AgentOffers>("agents", 0);
  /** Null once one went back to all of them. */
  const [picked, setPicked] = useState<string | null>();
  /** The command was taken along: there is only one thing to do now. */
  const [isUnderWay, setUnderWay] = useState(false);
  const here = useAgentsHere();
  // Which agent is which nobody knows for sure: one has come if it started
  // after all that were there when this one was chosen.
  const [before, setBefore] = useState<readonly AgentHere[]>();
  const [came, setCame] = useState<string>();
  const newest = here?.find(
    ({ since }) =>
      since && before?.every((one) => !one.since || one.since < since),
  );
  const agents = last?.agents ?? [],
    found = agents.filter(({ isFound }) => isFound);
  const isFirst = here?.length === 0;
  // Where nobody was here and only one is found there is nothing to choose.
  if (picked === undefined && isFirst && found.length === 1)
    setPicked(found[0]!.id);
  const agent = agents.find((one) => one.id === picked);
  if (agent && here && !before) setBefore(here);
  if (agent && newest && newest.name !== came) setCame(newest.name);
  const guest = here?.find(({ name }) => name === came);
  const older = agents.filter(({ starts }) => starts !== null);
  function choose(next: string | null) {
    setPicked(next);
    setUnderWay(false);
    setBefore(here);
    setCame(undefined);
  }
  return (
    <Dialog
      title="Connect your agent"
      wide
      onClose={onClose}
      actions={
        <>
          {(isUnderWay || guest) && (
            <Button onClick={() => choose(null)}>All agents</Button>
          )}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="connect-agent">
        {isFirst && !guest && !isUnderWay && (
          <p>
            It can then read the plan before it works, ask you what is yours to
            decide, and mark what it has built.
          </p>
        )}
        {!last && error && <NotRead error={error} rows={0} onRetry={retry} />}
        {last && guest ? (
          <Came agent={guest} />
        ) : (
          last && (
            <>
              {!!here?.length && !agent && <Here agents={here} />}
              {!agent &&
                older.map((one) => (
                  <Older key={one.id} agent={one} version={last.version} />
                ))}
              {!isUnderWay && (
                <Choices
                  title={isFirst ? "Connect one" : "Connect another"}
                  agents={
                    agent
                      ? agents
                      : agents.filter((one) => !older.includes(one))
                  }
                  id={agent?.id}
                  onChoose={choose}
                />
              )}
              {agent && (
                <Add
                  key={agent.id}
                  agent={agent}
                  folder={last.folder}
                  isSetUp={last.isSetUp}
                  isUnderWay={isUnderWay || agent.isAdded}
                  onUnderWay={() => setUnderWay(true)}
                />
              )}
            </>
          )
        )}
      </div>
    </Dialog>
  );
}

const Here = ({ agents }: { agents: readonly AgentHere[] }) => (
  <section>
    <h3>Who has been here</h3>
    <ul className="agents-here" role="status">
      {agents.map((agent) => (
        <li key={agent.name} className={agent.isOn ? "on" : undefined}>
          <strong>{agent.name}</strong> {whenHere(agent)}
        </li>
      ))}
    </ul>
    <p className="muted">
      These are the names they gave themselves. Nobody checks them.
    </p>
  </section>
);

/** Its settings start an older Pymtheg: that is all that is known. */
const Older = ({
  agent: { name, starts, command },
  version,
}: {
  agent: AgentOffer;
  version: string;
}) => (
  <section>
    <h3>{name}</h3>
    <p>
      Its settings start Pymtheg {starts}. This is {version}. The same command
      brings it up to date.
    </p>
    <Copied text={command!} what={`the command for ${name}`} isNext />
  </section>
);

/** Those found here first; the others can be made ready all the same. */
function Choices({
  title,
  agents,
  id,
  onChoose,
}: {
  title: string;
  agents: readonly AgentOffer[];
  id: string | undefined;
  onChoose: (id: string) => void;
}) {
  const found = agents.filter(({ isFound }) => isFound),
    others = agents.filter(({ isFound }) => !isFound);
  return (
    <section>
      <h3>{title}</h3>
      {found.length > 0 && (
        <div role="group" aria-label="On this computer" className="agents">
          {found.map((one) => (
            <Button
              key={one.id}
              aria-pressed={one.id === id}
              onClick={() => onChoose(one.id)}
            >
              {one.name}
            </Button>
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div role="group" aria-label="Others" className="agents others">
          <span>Not found on this computer:</span>
          {others.map((one) => (
            <button
              key={one.id}
              type="button"
              className="text-link"
              aria-pressed={one.id === id}
              onClick={() => onChoose(one.id)}
            >
              {one.name}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Add({
  agent,
  folder,
  isSetUp,
  isUnderWay,
  onUnderWay,
}: {
  agent: AgentOffer;
  folder: string;
  isSetUp: boolean;
  /** The command was taken along, or was run some time before. */
  isUnderWay: boolean;
  onUnderWay: () => void;
}) {
  const { name, command, file, allows, isAdded, isFound, entry } = agent;
  const isPhone = usePhone();
  const [isLet, setLet] = useState(true);
  const written = command && command + (isLet ? "" : " --no-permissions");
  const byHand = (
    <>
      <p>
        Add this to <code>{file}</code>, beside what is there:
      </p>
      <Copied text={entry} what="the entry" onCopied={onUnderWay} />
    </>
  );
  const lines = (
    <>
      <p>
        It adds Pymtheg to {name}’s settings,{" "}
        <strong>for all your projects</strong>.
        {!isFound &&
          ` ${name} was not found on this computer; its settings are prepared all the same.`}
      </p>
      {allows && (
        <label className="may-use">
          <input
            type="checkbox"
            checked={isLet}
            onChange={(event) => setLet(event.target.checked)}
          />
          <span>
            <strong>
              {name} may use Pymtheg without asking you each time.
            </strong>{" "}
            It reads this project and writes its plan and documents, never your
            source files. In a project you trust it also runs the build tools.
            {isAdded &&
              !isLet &&
              " If it was let before, that stays until it is taken out."}
          </span>
        </label>
      )}
      <p>
        <code>{agent.remove}</code> takes {allows ? "both" : "it"} out again.
      </p>
    </>
  );
  const theCommand = written && (
    <Copied
      text={written}
      what="the command"
      isNext={!isUnderWay}
      onCopied={onUnderWay}
    />
  );
  const files = command && (
    <details>
      <summary>Which files it changes, and how to do it by hand</summary>
      <p>
        It writes an entry to <code>{file}</code>
        {allows && isLet && (
          <>
            {" "}
            and the leave to use it to <code>{allows}</code>
          </>
        )}
        . What else is there stays, and a copy as it was is put beside it.
      </p>
      {!isPhone && byHand}
    </details>
  );
  return (
    <>
      <section className="add-agent">
        <h3>
          {isAdded ? `${name} has Pymtheg already` : `Add Pymtheg to ${name}`}
        </h3>
        {isPhone && (
          <p>
            This is for the computer that Studio runs on, not for this phone.
          </p>
        )}
        {!isUnderWay && (
          <>
            {command && <p>This command does it. Run it in a terminal.</p>}
            {command && lines}
          </>
        )}
        <ol className={isUnderWay && !isAdded ? "in-order" : undefined}>
          {!isAdded && (
            <li>
              {isUnderWay && command && <p>Run this in a terminal:</p>}
              {theCommand ?? byHand}
            </li>
          )}
          {isUnderWay && (
            <li>
              <p>Start {name} in this project’s folder:</p>
              <Copied text={folder} what="the folder" />
            </li>
          )}
        </ol>
        {!isUnderWay && files}
        {isAdded && (
          <details>
            <summary>It does not find Pymtheg?</summary>
            {command && <p>Run this once more in a terminal.</p>}
            {command && lines}
            {theCommand ?? byHand}
          </details>
        )}
      </section>
      {isUnderWay &&
        (isSetUp ? (
          <Waiting name={name} />
        ) : (
          <p>
            Set up this project too, on Home. Studio can only tell that an agent
            has come where there is a project.
          </p>
        ))}
    </>
  );
}

/** After this it is worth saying what helps. */
const patientMs = 60_000;
function Waiting({ name }: { name: string }) {
  const [isLong, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), patientMs);
    return () => clearTimeout(timer);
  }, []);
  return (
    <section className="agent-awaited">
      <p role="status">
        {isLong ? (
          <>
            <strong>No agent has come yet.</strong> Still waiting.
          </>
        ) : (
          <strong>Waiting for {name}.</strong>
        )}
      </p>
      <p>
        {isLong
          ? `What usually helps: close ${name} and start it anew in this folder. If it asks whether it may use Pymtheg, say yes there.`
          : "This changes by itself once an agent has come."}
      </p>
    </section>
  );
}

const Came = ({ agent }: { agent: AgentHere }) => (
  <>
    <section className="agent-awaited has-come">
      <p role="status">
        <strong>{hereWords(agent)}.</strong>
      </p>
      <p>Say this to it first:</p>
      <Copied text={firstWords} what="the words" isProse isNext />
    </section>
    <p className="muted">That is the name it gave itself. Nobody checks it.</p>
  </>
);

/** Something to take along, with its button. */
function Copied({
  text,
  what,
  isProse = false,
  isNext = false,
  onCopied,
}: {
  text: string;
  what: string;
  isProse?: boolean;
  /** It is what one does now. */
  isNext?: boolean;
  onCopied?: () => void;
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
        className={`button in-bar ${isNext ? "primary" : "secondary"}`}
        onCopied={onCopied}
      />
    </div>
  );
}
