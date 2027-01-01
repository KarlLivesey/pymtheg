// SPDX-License-Identifier: MIT
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  recordCandidatesSchema,
  recordCodeLinksSchema,
  type RecordCandidates,
  type RecordCodeLinks as Links,
} from "../../src/shared/record-code-links";
import { api, ApiError, readUntilAnswered, whyNot } from "./api";
import { recordId } from "./display";
import { GraphReadError } from "./GraphReadError";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import { LinkedCodeDifference } from "./LinkedCodeDifference";
import { CodeLinkActions, type OpenCode } from "./CodeLinkActions";
import { CodeSuggestions } from "./CodeSuggestions";
import { LinkCodeSearch } from "./LinkCodeSearch";
import { IndexStatusError, ReindexCode, useCodeIndex } from "./ReindexCode";
import { Menu } from "./ui/Menu";
import { StateMark } from "./ui/StateMark";
import { tellDone } from "./ui/undo";
import { shownLinkState } from "./ui/state";
import { SaidOfLink } from "./questions/SaidInCode";
import { useSaidIn } from "./questions/SaidInFile";
import { WhyOfLink } from "./questions/WhyOfCode";
import { SaveButton, useSavingWaits } from "./SaveButton";

const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : String(e);

/** Its code is not found, or not to be told from others of its name: another
 * declaration can take its place. */
const lost = ({ state }: { state: string }) =>
  state === "missing" || state === "ambiguous";

