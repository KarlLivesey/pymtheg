// SPDX-License-Identifier: MIT
// How one's coding agent comes to work with the plan: which one, the command
// that adds Pymtheg to it, and what to say to it first. Studio changes nothing
// outside the project: what is written there the person's own command writes.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  AgentHere,
  AgentOffer,
  AgentOffers,
} from "../../../src/shared/agents";
import { CopyText } from "../CopyId";
import { isFocusFree } from "../free-focus";
import { NotRead } from "../home/NotRead";
import { usePhone } from "../useCompactArchitecture";
import { usePanelRead } from "../usePanelRead";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useAgentsHere, whenHere } from "./useAgentsHere";
import "./connect-agent.css";

const firstWords =
  "Use Pymtheg to look at this project. Tell me in a few lines what its plan says and what waits for me. If there is no plan yet, ask me what I want to build. Change nothing for now.";

const letters = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Whether one that is here can be the one of the list: by the name it gave
 * itself, which can have more to it than ours. */
const canBe = ({ callsItself }: AgentOffer, { name }: AgentHere) =>
  letters(name).startsWith(letters(callsItself));

export function ConnectAgent({ onClose }: { onClose: () => void }) {
  const [round, setRound] = useState(0);
  const { last, error, retry } = usePanelRead<AgentOffers>("agents", round);
  /** Null once one went back to all of them. */
  const [picked, setPicked] = useState<string | null>();
  /** The command was taken along: there is only one thing to do now. */
  const [isUnderWay, setUnderWay] = useState(false);
  const read = useAgentsHere(),
    here = read?.agents;
  // Which agent is which nobody knows for sure: one has come if it began after
  // this one was chosen, by the clock that both times are of.
  const [chosenAt, setChosenAt] = useState<string>();
  const [came, setCame] = useState<string>();
  const agents = last?.agents ?? [],
    found = agents.filter(({ isFound }) => isFound);
  const isFirst = here?.length === 0;
  // Where nobody was here and only one is found there is nothing to choose.
  if (picked === undefined && isFirst && found.length === 1)
    setPicked(found[0]!.id);
  const agent = agents.find((one) => one.id === picked);
  const begun = here?.filter(
    ({ since }) => since && chosenAt && since > chosenAt,
  );
  // Of several that came, the one that can be the chosen one is meant.
  const newest = begun?.find((one) => agent && canBe(agent, one)) ?? begun?.[0];
  if (agent && read && !chosenAt) setChosenAt(read.now);
  if (agent && newest && newest.name !== came) setCame(newest.name);
  const older = agents.filter(({ starts }) => starts !== null),
    isOlder = older.length > 0;
  // Once its command was run it goes by itself.
  useEffect(() => {
    if (!isOlder) return;
    const timer = setTimeout(() => setRound((n) => n + 1), 2_000);
    return () => clearTimeout(timer);
  }, [isOlder, round]);
  function choose(next: string | null) {
    setPicked(next);
    setUnderWay(false);
    setChosenAt(read?.now);
    setCame(undefined);
  }
  // What had the focus can go with a press, or because an agent has come.
  const page = useRef<HTMLDivElement>(null);
  const shows = [picked, isUnderWay, came, isOlder].join();
  const shown = useRef(shows);
  useLayoutEffect(() => {
    if (shown.current === shows) return;
    shown.current = shows;
    if (page.current && isFocusFree(page.current))
      page.current.focus({ preventScroll: true });
  });
  /** The chosen one is here already, as far as names tell. */
  const present = agent && here?.find((one) => one.isOn && canBe(agent, one));
  const isAwaited =
    !!agent &&
    !came &&
    !!last?.isSetUp &&
    !present &&
    (isUnderWay || agent.isAdded);
  return (
    <Dialog
      title="Connect your agent"
      wide
      onClose={onClose}
      actions={
        <>
          {(isUnderWay || came) && (
            <Button onClick={() => choose(null)}>All agents</Button>
          )}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div
        className="connect-agent"
        ref={page}
        tabIndex={-1}
        role="group"
        aria-label="Agents"
      >
        {isFirst && !came && !isUnderWay && (
          <p>
            It can then read the plan before it works, ask you what is yours to
            decide, and mark what it has built.
          </p>
        )}
        {!last && error && <NotRead error={error} rows={0} onRetry={retry} />}
        {/* Whoever is connected stays in sight, whatever one does here. */}
        {!!here?.length && <Here agents={here} />}
        {last && !came && (
          <>
            {older
              .filter((one) => !agent || one === agent)
              .map((one) => (
                <Older key={one.id} agent={one} version={last.version} />
              ))}
            {!isUnderWay && (
              <Choices
                title={isFirst ? "Connect one" : "Connect another"}
                agents={
                  agent ? agents : agents.filter((one) => !older.includes(one))
                }
                id={agent?.id}
                onChoose={choose}
              />
            )}
            {agent && (
              <Add
                key={agent.id}
                agent={agent}
                present={present}
                folder={last.folder}
                isSetUp={last.isSetUp}
                isUnderWay={isUnderWay}
                onUnderWay={() => setUnderWay(true)}
              />
            )}
          </>
        )}
        <Awaited
          name={isAwaited ? agent.name : undefined}
          came={came}
          isAnyOn={!!here?.some(({ isOn }) => isOn)}
        />
      </div>
    </Dialog>
  );
}

const Here = ({ agents }: { agents: readonly AgentHere[] }) => (
  <section>
    <h3>Who has been here</h3>
    <ul className="agents-here">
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
  agent: { name, starts, refresh, allows },
  version,
}: {
  agent: AgentOffer;
  version: string;
}) => (
  <section aria-label={`${name} starts an older Pymtheg`}>
    <h3>{name}</h3>
    <p>
      Its settings start Pymtheg {starts}. This is {version}. This command
      brings that up to date
      {allows && ", and leaves what it may do without asking as it is"}.
    </p>
    <Copied text={refresh} what={`the update for ${name}`} isNext />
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

/** What an agent does before it uses Pymtheg, where nothing of ours says it. */
const asking = {
  asks: (name: string) =>
    `${name} asks you before it uses Pymtheg, unless you told it otherwise.`,
  decides: (name: string) => `${name} decides itself when it asks you.`,
  allows: (name: string) =>
    `${name} uses Pymtheg without asking you, unless you told it otherwise.`,
};
const covers =
  "Pymtheg reads the project and writes its plan and documents, never your source files. In a project you trust it also runs the build tools.";

function Add({
  agent,
  present,
  folder,
  isSetUp,
  isUnderWay,
  onUnderWay,
}: {
  agent: AgentOffer;
  /** One that is connected and can be this one. */
  present: AgentHere | undefined;
  folder: string;
  isSetUp: boolean;
  /** The command was taken along. */
  isUnderWay: boolean;
  onUnderWay: () => void;
}) {
  const { name, command, file, allows, asks, isAdded, isFound, entry } = agent;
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
      {command && (
        <p>
          It adds Pymtheg to {name}’s settings,{" "}
          <strong>for all your projects</strong>.
          {!isFound &&
            ` ${name} was not found on this computer; its settings are prepared all the same.`}
        </p>
      )}
      {command && allows ? (
        <label className="may-use">
          <input
            type="checkbox"
            checked={isLet}
            onChange={(event) => setLet(event.target.checked)}
          />
          <span>
            <strong>
              {name} may use Pymtheg without asking you each time.
            </strong>
            {isAdded &&
              !isLet &&
              " If it was let before, that stays until it is taken out."}
          </span>
        </label>
      ) : (
        asks && <p>{asking[asks](name)}</p>
      )}
      <p>{covers}</p>
      {command && (
        <p>
          <code>{agent.remove}</code> takes {allows && isLet ? "both" : "it"}{" "}
          out again.
        </p>
      )}
    </>
  );
  const theCommand = written && (
    <Copied
      text={written}
      what="the command"
      isNext={!isUnderWay && !isAdded && !present}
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
  const anew = (title: string) => (
    <details>
      <summary>{title}</summary>
      {command && <p>Run this in a terminal.</p>}
      {lines}
      {theCommand ?? byHand}
    </details>
  );
  const start = (
    <>
      <p>Start {name} in this project’s folder:</p>
      <Copied text={folder} what="the folder" />
    </>
  );
  return (
    <>
      <section className="add-agent">
        <h3>
          {present
            ? letters(present.name) === letters(name)
              ? `${name} is connected now`
              : `“${present.name}” is connected now`
            : isAdded
              ? `${name} has Pymtheg already`
              : `Add Pymtheg to ${name}`}
        </h3>
        {isPhone && (
          <p>
            This is for the computer that Studio runs on, not for this phone.
          </p>
        )}
        {present ? (
          <>
            <p>
              {letters(present.name) !== letters(name) &&
                `If that is your ${name}, `}
              {letters(present.name) === letters(name) ? "There" : "there"} is
              nothing more to do.
              {isUnderWay &&
                " What the command changed counts once it is started anew."}
            </p>
            {anew("To add it anew")}
          </>
        ) : isAdded ? (
          <>
            {start}
            {anew("It does not find Pymtheg?")}
          </>
        ) : isUnderWay ? (
          <ol className="in-order">
            <li>
              {command && <p>Run this in a terminal:</p>}
              {theCommand ?? byHand}
            </li>
            <li>{start}</li>
          </ol>
        ) : (
          <>
            {command && <p>This command does it. Run it in a terminal.</p>}
            {lines}
            {theCommand ?? byHand}
            {files}
          </>
        )}
      </section>
      {!isSetUp && (isUnderWay || isAdded) && (
        <p>
          Set up this project too, on Home. Studio can only tell that an agent
          has come where there is a project.
        </p>
      )}
    </>
  );
}

/** After this it is worth saying what helps. */
const patientMs = 60_000;
/** Says that one is awaited, and that one has come. Its line is there from the
 * start and only its words change, so that they are read out. */
function Awaited({
  name,
  came,
  isAnyOn,
}: {
  /** Undefined while none is awaited. */
  name: string | undefined;
  /** What the one that came calls itself. */
  came: string | undefined;
  isAnyOn: boolean;
}) {
  const [isLong, setLong] = useState(false);
  const waits = name !== undefined;
  useEffect(() => {
    if (name === undefined) return;
    const timer = setTimeout(() => setLong(true), patientMs);
    return () => {
      clearTimeout(timer);
      setLong(false);
    };
  }, [name]);
  const other = isAnyOn ? "other " : "";
  return (
    <section
      className={
        came ? "agent-awaited has-come" : waits ? "agent-awaited" : undefined
      }
    >
      <p role="status">
        {came ? (
          <strong>{came} has come.</strong>
        ) : (
          waits &&
          (isLong ? (
            <>
              <strong>No {other}agent has come yet.</strong> Still waiting.
            </>
          ) : (
            <strong>Waiting for {name}.</strong>
          ))
        )}
      </p>
      {came ? (
        <>
          <p>Say this to it first:</p>
          <Copied text={firstWords} what="the words" isProse isNext />
        </>
      ) : (
        waits && (
          <p>
            {!isLong
              ? "This changes by itself once an agent has come."
              : `What usually helps: close ${name} and start it anew in this folder. If it asks whether it may use Pymtheg, say yes there.${isAnyOn ? " If it is one of those above, under the name it gave itself, it is here already." : ""}`}
          </p>
        )
      )}
    </section>
  );
}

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
