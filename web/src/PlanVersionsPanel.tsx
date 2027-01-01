// SPDX-License-Identifier: MIT
/** Plan versions: what each version planned, what is built (from code links),
 * the open version's actions, and drift between planned and code connections. */
import {
  doneAndLeft,
  finishedWords,
  goOn,
  nameAfter,
  WhatBecomes,
} from "./plan/WhatBecomes";
import { howFar, type ProgressCounts } from "../../src/shared/version-progress";
import { Empty } from "./ui/Empty";
import type { ViewPart } from "./usePlaces";
import {
  Activity,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import {
  versionItemsPath,
  type VersionPage,
  type VersionItem,
} from "./useVersionItems";
import { VersionDrift } from "./VersionDrift";
import type { OpenCode } from "./CodeLinkActions";
import {
  PlannedRecords,
  type ChangeVersion,
  type ScopeDraft,
} from "./PlannedRecords";
import { NextToBuild } from "./NextToBuild";
import { PlanVersionPicker } from "./PlanVersionPicker";
import { ReviewGates } from "./ReviewGates";
import { api, ApiError, readUntilAnswered } from "./api";
import {
  coalescedRead,
  readForChange,
  readNow,
  whileWriting,
} from "./coalescedRead";
import { CodeIndexNotice, ReindexCode } from "./ReindexCode";
import { shownRecordId } from "./display";
import { useOutsideVersion } from "./plan/useOutsideVersion";
import { RecordField } from "./search/RecordField";
import { tellDone } from "./ui/undo";
import { SaveButton } from "./SaveButton";
import { Button } from "./ui/Button";
import { versionName } from "../../src/shared/project-sentence";
import type { IsYours } from "./plan/slates";
import { VersionPart } from "./plan/VersionPart";
import {
  BeforeFinished,
  useVersionRoof,
  VersionRoof,
} from "./plan/VersionStanding";
import "./plan/versions.css";
import { useUnreadHere } from "./plan-unread";
import { StudioAway, WhileUnread } from "./StudioAway";

const noRefusal = { why: "", isCodeBehind: false };
const bare = (id: string) => id.replace(/^plan:/, "");

interface Version extends VersionPage {
  title: string;
  note: string;
  progress: ProgressCounts;
  groups: { group: string; progress: ProgressCounts }[];
  /** Open version: records in the current plan whose linked code is gone. */
  missingCode: Omit<VersionItem, "group" | "state" | "reason">[];
  missingCodeTotal: number;
}
interface Status {
  revision: string;
  versions: { id: string; title: string; status: string; items: number }[];
  versionsTotal: number;
  version: Version | null;
  graph: { staleFiles: string[]; complete: boolean } | null;
}

const nothingStored: Status = {
  revision: "",
  versions: [],
  versionsTotal: 0,
  version: null,
  graph: null,
};

/** "5 of 26 built, 21 to build; 8 dropped": what is in it no longer is told
 * apart from what is, and what is left is not counted where the roof below
 * says it. */
function progressText(c: ProgressCounts, isLeftBelow: boolean) {
  const { total } = howFar(c),
    toBuild = isLeftBelow ? 0 : c.planned + c.unverified;
  const named = (...counts: [number, string][]) =>
    counts.flatMap(([n, word]) => (n ? `${n} ${word}` : []));
  return [
    [
      total ? `${c.built} of ${total} built` : "No record is left in it",
      ...named([c.accepted, "accepted"], [toBuild, "to build"]),
    ],
    named(
      [c.dropped, "dropped"],
      [c.carried, "carried"],
      [c.disabled, "optional disabled"],
    ),
  ]
    .flatMap((part) => part.join(", ") || [])
    .join("; ");
}

/** Plan versions panel. `onChanged` refreshes the surrounding architecture
 * view after a change saves a new plan checkpoint; each count of `changes`
 * (a planning store change made anywhere, received at `changedAt`) reads the
 * versions again unless a read started after it was received. */
export function PlanVersionsPanel({
  onChanged,
  onOpenRecord,
  onOpenCode,
  changes = 0,
  changedAt = 0,
  goTo,
  isYours,
  isCovered,
  onOpenGroup,
}: {
  onChanged: () => void;
  onOpenRecord: (item: string) => void;
  onOpenCode: OpenCode;
  changes?: number;
  changedAt?: number;
  /** Where someone comes to; another `count` each time. */
  goTo?: { at: ViewPart; count: number } | undefined;
  /** Whether a question is one that whoever is here answers. */
  isYours: IsYours;
  /** A form is open above it. */
  isCovered: boolean;
  onOpenGroup: (group: string) => void;
}) {
  const [selected, setSelected] = useState("");
  const [toBuildOnly, setToBuildOnly] = useState(false);
  const [status, setStatus] = useState<
    (Status & { toBuildOnly: boolean }) | null
  >(null);
  const [error, setError] = useState("");
  // A failed read can be retried separately from a failed save.
  const [readError, setReadError] = useState("");
  const unread = useUnreadHere(!!readError);
  const [busy, setBusy] = useState(false);
  /** Undefined until someone writes in it. */
  const [writtenId, setNextId] = useState<string>();
  const [nextTitle, setNextTitle] = useState("");
  const [becomes, setBecomes] = useState(goOn);
  /** Why the version could not be finished or started: said at the button. */
  const [refusal, setRefusal] = useState(noRefusal);
  const refuse = (why: string, error?: unknown) =>
    setRefusal({
      why,
      isCodeBehind:
        error instanceof ApiError && error.conflictKind === "code-behind",
    });
  // Both stand once the versions are read.
  /** The version that was finished here. Until the next one is read the form
   * waits. */
  const [ended, setEnded] = useState<string>();
  const nextName = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const reviews = useRef<HTMLHeadingElement>(null);
  /** What is done seldom stands behind a button, until it is asked for or
   * something is written in it. */
  const [isAdding, setIsAdding] = useState(false),
    [isFinishing, setIsFinishing] = useState(false),
    [leftForm, setLeftForm] = useState(0);
  const isAskedFor = goTo?.at === "form" && goTo.count !== leftForm;
  const isFormOpen = isFinishing || isAskedFor || !!(writtenId || nextTitle);
  const [marking, setMarking] = useState<ScopeDraft | null>(null);
  const [adding, setAdding] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [addGroup, setAddGroup] = useState("");
  // Looking at a record or an older version keeps the open version's
  // drafts. A new open version must not inherit them.
  // Undefined until the versions are read, null where none is open.
  const [draftVersion, setDraftVersion] = useState<string | null>();
  const openId = status
    ? (status.versions.find((v) => v.status === "open")?.id ?? null)
    : undefined;
  /** Somebody else began a version, or finished this one, while the form was
   * open here: what was written in it. */
  const [overtaken, setOvertaken] = useState<{
    finished: string | null;
    written: string;
  } | null>(null);
  if (draftVersion !== openId) {
    setDraftVersion(openId);
    // What was said of one version is not said of the next.
    if (draftVersion !== undefined) {
      const written = [
        writtenId ?? "",
        nextTitle,
        becomes.rest === "drop" ? becomes.reason : "",
      ]
        .map((one) => one.trim())
        .filter(Boolean)
        .join(", ");
      setOvertaken(
        isFormOpen && ended !== draftVersion && (draftVersion || written)
          ? { finished: draftVersion, written }
          : null,
      );
      setIsFinishing(false);
      setLeftForm(goTo?.count ?? 0);
    }
    setNextId(undefined);
    setNextTitle("");
    setBecomes(goOn);
    setRefusal(noRefusal);
    setMarking(null);
    setAdding(null);
    setAddGroup("");
  }

  // Completed reads of the versions: the code-index notice reads with each.
  const [reads, setReads] = useState(0);
  // This panel's own saves (and refused stale ones): the search starts
  // again with each, so a change made elsewhere keeps what is typed in it.
  const [saves, setSaves] = useState(0);
  // On return, wait for a fresh status before showing actions or starting
  // child reads. Keep their state while the request is pending or retried.
  const [loaded, setLoaded] = useState(false);
  const shownFor = useRef({ selected, toBuildOnly });
  const versions = useRef(coalescedRead());
  const leaving = useRef(new AbortController());
  const read = async () => {
    const choice = shownFor.current;
    try {
      const result = await readUntilAnswered(
        versionItemsPath(choice.selected, choice.toBuildOnly),
        leaving.current.signal,
      );
      // A version or filter change during the read supersedes this result.
      if (versions.current.closed || choice !== shownFor.current) return false;
      setStatus({ ...(result as Status), toBuildOnly: choice.toBuildOnly });
      setLoaded(true);
      setReads((r) => r + 1);
      setReadError("");
    } catch (e) {
      if (versions.current.closed || choice !== shownFor.current) return false;
      // Nothing is stored yet: the first version begins the plan.
      if (e instanceof ApiError && e.status === 404 && !choice.selected) {
        setStatus({ ...nothingStored, toBuildOnly: choice.toBuildOnly });
        setLoaded(true);
        setReadError("");
      } else setReadError(e instanceof Error ? e.message : String(e));
    }
    return true;
  };
  function chooseVersion(id: string) {
    setReadError("");
    setSelected(id);
  }
  const readSelected = useEffectEvent(() => {
    shownFor.current = { selected, toBuildOnly };
    readNow(versions.current, read);
  });
  useEffect(() => {
    const state = versions.current;
    state.closed = false;
    const left = (leaving.current = new AbortController());
    return () => {
      state.closed = true;
      left.abort();
      setLoaded(false);
    };
  }, []);
  useEffect(() => readSelected(), [selected, toBuildOnly]);
  // A planning store change anywhere (counted by the caller): read again,
  // unless a read started after it was received, as the read this panel's
  // own write makes usually has by the time that write's change is shown.
  const seenChanges = useRef(changes);
  const changeRead = useEffectEvent(() =>
    readForChange(versions.current, read, changedAt),
  );
  useEffect(() => {
    if (changes === seenChanges.current) return;
    seenChanges.current = changes;
    changeRead();
  }, [changes]);

  // Once saved, `done` clears only the fields of the form that asked, so
  // what was typed elsewhere meanwhile (the version may refresh before the
  // save returns) stays.
  const change = async (
    data: Parameters<ChangeVersion>[0],
    done: Parameters<ChangeVersion>[1] = () => {},
    /** Says why it was refused, where that is not the top. */
    refused: (why: string, error?: unknown) => void = setError,
  ) => {
    setBusy(true);
    setError("");
    refused("");
    // A change to the open version names the version shown, so a stale
    // page is refused rather than changing a version opened since.
    const shown = status?.version;
    const expected =
      data.action !== "start" && shown?.status === "open"
        ? { expectedVersion: shown.id }
        : {};
    // This panel's read of the save is asked before the view around it
    // reloads, as that view is not shown.
    const saved = await whileWriting(versions.current, read, async () => {
      try {
        const answer = await api("plan-versions", {
          ...data,
          ...expected,
        });
        done(answer);
        setSaves((n) => n + 1);
        return true;
      } catch (e) {
        // A conflict means the page is stale: the read after reads it again.
        refused(e instanceof Error ? e.message : String(e), e);
        if (e instanceof ApiError && e.status === 409) setSaves((n) => n + 1);
        return false;
      } finally {
        setBusy(false);
      }
    });
    if (saved) onChanged();
  };

  /** Takes back a change to a record's place in the version, also from
   * another screen: a refusal is told by whoever asked. */
  const takeBack: ChangeVersion = async (data) => {
    let refused: unknown;
    const saved = await whileWriting(versions.current, read, async () => {
      try {
        await api("plan-versions", data);
        setSaves((n) => n + 1);
        return true;
      } catch (e) {
        refused = e;
        return false;
      }
    });
    if (!saved) throw refused;
    onChanged();
  };

  const v = status?.version ?? null;
  // The version chosen last; until its read lands, no other version's
  // details are shown under its name.
  const choice = selected || v?.id || "";
  const switching = !!selected && v?.id !== selected;
  const versionSelect = useRef<HTMLSelectElement>(null);
  /** Those one has opened; the records of a finished version are what it is. */
  const [parts, setParts] = useState({
    records: false,
    reviews: false,
    drift: false,
  });
  const openPart = (part: keyof typeof parts, isOpen = true) =>
    setParts((old) =>
      old[part] === isOpen ? old : { ...old, [part]: isOpen },
    );
  const reviewsAsked = goTo?.at === "reviews" ? goTo.count : 0,
    [reviewsShown, setReviewsShown] = useState(0);
  if (reviewsAsked !== reviewsShown) {
    setReviewsShown(reviewsAsked);
    if (reviewsAsked) openPart("reviews");
  }
  const gates = useRef<HTMLElement>(null);
  const cameTo = useRef(0);
  useEffect(() => {
    if (!goTo || cameTo.current === goTo.count) return;
    const part =
      goTo.at === "form"
        ? nextName.current?.value
          ? form.current
          : nextName.current
        : gates.current;
    if (!part || !status) return;
    cameTo.current = goTo.count;
    part.scrollIntoView({ block: "start" });
    part.focus({ preventScroll: true });
  }, [goTo, status, isFormOpen, parts.reviews]);
  const lost = useRef<HTMLHeadingElement>(null);
  const roofRead = useVersionRoof(reads),
    roof = roofRead.last,
    // Also while it is read for the first time: the line does not change then.
    isRoofBelow = roof ? !!roof.roof : !roofRead.error;
  /** The same as its slate shows. */
  const held = new Set(
    roof?.roof?.courses.flatMap(({ slates }) =>
      (slates ?? [])
        .filter(({ waitsForAnswers }) => waitsForAnswers?.some(isYours))
        .map(({ id }) => bare(id)),
    ),
  );
  const showPart = (part: HTMLElement | null) => {
    part?.focus({ preventScroll: true });
    part?.scrollIntoView({ block: "start" });
  };
  const title = useRef<HTMLHeadingElement>(null),
    formButton = useRef<HTMLButtonElement>(null),
    addButton = useRef<HTMLButtonElement>(null),
    addForm = useRef<HTMLFormElement>(null),
    codeNotice = useRef<HTMLDivElement>(null);
  // With a save the search for the next record begins anew, and one goes on in
  // it who added the last.
  useEffect(() => {
    if (saves && document.activeElement === document.body)
      addForm.current?.querySelector("input")?.focus();
  }, [saves]);
  // The form one wrote in is gone.
  useEffect(() => {
    if (overtaken && document.activeElement === document.body)
      title.current?.focus();
  }, [overtaken]);
  /** After a new version is begun: its title comes with the next read. */
  const goesToTitle = useRef(false);
  /** The version just finished, told once the next one is on the screen. */
  const finished = useRef<{ id: string; text: string } | null>(null);
  useEffect(() => {
    const last = finished.current;
    if (!last || openId === last.id) return;
    finished.current = null;
    tellDone({ text: last.text, here: () => false });
  }, [openId, ended]);
  useEffect(() => {
    if (finished.current || !goesToTitle.current || busy || !title.current)
      return;
    goesToTitle.current = false;
    title.current.focus();
  }, [status, busy]);
  /** Once it stands there: what was pressed is gone by then. */
  const focusOn = (find: () => HTMLElement | null | undefined) =>
    requestAnimationFrame(() => find()?.focus());
  const openForm = () => {
    setIsFinishing(true);
    // At its question once the name is there: a held Enter must not finish.
    if (nextId) focusOn(() => form.current);
  };
  const canStart = status && !status.versions.some((x) => x.status === "open");
  const open = v?.status === "open";
  const nextId =
    writtenId ??
    (open && status
      ? nameAfter(
          v.id,
          status.versions.map(({ id }) => id),
        )
      : "");
  const waiting = (roof?.roof?.counts ?? []).reduce(
    (n, { kind, count, waitsForAnswers }) =>
      n + (kind === "question" && waitsForAnswers?.some(isYours) ? count : 0),
    0,
  );
  const isAway = !!useContext(StudioAway);
  const groupList = useId();
  const outside = useOutsideVersion(open && isAdding ? v.id : "", reads);
  // All of the form is in sight, with what comes into it.
  useEffect(() => {
    if (isAdding) addForm.current?.scrollIntoView({ block: "nearest" });
  }, [isAdding, adding, outside.isRead]);
  const refusedAt = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal.why) refusedAt.current?.scrollIntoView({ block: "nearest" });
  }, [refusal]);
  const isNone = !!status && !status.versions.length;
  const filtering = status?.toBuildOnly !== toBuildOnly;
  const stale = status?.graph?.staleFiles ?? [];
  const content = (
    <Activity mode={loaded ? "visible" : "hidden"}>
      {status?.versions.length ? (
        <header className="version-top">
          {v && !switching && (
            <>
              <h3 ref={title} tabIndex={-1}>
                {versionName(v)}
                {!open && <small> finished</small>}
              </h3>
              <p aria-label="Version progress">
                {open && roof?.builtUnknown
                  ? `${howFar(v.progress).total.toLocaleString("en")} ${howFar(v.progress).total === 1 ? "record" : "records"}; what is built is not known`
                  : progressText(v.progress, open && isRoofBelow)}
              </p>
            </>
          )}
          <div className="version-tools">
            {(status.versionsTotal > 1 || switching) && (
              <span className="version-picker">
                <PlanVersionPicker
                  label="Version"
                  showId
                  plan={status}
                  selected={choice}
                  select={versionSelect}
                  onChoose={chooseVersion}
                />
              </span>
            )}
            {open && !switching && !isFormOpen && (
              <Button ref={formButton} onClick={openForm}>
                Finish this version
              </Button>
            )}
          </div>
        </header>
      ) : isNone && !isFormOpen ? (
        !isCovered && (
          <Empty title="No version yet">
            <p>
              A version holds the records that are built together, and says how
              far they are.
            </p>
            <SaveButton ref={formButton} look="primary" onClick={openForm}>
              Start a version
            </SaveButton>
          </Empty>
        )
      ) : null}
      {overtaken && (
        <p role="status" className="version-overtaken">
          {overtaken.finished
            ? `${overtaken.finished} was finished meanwhile, so what you chose for it was not used.`
            : "This version was started meanwhile, so yours was not."}{" "}
          {overtaken.written && <>You had written “{overtaken.written}”. </>}
          <Button bar onClick={() => setOvertaken(null)}>
            Dismiss
          </Button>
        </p>
      )}
      {/* Told once: a refused finish says it at its button. */}
      {!refusal.isCodeBehind && (
        <div ref={codeNotice} className="version-notice">
          {!isNone && (
            <CodeIndexNotice
              reads={reads}
              staleFiles={stale.length}
              onIndexed={() => readNow(versions.current, read)}
            />
          )}
        </div>
      )}
      {switching && !readError && (
        <p role="status">Reading version {selected}…</p>
      )}
      {!switching &&
      (((open || isNone) && isFormOpen) || (canStart && !isNone)) ? (
        <form
          ref={form}
          tabIndex={-1}
          className="version-form"
          aria-label={open ? "Finish version" : "Start version"}
          onSubmit={(e) => {
            e.preventDefault();
            const next = {
              id: nextId.trim(),
              ...(nextTitle.trim() ? { title: nextTitle.trim() } : {}),
            };
            const { rest, reason } = becomes;
            void change(
              open && v
                ? {
                    action: "finish",
                    next,
                    expectedEntries: v.entriesDigest,
                    ...(doneAndLeft(v.progress).left ? { rest } : {}),
                    ...(rest === "drop" && reason.trim()
                      ? { reason: reason.trim() }
                      : {}),
                  }
                : { action: "start", ...next },
              (answer) => {
                chooseVersion("");
                if (open && v) {
                  finished.current = {
                    id: v.id,
                    text: finishedWords(
                      v.id,
                      (answer as { version: Version }).version.progress,
                      rest === "drop" ? doneAndLeft(v.progress).left : 0,
                    ),
                  };
                  setEnded(v.id);
                  setOvertaken(null);
                  goesToTitle.current = true;
                  return;
                }
                setNextId(undefined);
                setNextTitle("");
                setBecomes(goOn);
                setIsFinishing(false);
                setLeftForm(goTo?.count ?? 0);
                goesToTitle.current = true;
              },
              refuse,
            );
          }}
        >
          {open && v && (
            <WhatBecomes
              progress={v.progress}
              waiting={waiting}
              isBuiltKnown={!roof?.builtUnknown}
              value={becomes}
              onChange={setBecomes}
            />
          )}
          <label>
            {open ? "Next version name" : "New version name"}{" "}
            <input
              ref={nextName}
              placeholder={open ? undefined : "for example v1"}
              autoFocus={isFinishing && !nextId}
              value={nextId}
              required
              maxLength={60}
              onChange={(e) => setNextId(e.target.value)}
            />
          </label>{" "}
          <label>
            Title{" "}
            <input
              value={nextTitle}
              placeholder="may stay empty"
              maxLength={240}
              onChange={(e) => setNextTitle(e.target.value)}
            />
          </label>{" "}
          {open && (
            <p className="muted">
              This is for good: a finished version is not opened again.
            </p>
          )}
          <div className="version-form-end">
            {(open || isNone) && (
              <Button
                onClick={() => {
                  setIsFinishing(false);
                  setLeftForm(goTo?.count ?? 0);
                  setNextId(undefined);
                  setNextTitle("");
                  setBecomes(goOn);
                  refuse("");
                  focusOn(() => formButton.current);
                }}
              >
                Cancel
              </Button>
            )}
            <SaveButton
              look="primary"
              type="submit"
              disabled={busy || (!!v && ended === v.id)}
              reason={
                nextId.trim() ? undefined : "Give the version a name first"
              }
            >
              {!open
                ? "Start version"
                : nextId.trim()
                  ? `Finish ${v?.id}, start ${nextId.trim()}`
                  : `Finish ${v?.id}`}
            </SaveButton>
          </div>
          {refusal.why && (
            <div ref={refusedAt} className="version-refused">
              <p role="alert">{refusal.why}</p>
              {refusal.isCodeBehind && (
                <div ref={codeNotice}>
                  <ReindexCode
                    isQuiet
                    saysAge={false}
                    focusTarget={nextName}
                    onIndexed={() => {
                      refuse("");
                      readNow(versions.current, read);
                    }}
                  />
                </div>
              )}
            </div>
          )}
        </form>
      ) : null}
      {v && !switching ? (
        <>
          {v.note ? <p className="version-note">{v.note}</p> : null}
          {open && (
            <>
              <div className="version-now">
                <VersionRoof
                  list={roof}
                  isYours={isYours}
                  onOpenRecord={onOpenRecord}
                  onOpenGroup={onOpenGroup}
                />
                <NextToBuild
                  key={v.id}
                  version={v.id}
                  reads={reads}
                  refresh={() => readNow(versions.current, read)}
                  isYours={isYours}
                  isHeld={(item) => held.has(item)}
                  isGone={(item) =>
                    v.missingCode.some((one) => bare(one.item) === item)
                  }
                  onOpenRecord={onOpenRecord}
                />
                <BeforeFinished
                  roof={roofRead}
                  isYours={isYours}
                  reads={reads}
                  missingCode={v.missingCodeTotal}
                  isCodeStale={stale.length > 0}
                  onReviews={() => {
                    openPart("reviews");
                    showPart(gates.current);
                  }}
                  onCode={() =>
                    showPart(
                      codeNotice.current?.querySelector("button") ?? null,
                    )
                  }
                  onMissing={() => showPart(lost.current)}
                />
              </div>
            </>
          )}
          {!open && v.groups.some((g) => g.group) ? (
            <table className="data-table" aria-label="Progress by group">
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Progress</th>
                </tr>
              </thead>
              <tbody>
                {v.groups.map((g) => (
                  <tr key={g.group}>
                    <td>{g.group || "No group"}</td>
                    <td>{progressText(g.progress, false)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {v.missingCodeTotal ? (
            <section aria-label="Planned code no longer there">
              <h4 ref={lost} tabIndex={-1}>
                Planned code no longer there ({v.missingCodeTotal})
              </h4>
              <ul>
                {v.missingCode.map((m) => (
                  <li key={m.item}>
                    {shownRecordId(m.item)} {m.title}:{" "}
                    {m.links.map((l) => (
                      <span key={l.id}>
                        <code>{l.identity}</code> in {l.path}{" "}
                      </span>
                    ))}
                  </li>
                ))}
                {v.missingCodeTotal > v.missingCode.length ? (
                  <li>… {v.missingCodeTotal - v.missingCode.length} more</li>
                ) : null}
              </ul>
            </section>
          ) : null}
          <VersionPart
            name="Its records"
            about="add, drop, carry to the next or leave out"
            isOpen={parts.records || !open}
            onOpen={(isOpen) => openPart("records", isOpen)}
          >
            <div className="version-records">
              <label>
                <input
                  type="checkbox"
                  checked={toBuildOnly}
                  onChange={(e) => {
                    setReadError("");
                    setToBuildOnly(e.target.checked);
                  }}
                />{" "}
                Show only records to build
              </label>
              {open && !isAdding && !adding && (
                <Button
                  ref={addButton}
                  onClick={() => {
                    setIsAdding(true);
                    focusOn(() => addForm.current?.querySelector("input"));
                  }}
                >
                  Add records
                </Button>
              )}
            </div>
            {open && (isAdding || adding) ? (
              <form
                ref={addForm}
                className="version-form"
                aria-label="Add records to this version"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!adding) return;
                  void change(
                    {
                      action: "plan",
                      items: [
                        {
                          item: bare(adding.id),
                          ...(addGroup.trim()
                            ? { group: addGroup.trim() }
                            : {}),
                          // Offered as not in this version: refused if it is now.
                          expectedEntry: null,
                        },
                      ],
                    },
                    () => {
                      setAdding(null);
                      setAddGroup("");
                      setIsAdding(true);
                    },
                  );
                }}
              >
                {adding ? (
                  <>
                    <p>
                      {shownRecordId(adding.id)} <strong>{adding.name}</strong>
                    </p>
                    <label>
                      Group (optional){" "}
                      <input
                        list={groupList}
                        value={addGroup}
                        maxLength={120}
                        onChange={(e) => setAddGroup(e.target.value)}
                      />
                    </label>
                    <datalist id={groupList}>
                      {roof?.groups.map(
                        ([name]) => name && <option key={name} value={name} />,
                      )}
                    </datalist>
                    <div className="version-form-end">
                      <Button onClick={() => setAdding(null)}>
                        Choose another
                      </Button>
                      <SaveButton look="primary" type="submit" disabled={busy}>
                        Add to {v.id}
                      </SaveButton>
                    </div>
                  </>
                ) : (
                  <RecordField
                    label="Add a record"
                    likely={outside.likely}
                    hint={outside.hint}
                    without={[]}
                    notInVersion={v.id}
                    round={String(reads)}
                    onPick={(id, name) => {
                      setAdding({ id, name });
                      focusOn(() => addForm.current?.querySelector("input"));
                    }}
                    onLeave={() => {
                      setIsAdding(false);
                      setAddGroup("");
                      focusOn(() => addButton.current);
                    }}
                  />
                )}
              </form>
            ) : null}
            {filtering && !readError && <p role="status">Reading records…</p>}
            {!filtering && toBuildOnly && !v.itemsTotal && (
              <p role="status">No records left to build in this version.</p>
            )}
            {!filtering && status && (
              <PlannedRecords
                key={v.id}
                first={v}
                revision={status.revision}
                toBuildOnly={toBuildOnly}
                refresh={() => readNow(versions.current, read)}
                onOpenRecord={onOpenRecord}
                isYours={isYours}
                busy={busy}
                change={change}
                takeBack={takeBack}
                draft={marking}
                setDraft={setMarking}
              />
            )}
          </VersionPart>
        </>
      ) : null}
      {status?.revision && (
        <VersionPart
          name="Review gates"
          about="who has to accept what before it counts"
          summaryRef={gates}
          isOpen={parts.reviews}
          onOpen={(isOpen) => openPart("reviews", isOpen)}
        >
          <ReviewGates
            reads={reads}
            heading={reviews}
            onOpenRecord={onOpenRecord}
          />
        </VersionPart>
      )}
      {status?.revision && (
        <VersionPart
          name="Plan and code compared"
          about="what records are connected in one and not in the other"
          isOpen={parts.drift}
          onOpen={(isOpen) => openPart("drift", isOpen)}
        >
          <VersionDrift
            reads={reads}
            onOpenRecord={onOpenRecord}
            onOpenCode={onOpenCode}
          />
        </VersionPart>
      )}
    </Activity>
  );
  return (
    <section className="plan-versions" aria-labelledby="plan-versions-heading">
      <h2 id="plan-versions-heading" className="sr-only">
        Plan versions
      </h2>
      {error && <p role="alert">{error}</p>}
      {readError && (loaded || !isAway) && (
        <p role="alert">
          {readError}{" "}
          <button
            type="button"
            className="text-link"
            onClick={() => {
              setReadError("");
              versionSelect.current?.focus();
              readNow(versions.current, read);
              unread?.again();
            }}
          >
            Retry plan versions
          </button>
        </p>
      )}
      {!loaded && (
        <WhileUnread>
          {!readError && <p role="status">Reading plan versions…</p>}
        </WhileUnread>
      )}
      {content}
    </section>
  );
}
