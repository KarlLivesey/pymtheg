// SPDX-License-Identifier: MIT
// Setting up a project: what it is called, whether the languages' tools may run
// on it, and the documents that were found in it.
import { useContext, useEffect, useRef, useState } from "react";
import { LeftOut, LeftOutHere } from "./LeftOut";
import type { z } from "zod";
import { capacitySummary } from "../../src/architecture/import-policy";
import type { importResolutionSchema } from "../../src/architecture/schema";
import {
  projectSetupSchema,
  type ProjectSetup as Setup,
} from "../../src/shared/project-setup";
import type { TrustAnswered } from "../../src/shared/config";
import { dayName } from "../../src/shared/said-time";
import { answeredBy, trustInShort } from "../../src/shared/trust-words";
import type { WorkspaceIdentity } from "../../src/shared/workspace";
import { api, ApiError } from "./api";
import { answerFor, type Said } from "./documents/answers";
import {
  addedWords,
  addWords,
  countsOf,
  documentsOf,
  type Counts,
} from "./documents/bringing";
import { Names, Noticed } from "./documents/Found";
import type { Conflict } from "./documents/useBringing";
import { WhichStays } from "./documents/WhichStays";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { tellDone } from "./ui/undo";
import { useStaysOpen } from "./ui/useStaysOpen";
import "./project-setup.css";

type Resolutions = z.infer<typeof importResolutionSchema>[];
type Trust = "trusted" | "source-only";