/** A planning record's requirement links to code (made with `pymtheg link` or MCP). */
export function RecordCodeLinks({
  onOpenCode,
  record,
  hash,
  changes = 0,
  never,
  isAsked,
  planned,
  saidRound,
}: {
  onOpenCode: OpenCode;
  record: string;
  /** The record's own, as it is shown beside this. */
  hash: string;
  /** Counts planning store changes made anywhere; each one reads again. */
  changes?: number;
  /** Code never carries this kind: shown only where some is linked. */
  never: boolean;
  /** Another number whenever something may have been said of the code. */
  saidRound: string;
  /** One wants to link some: shown though there is nothing to tell. */
  isAsked: boolean;
  /** Where the plan has it: shown until code is linked there. */
  planned?:
    | {
        /** Something of it is being written: it stays, whatever is read. */
        isWritten: boolean;
        shown: ReactNode;
      }
    | undefined;
}) {
  // Bumped after linking or removing, to read the record's links again.
  const [version, setVersion] = useState(0);
  // Keyed by record and read. While a newer read runs, the record's last
  // links stay shown (marked as updating), but never an older "No code".
  const key = `${record}\n${version}\n${changes}`;
  // Retry just the failed read. A version bump would also refresh the
  // index status, the other read and the user's code search.
  const heading = useRef<HTMLHeadingElement>(null);
  const section = useRef<HTMLElement>(null);
  // A link removed elsewhere takes its row with it, whatever has the focus there.
  const row = useFocusOnRemoval(heading);
  const [linksAttempt, setLinksAttempt] = useState(0);
  const [candidateAttempt, setCandidateAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    links?: Links;
    error?: string;
  } | null>(null);
  // A read a newer one replaces is cancelled, so a burst of changes never
  // leaves reads queued behind each other.
  useEffect(() => {
    const request = new AbortController();
    readUntilAnswered(
      "architecture/code-links?record=" + encodeURIComponent(record),
      request.signal,
    )
      .then(
        (value) =>
          !request.signal.aborted &&
          setLoaded({ key, links: recordCodeLinksSchema.parse(value) }),
      )
      .catch(
        (e: unknown) =>
          !request.signal.aborted &&
          setLoaded({
            key,
            error: `Linked code could not be read: ${errorMessage(e)}`,
          }),
      );
    return () => request.abort();
  }, [record, key, linksAttempt]);
  // Suggestions are independent of the linked code.
  const [candidates, setCandidates] = useState<{
    key: string;
    found?: RecordCandidates;
    error?: string;
  } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    readUntilAnswered(
      "architecture/code-links/candidates?record=" + encodeURIComponent(record),
      request.signal,
    )
      .then(
        (value) =>
          !request.signal.aborted &&
          setCandidates({ key, found: recordCandidatesSchema.parse(value) }),
      )
      .catch(
        (e: unknown) =>
          !request.signal.aborted &&
          setCandidates({
            key,
            error: errorMessage(e),
          }),
      );
    return () => request.abort();
  }, [record, key, candidateAttempt]);
  // Every read replaces the rows: the open preview is kept by what its row is
  // about, and closes once no row is about it any more.
  const [preview, setPreview] = useState("");
  const [previewed, setPreviewed] = useState("");
  const previewOf = (row: string) => ({
    open: preview === row,
    onToggle: () => setPreview(preview === row ? "" : row),
    onSource: setPreviewed,
  });
  /** The link of which one asked why its code is as it is. */
  const [askedOf, setAskedOf] = useState("");
  const linkRow = (link: Links["links"][number]) =>
    `link ${link.id} ${link.ref}`;
  // Whoever has a link's source open decides by what they see: nothing of the
  // row is changed until that is the code the link is about.
  const showsOther = (link: Links["links"][number]) =>
    !!link.ref && preview === linkRow(link) && previewed !== link.sourceDigest;
  // An edit can fail after a newer read has already shown the saved links.
  // Its error belongs to this record, not to any particular read.
  const [editError, setEditError] = useState("");
  const [notice, setNotice] = useState("");
  const reload = useCallback(() => {
    setEditError("");
    setVersion((v) => v + 1);
  }, []);
  const codeIndex = useCodeIndex(changes + version);
  // A link changed elsewhere since it was shown (409): say so and show it
  // as it is now.
  const failed = (e: unknown) => {
    if (e instanceof ApiError && e.status === 409) {
      setNotice(e.message);
      reload();
      return;
    }
    setNotice("");
    setEditError(whyNot("Could not update linked code", e));
  };
  // A done change is told by the code's name, not the link's ID; any other
  // answer (unchanged, refused) as the server words it.
  const told = (
    done: string,
    name: string,
    notice: (name: string) => string,
  ) => {
    const inside = section.current?.contains(document.activeElement);
    return (value: unknown) => {
      const answer = value as { status: string; message: string };
      setNotice(answer.status === done ? notice(name) : answer.message);
      // What was pressed goes with what it was about, often before the
      // answer: the change is announced first.
      const { activeElement } = document;
      if (
        inside &&
        (activeElement === document.body ||
          section.current?.contains(activeElement))
      )
        heading.current?.focus({ preventScroll: true });
      reload();
    };
  };
  /** The same for a change of a link, with its way back. */
  const changed = (words: string, name: string) => {
    const tell = told("refreshed", name, () => "");
    const at = section.current;
    return (value: unknown) => {
      tell(value);
      const { status, undo } = value as { status: string; undo?: string };
      if (status !== "refreshed") return;
      tellDone({
        text: words,
        undo: async () => {
          await api("architecture/code-links/undo", { undo });
          reload();
        },
        here: () => !!at?.getClientRects().length,
        focus: () => heading.current?.focus({ preventScroll: true }),
      });
    };
  };
  // Accept a changed link after review (the CLI and MCP refresh), as shown:
  // also while the links are read again, as the server refuses it if the code
  // or the record is another by now. A second press on the same row is none.
  const accepted = useRef<Links["links"][number]>(undefined);
  const accept = (link: Links["links"][number]) => {
    if (accepted.current === link) return;
    accepted.current = link;
    api("architecture/code-links/refresh", {
      link: link.id,
      expectedTarget: link.target,
      expectedSource: link.sourceDigest,
      expectedRecord: hash,
    })
      .then(changed(`Said that ${link.name} still fits`, link.name))
      .catch((e: unknown) => {
        accepted.current = undefined;
        failed(e);
      });
  };
  // Link a proposed or candidate symbol the user chose (never automatic).
  const linkSymbol = (ref: string, name: string) =>
    api("architecture/code-links/add", { record, selector: ref })
      .then(told("created", name, (n) => `Linked ${n} to this record.`))
      .catch((e: unknown) => {
        setNotice("");
        setEditError(whyNot("Could not link code", e));
      });
  const moved = (name: string) => changed(`The link goes to ${name} now`, name);
  /** The link whose code is gone goes to this declaration instead. */
  const relink = (link: Links["links"][number], ref: string, name: string) =>
    api("architecture/code-links/refresh", {
      link: link.id,
      expectedTarget: link.target,
      to: ref,
    })
      .then(moved(name))
      .catch(failed);
  // Retargeting keeps the link ID, but needs a fresh confirmation.
  const [confirming, setConfirming] = useState<{
    link: string;
    expectedTarget: string;
  }>();
  const [removing, setRemoving] = useState("");
  const savingWaits = useSavingWaits();
  const remove = async () => {
    if (!confirming || removing || reading) return;
    heading.current?.focus({ preventScroll: true });
    setConfirming(undefined);
    setRemoving(confirming.link);
    try {
      await api("architecture/code-links/remove", confirming);
      reload();
    } catch (e) {
      failed(e);
    } finally {
      setRemoving("");
    }
  };
  const current = loaded?.key === key ? loaded : null,
    previous = loaded?.key.startsWith(record + "\n") ? loaded : null,
    reading = !current,
    shownLinks = (current ?? previous)?.links ?? null,
    links = reading && !shownLinks?.links.length ? null : shownLinks,
    error = [editError, current?.error].filter(Boolean).join(" ");
  const files = [...new Set(links?.links.map(({ path }) => path))].join("\n"),
    said = useSaidIn(
      files ? { links: recordId(record) } : null,
      `${saidRound} ${files}`,
    );
  function removalControls(link: Links["links"][number]) {
    if (removing === link.id) return <span role="status">Removing link…</span>;
    const open =
      confirming?.link === link.id && confirming.expectedTarget === link.target;
    const waits = reading || showsOther(link) || !!savingWaits;
    const blocked = !open && (waits || !!removing);
    // Where its code is gone that is what one may want; else it is in the menu.
    if (!open && !lost(link)) return null;
    // Keep focus on the same button. A second activation keeps the link.
    return (
      <span
        role={open ? "group" : undefined}
        aria-label={open ? `Remove link to ${link.name}?` : undefined}
      >
        {open && "Remove this link? Its history is kept. "}
        <button
          type="button"
          className="text-link"
          data-remove-link={link.id}
          autoFocus={!lost(link)}
          aria-expanded={open}
          aria-disabled={blocked}
          title={savingWaits}
          onClick={() => {
            if (blocked) return;
            if (open && !lost(link))
              section.current
                ?.querySelector<HTMLElement>(
                  `[data-link="${CSS.escape(link.id)}"] .link-more`,
                )
                ?.focus();
            setConfirming(
              open ? undefined : { link: link.id, expectedTarget: link.target },
            );
          }}
        >
          {open ? "Keep link" : `Remove link to ${link.name}`}
        </button>
        {open && (
          <>
            {" "}
            <button
              type="button"
              className="text-link"
              aria-disabled={waits}
              onClick={() => void (waits || remove())}
            >
              Remove
            </button>
          </>
        )}
      </span>
    );
  }
  const proposal = links?.proposal;
  const proposedId = proposal?.status === "proposed" ? proposal.ref : null;
  const linked = shownLinks?.links ?? [];
  const isPlannedShown =
    !!planned &&
    (planned.isWritten || (shownLinks !== null && !shownLinks.isWherePlanned));
  // Of a record that only has its name nothing is told here either.
  const isEmpty =
    !linked.length &&
    !error &&
    !proposal &&
    !(candidates?.found?.clear && candidates.key.startsWith(record + "\n"));
  if (!linked.length && !isPlannedShown && (never || (isEmpty && !isAsked)))
    return null;
  return (
    <section ref={section} aria-labelledby="record-code-links">
      <h3 id="record-code-links" ref={heading} tabIndex={-1}>
        Code
      </h3>
      {error && (
        <div role="alert">
          <GraphReadError
            error={error}
            label="Reload linked code"
            retry={() => {
              heading.current?.focus();
              setEditError("");
              setLoaded({ key });
              setLinksAttempt((n) => n + 1);
            }}
          />
        </div>
      )}
      {/* In one place, whatever is read: one may be writing in it. */}
      {isPlannedShown && planned.shown}
      {!links ? (
        !current?.error && <p role="status">Reading linked code…</p>
      ) : !links.links.length ? (
        <>
          {!isPlannedShown && <p className="muted">None is linked yet.</p>}
          {proposal && proposedId ? (
            <div>
              Proposed from the planned location: the {proposal.kind}{" "}
              <code>{proposal.name}</code> in{" "}
              <code>
                {proposal.path}
                {proposal.line ? ":" + proposal.line : ""}
              </code>
              . <span className="muted">{proposal.reason}</span>{" "}
              <CodeLinkActions
                id={proposedId}
                onOpenCode={onOpenCode}
                label={`${proposal.name ?? "the proposal"} in ${proposal.path ?? "the planned location"}`}
                fallback={heading}
                {...previewOf(`proposal ${proposedId}`)}
              >
                <SaveButton
                  type="button"
                  onClick={() =>
                    void linkSymbol(proposedId, proposal.name ?? proposedId)
                  }
                >
                  Link {proposal.kind} {proposal.name}
                </SaveButton>
              </CodeLinkActions>
            </div>
          ) : (
            proposal && <p className="muted">{proposal.reason}</p>
          )}
        </>
      ) : (
        <>
          <ul>
            {links.links.map((link) => (
              <li key={link.id} ref={row} data-link={link.id} tabIndex={-1}>
                <StateMark state={shownLinkState(link.state)}>
                  <span className="sr-only">
                    {shownLinkState(link.state).word}
                  </span>
                </StateMark>
                {link.ref ? (
                  <CodeLinkActions
                    id={link.ref}
                    refresh={links}
                    label={`linked ${link.name} in ${link.path}`}
                    name={link.name}
                    fallback={heading}
                    {...previewOf(linkRow(link))}
                  >
                    <LinkPlace link={link} />
                  </CodeLinkActions>
                ) : (
                  <>
                    <code>{link.name}</code> <LinkPlace link={link} />
                  </>
                )}
                {(link.ref || !lost(link)) && (
                  <LinkMenu
                    link={link}
                    onOpenCode={onOpenCode}
                    onWhy={() => setAskedOf(askedOf === link.id ? "" : link.id)}
                    onRemove={
                      lost(link) || removing || reading || showsOther(link)
                        ? undefined
                        : () =>
                            setConfirming({
                              link: link.id,
                              expectedTarget: link.target,
                            })
                    }
                    savingWaits={savingWaits}
                  />
                )}
                {(link.state !== "ok" || link.recordChanged) && (
                  <p className="link-trouble">
                    {link.state !== "ok" && link.message}
                    {link.state !== "ok" && link.recordChanged && " · "}
                    {link.recordChanged &&
                      "This record changed since the link was reviewed"}
                  </p>
                )}
                {removalControls(link)}
                {link.sourceDigest &&
                  (link.state === "changed" ||
                    link.state === "moved" ||
                    link.recordChanged) && (
                    <>
                      {" "}
                      <button
                        type="button"
                        data-still-fits={link.id}
                        className="text-link"
                        title={savingWaits}
                        aria-disabled={
                          !!savingWaits ||
                          showsOther(link) ||
                          removing === link.id
                        }
                        onClick={() => {
                          if (
                            savingWaits ||
                            showsOther(link) ||
                            removing === link.id
                          )
                            return;
                          accept(link);
                        }}
                      >
                        {link.name} still fits
                      </button>{" "}
                      <small className="muted">
                        Changes after this are shown again.
                      </small>
                    </>
                  )}
                {link.state === "changed" && (
                  <LinkedCodeDifference link={link.id} readKey={current?.key} />
                )}
                {link.ref && (
                  <SaidOfLink
                    symbol={link.ref}
                    file={link.path}
                    said={said}
                    round={saidRound}
                  />
                )}
                {link.ref && askedOf === link.id && (
                  <WhyOfLink
                    symbol={link.ref}
                    name={link.name}
                    record={recordId(record)}
                    round={changes + version}
                  />
                )}
              </li>
            ))}
          </ul>
          {reading && <p role="status">Updating linked code…</p>}
          {codeIndex.indexExists !== false && links.staleFiles > 0 && (
            <p className="muted">
              {links.staleFiles} source files changed since the last code index;
              re-index to update these states.
            </p>
          )}
        </>
      )}
      <MoreCode
        key={record}
        needed={isAsked || linked.some(lost)}
        none={!shownLinks?.links.length}
        found={
          candidates?.found?.clear && candidates.key.startsWith(record + "\n")
            ? candidates.found.candidates.length
            : 0
        }
      >
        {candidates?.key === key &&
          (candidates.error ? (
            <div role="alert">
              <GraphReadError
                error={`Candidate code could not be read: ${candidates.error}`}
                label="Retry suggestions"
                retry={() => {
                  heading.current?.focus();
                  setCandidates({ key });
                  setCandidateAttempt((n) => n + 1);
                }}
              />
            </div>
          ) : !candidates.found ? (
            <p role="status">Reading code suggestions…</p>
          ) : candidates.found.candidates.length ||
            // That nothing fits is said where nothing is linked.
            (!shownLinks?.links.length && codeIndex.indexExists !== false) ? (
            <CodeSuggestions
              key={record}
              found={candidates.found}
              linked={!!shownLinks?.links.length}
              lost={reading ? [] : (links?.links.filter(lost) ?? [])}
              onOpenCode={onOpenCode}
              fallback={heading}
              previewOf={(ref) => previewOf(`candidate ${ref}`)}
              onLink={linkSymbol}
              onRelink={relink}
            />
          ) : null)}
        {previous && (
          <LinkCodeSearch
            onOpenCode={onOpenCode}
            missing={reading ? undefined : (links?.links.filter(lost) ?? [])}
            readKey={key}
            record={record}
            indexed={codeIndex.indexExists ?? true}
            onLinked={reload}
            onReplacing={moved}
          />
        )}
      </MoreCode>
      {notice && <p role="status">{notice}</p>}
      <IndexStatusError index={codeIndex} />
      {codeIndex.indexExists === false && (
        <p role="status">
          The code has not been indexed yet. Re-index it to check and link code.
        </p>
      )}
      <ReindexCode
        hideIdle
        isQuiet={codeIndex.indexExists !== false}
        saysAge={codeIndex.indexExists !== false}
        onIndexed={reload}
      />
    </section>
  );
}