export function ProjectSetup({
  name,
  workspace,
  trust: answered,
  trustAnswered,
  isBound,
  onClose,
  onUpdate,
}: {
  name: string;
  workspace: WorkspaceIdentity | null;
  trust: Trust | "unanswered" | null;
  trustAnswered: TrustAnswered | undefined;
  /** The project's own settings say source only, for everybody. */
  isBound: boolean;
  onClose: () => void;
  onUpdate: (result: Setup) => void;
}) {
  const [called, setCalled] = useState(workspace?.name ?? name);
  // Trusted is the usual case (D22).
  const [trust, setTrust] = useState<Trust>(
    isBound ? "source-only" : "trusted",
  );
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Setup | null>(null);
  const [areBrokenAllowed, allowBroken] = useState(false);
  const { close } = useStaysOpen(!!busy, onClose);
  // What is asked is read first: one begins at the dialog, and not in a field
  // or on a button that a second Enter would send. So after each answer.
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result || error) body.current?.focus();
  }, [result, error]);
  const isAsked = !result && (!workspace || answered === "unanswered");

  async function run(isAdding: boolean, resolutions?: Resolutions) {
    setBusy(isAdding ? "Adding them…" : "Looking for documents…");
    setError("");
    try {
      const value = projectSetupSchema.parse(
        await api("project/initialize", {
          name: called.trim(),
          importDocuments: isAdding,
          allowBrokenLinks: areBrokenAllowed,
          // The settings of the project bind: there is no answer to keep.
          ...(isAsked && !isBound ? { trust } : {}),
          ...(resolutions ? { resolutions } : {}),
          ...(isAdding || resolutions
            ? { previewToken: result?.documentation.previewToken }
            : {}),
        }),
      );
      onUpdate(value);
      const { status, changes } = value.documentation;
      if (isAdding && (status === "imported" || status === "unchanged")) {
        if (changes)
          tellDone({
            text: addedWords(countsOf({ summary: changes })),
            here: () => false,
          });
        return onClose();
      }
      setResult(value);
      if (!isAdding) allowBroken(false);
    } catch (error) {
      // What was looked at is no longer so: one looks once more.
      if (error instanceof ApiError && error.status === 409) setResult(null);
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy("");
    }
  }

  const docs = result?.documentation;
  const review = docs?.review;
  const counts =
    docs?.changes && countsOf({ ...review, summary: docs.changes });
  const canAdd =
    !!docs?.previewToken &&
    !review?.capacity?.blockedBy &&
    !review?.conflicts.length &&
    !!counts &&
    !!addWords(counts);
  const isBroken = !!review?.newlyBrokenAuthoredLinks.length;
  return (
    <Dialog
      title={
        isAsked
          ? "Set up this project"
          : `${result?.workspace.name ?? workspace?.name ?? called} is set up`
      }
      onClose={onClose}
      actions={
        isAsked ? (
          <>
            <Button disabled={!!busy} onClick={close}>
              Cancel
            </Button>
            <Button
              look="primary"
              type="submit"
              form="project-setup"
              disabled={!!busy}
              reason={called.trim() ? undefined : "First say what it is called"}
            >
              {busy ? "Setting it up…" : "Set it up"}
            </Button>
          </>
        ) : !result ? (
          <>
            <Button disabled={!!busy} onClick={close}>
              Close
            </Button>
            <Button
              look="primary"
              disabled={!!busy}
              onClick={() => void run(false)}
            >
              {busy || "Look for documents"}
            </Button>
          </>
        ) : canAdd ? (
          <>
            <Button disabled={!!busy} onClick={close}>
              Not now
            </Button>
            <Button
              look="primary"
              disabled={!!busy}
              reason={
                isBroken && !areBrokenAllowed
                  ? "First say that these links may lead nowhere"
                  : undefined
              }
              onClick={() => void run(true)}
            >
              {busy || addWords(counts)}
            </Button>
          </>
        ) : (
          <Button
            look={review?.conflicts.length ? "secondary" : "primary"}
            disabled={!!busy}
            onClick={close}
          >
            {review?.conflicts.length ? "Not now" : "Go on"}
          </Button>
        )
      }
    >
      <div ref={body} className="project-setup" data-wanted tabIndex={-1}>
        {isAsked ? (
          <form
            id="project-setup"
            // A held Enter, from the button that led here, sets up nothing.
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.repeat) event.preventDefault();
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (called.trim() && !busy) void run(false);
            }}
          >
            {workspace ? (
              <p>
                {workspace.name} was set up already, and not on this machine.
              </p>
            ) : (
              <Field label="What is it called?" hint={<IntoGit />}>
                <input
                  className="text-input"
                  value={called}
                  maxLength={160}
                  disabled={!!busy}
                  onChange={(event) => setCalled(event.target.value)}
                />
              </Field>
            )}
            <MayToolsRun
              isBound={isBound}
              trust={trust}
              onTrust={setTrust}
              isBusy={!!busy}
            />
          </form>
        ) : !result ? (
          <TrustSaid
            trust={answered}
            answered={trustAnswered}
            isBound={isBound}
          />
        ) : null}
        {error && <p role="alert">{error}</p>}
        {docs && (
          <section aria-label="Documents of the project">
            {docs.status === "unavailable" ? (
              <p>Its documents could not be looked for. {docs.message}</p>
            ) : counts && (canAdd || review?.conflicts.length) ? (
              <FoundThere counts={counts} asked={review?.conflicts ?? []} />
            ) : review?.capacity?.blockedBy ? (
              <p>
                <strong>
                  {documentsOf(docs.total ?? 0)}{" "}
                  {docs.total === 1 ? "was" : "were"} found in it, and{" "}
                  {docs.total === 1 ? "does" : "do"} not fit in the plan.
                </strong>{" "}
                Nothing was added.
              </p>
            ) : (
              <p>
                {!docs.total
                  ? "No documents were found in it. The first thing to do is to say what you want to build."
                  : counts?.stay.length
                    ? `${documentsOf(counts.stay.length)} ${counts.stay.length === 1 ? "has" : "have"} other words here than in its files, and ${counts.stay.length === 1 ? "stays" : "stay"} so.`
                    : "Its documents are here already, as they are in its files."}
              </p>
            )}
            {!!review?.conflicts.length && (
              <TwoVersions
                key={docs.previewToken}
                conflicts={review.conflicts}
                isBusy={!!busy}
                onSaid={(said) => void run(false, said)}
              />
            )}
            {review?.capacity?.blockedBy &&
              capacitySummary(review.capacity).map((line) => (
                <p key={line}>{line}</p>
              ))}
            {isBroken && (
              <section aria-label="Planning links affected by setup">
                <p>After this, links of your plan lead nowhere:</p>
                <ul>
                  {review.newlyBrokenAuthoredLinks.map((link, i) => (
                    <li key={i}>
                      {link.name}: {link.target}
                    </li>
                  ))}
                </ul>
                <label>
                  <input
                    type="checkbox"
                    checked={areBrokenAllowed}
                    onChange={(event) => allowBroken(event.target.checked)}
                  />{" "}
                  They may lead nowhere
                </label>
              </section>
            )}
            <Noticed warnings={docs.warnings ?? []} />
            {canAdd && (
              <p className="muted">
                Later you find them under Documents, Add documents.
              </p>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}

/** Whoever reads it decides by it what they write. */
function IntoGit() {
  const leftOut = useContext(LeftOut);
  if (leftOut?.all !== undefined) return <LeftOutHere />;
  return (
    <>
      <LeftOutHere />
      Into Git with the project go its name, the plan and its versions, its
      documents, and what is asked, answered and said. Whoever says or changes
      something is named there, by the name Git has for them or the one they
      give here. Drafts, private documents and what is said “only here” stay on
      this machine.
    </>
  );
}

function MayToolsRun({
  isBound,
  trust,
  onTrust,
  isBusy,
}: {
  isBound: boolean;
  trust: Trust;
  onTrust: (trust: Trust) => void;
  isBusy: boolean;
}) {
  if (isBound) return <Bound />;
  return (
    <fieldset className="trust-question" disabled={isBusy}>
      <legend>May the languages’ own tools run here?</legend>
      {(
        [
          ["trusted", "Yes, I trust this project"],
          ["source-only", "No, only read it"],
        ] as const
      ).map(([answer, words]) => (
        <label key={answer}>
          <input
            type="radio"
            name="trust"
            checked={trust === answer}
            onChange={() => onTrust(answer)}
          />
          <strong>{words}</strong>
          <span>{trustInShort[answer]}</span>
        </label>
      ))}
      <p className="muted">
        Your answer is kept on this machine alone. <code>pymtheg init</code>{" "}
        says it in full.
      </p>
    </fieldset>
  );
}

/** Said by the project itself: nothing of it is kept on this machine. */
const Bound = () => (
  <p>
    The project’s own settings say that it is only read, for everybody.{" "}
    {trustInShort["source-only"]}
  </p>
);

function TrustSaid({
  trust,
  answered,
  isBound,
}: {
  trust: Trust | "unanswered" | null;
  answered: TrustAnswered | undefined;
  isBound: boolean;
}) {
  if (isBound) return <Bound />;
  if (trust !== "trusted" && trust !== "source-only") return null;
  return (
    <>
      <p>
        <strong>
          {trust === "trusted" ? "It is trusted." : "It is only read."}
        </strong>{" "}
        {trustInShort[trust]}
      </p>
      {answered && (
        <p>
          Answered by {answeredBy(answered)},{" "}
          {dayName(new Date(answered.at), new Date())}.
        </p>
      )}
      <p className="muted">
        That is kept on this machine alone. To be asked again, run{" "}
        <code>pymtheg trust --revoke</code>.
      </p>
    </>
  );
}

/** What was found, by what adding it does. */
function FoundThere({
  counts: { added, changed, removed, stay },
  asked,
}: {
  counts: Counts;
  asked: Conflict[];
}) {
  const isFirst =
    !changed.length && !removed.length && !asked.length && !stay.length;
  return (
    <>
      {isFirst && (
        <p>
          <strong>
            {documentsOf(added.length)} {added.length === 1 ? "was" : "were"}{" "}
            found in it.
          </strong>{" "}
          Added to the plan, their headings can become records. The files stay
          as they are.
        </p>
      )}
      <Names title="New" isAlone={isFirst} paths={added} />
      <Names title="Changed in its files, and replaced here" paths={changed} />
      <Names title="With other words here, and they stay" paths={stay} />
      <Names
        title="No longer among its files, and taken out here too (the history keeps them)"
        paths={removed}
      />
    </>
  );
}

/** Documents that are here with other words than in the project's files. */
function TwoVersions({
  conflicts,
  isBusy,
  onSaid,
}: {
  conflicts: Conflict[];
  isBusy: boolean;
  onSaid: (choices: Resolutions) => void;
}) {
  const [choices, setChoices] = useState<Record<string, Said>>({});
  const said = conflicts.flatMap((one) => {
    const { path, localHash, incomingHash } = one,
      choice = answerFor(one, choices[path]);
    return choice ? [{ path, localHash, incomingHash, choice }] : [];
  });
  return (
    <section
      className="setup-versions"
      aria-label="Documents with two versions"
    >
      <WhichStays
        conflicts={conflicts}
        choices={choices}
        onChoose={(more) => setChoices({ ...choices, ...more })}
        isRenewed
      />
      <Button
        look="primary"
        disabled={isBusy}
        reason={
          said.length < conflicts.length
            ? conflicts.length === 1
              ? "First say which one stays"
              : "First say which ones stay"
            : undefined
        }
        onClick={() => onSaid(said)}
      >
        See what that does
      </Button>
    </section>
  );
}