const LinkPlace = ({
  link: { path, line },
}: {
  link: Links["links"][number];
}) => (
  <code className="link-place" title={path}>
    {path}
    {line ? `:${line}` : ""}
  </code>
);

/** What else can be done with a link, at the end of its line. */
function LinkMenu({
  link: { name, path, ref },
  onOpenCode,
  onWhy,
  onRemove,
  savingWaits,
}: {
  link: Links["links"][number];
  onOpenCode: OpenCode;
  onWhy: () => void;
  /** None while it cannot be removed. */
  onRemove: (() => void) | undefined;
  savingWaits: string | undefined;
}) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <Menu
      className="in-place-menu link-more"
      label=""
      ariaLabel={`More for ${name}`}
      buttonRef={button}
      items={[
        ...(ref
          ? [
              {
                label: "Open in code graph",
                onSelect: () => onOpenCode(path, ref, button.current!),
              },
              { label: "Why is it as it is?", onSelect: onWhy },
            ]
          : []),
        {
          // The link can have another name while this is open.
          id: "remove",
          label: `Remove link to ${name}`,
          disabled: !onRemove,
          reason: savingWaits,
          onSelect: () => onRemove?.(),
        },
      ]}
    />
  );
}

/** Code to link: folded, with how much is suggested; at hand where some that
 * was linked is gone. Once open it stays so, whatever is linked meanwhile. */
function MoreCode({
  needed,
  none,
  found,
  children,
}: {
  needed: boolean;
  /** None is linked. */
  none: boolean;
  /** How many are suggested, where one fits clearly. */
  found: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(needed);
  const [was, setWas] = useState(needed);
  if (was !== needed) {
    setWas(needed);
    if (needed) setOpen(true);
  }
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary data-more-code>
        {needed || none ? "Link its code" : "Link more code"}
        {found > 0 && (
          <span className="muted">
            {" "}
            · {found} {found === 1 ? "suggestion" : "suggestions"}
          </span>
        )}
      </summary>
      {children}
    </details>
  );
}
