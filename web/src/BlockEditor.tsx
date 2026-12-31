// SPDX-License-Identifier: MIT
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useChanged } from "./useChanged";
import {
  blockDocumentSchema,
  replaceBlockField,
  type BlockDocument,
  type BlockField,
  type DesignBlock,
} from "../../src/studio/block-document";
import { api } from "./api";
import { rangesIn } from "../../src/studio/range-data";
import type { BlockCards, BlockEditorProps } from "./BlockEditorContext";
import {
  placeOf,
  useBlockEditorFocus,
  type FocusTarget,
  type PendingFocus,
} from "./BlockEditorFocus";
import { BlockEditorCard } from "./BlockEditorBlock";
import { FindingDetail } from "./FindingDetail";
import { FindingRows } from "./FindingRows";
import { findingTraces, TraceLink } from "./TraceLink";
import { stepAt, stepById, stepFindings, textOf } from "./steps/step-findings";
import { atItsRule } from "../../src/reporting/explain-about";
import { Broken } from "./steps/Broken";
import { Machine } from "./steps/Machine";
import { Steps } from "./steps/Steps";
import { useRowKeys } from "./ui/useRowKeys";
import "./steps/steps.css";
import { BlockEditorNote } from "./BlockEditorField";
import { Button } from "./ui/Button";

/** What happens comes first, then what it is made of; each as the text has it. */
const kinds = ["flow", "machine", "op", "rule"];
const rank = ({ kind }: DesignBlock) => {
  const at = kinds.indexOf(kind);
  return at < 0 ? kinds.length : at;
};

/** To the unfinished range its notice asks for, once it is drawn. */
function goToRange(blocks: HTMLElement, key: string) {
  const form = blocks.querySelector(`[data-range="${CSS.escape(key)}"]`);
  if (!form) return false;
  for (let at = form.parentElement; at; at = at.parentElement)
    if (at instanceof HTMLDetailsElement) at.open = true;
  if (!form.getClientRects().length) return false;
  form.scrollIntoView({ block: "center" });
  form.querySelector("input")?.focus({ preventScroll: true });
  return true;
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function BlockEditor(props: BlockEditorProps) {
  const [document, setDocument] = useState<BlockDocument | null>(null);
  const docRef = useRef(document);
  const latest = useRef(props);
  // Asynchronous steps compare against the latest committed props.
  useLayoutEffect(() => {
    latest.current = props;
  });
  const [error, setError] = useState("");
  // The block projection request; it is loading until it settles.
  const request = props.runId ? `${props.file}\u0000${props.runId}` : null;
  const [settled, setSettled] = useState<string | null>(null);
  const loading = request !== null && settled !== request;
  if (useChanged([request]) && request) setError("");
  const [structuring, setStructuring] = useState(false);
  const structureActive = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [visible, setVisible] = useState(20);
  const [callChoices, setCallChoices] = useState<Record<string, string>>({});
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const [resourceTypes, setResourceTypes] = useState<Record<string, string>>(
    {},
  );
  const [resourceSteps, setResourceSteps] = useState<
    Record<string, { name: string; state: string }>
  >({});
  const [chosen, choose] = useState<string | null>(null);
  const [openFinding, setOpenFinding] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);
  // Handlers read the committed projection; a step in progress clears it.
  useLayoutEffect(() => {
    docRef.current = document;
  });
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void api(
      "blocks",
      { runId: props.runId, file: props.file },
      controller.signal,
    )
      .then((raw) => {
        const next = blockDocumentSchema.parse(raw);
        if (controller.signal.aborted) return;
        setDocument((prior) =>
          prior?.text === latest.current.value &&
          next.text !== latest.current.value
            ? prior
            : !next.parsed &&
                prior?.file === next.file &&
                prior.text === next.text
              ? { ...prior, parsed: false }
              : next,
        );
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setSettled(request);
      });
    return () => controller.abort();
  }, [props.file, props.runId, request]);
  // Another file starts with a fresh projection and view state.
  if (useChanged([props.file])) {
    setDocument(null);
    setVisible(20);
    setCallChoices({});
    setOpenSections({});
    setResourceTypes({});
    setResourceSteps({});
    choose(null);
    setOpenFinding(null);
  }
  // Come from a place in the text, one is at the step that stands there.
  const [cameFrom, setCameFrom] = useState<typeof props.range>(null);
  if (props.range !== cameFrom && (!props.range || document)) {
    setCameFrom(props.range);
    const step =
      props.range && document && stepAt(document.blocks, props.range.start);
    if (step) choose(step.id);
  }
  useEffect(() => {
    root.current
      ?.querySelector(".is-chosen, .visual-selected")
      ?.scrollIntoView({ block: "nearest" });
  }, [cameFrom]);
  const current = document?.text === props.value;
  const editable = current && !props.readonly && !structuring;
  const ordered = useMemo(
    () => document?.blocks.toSorted((a, b) => rank(a) - rank(b)) ?? [],
    [document],
  );
  // Show enough blocks for an applied edit's block to receive focus.
  const focusRequest = props.appliedFocus;
  const focusIndex =
    focusRequest?.file === props.file && focusRequest.text === document?.text
      ? ordered.findIndex((block) => block.title === focusRequest.name)
      : -1;
  if (focusIndex >= visible) setVisible(focusIndex + 1);
  useBlockEditorFocus({
    rootRef: root,
    pendingFocusRef: pendingFocus,
    file: props.file,
    value: props.value,
    document,
    blocks: ordered,
    visible,
    structuring,
    appliedFocus: props.appliedFocus,
    onAppliedFocus: props.onAppliedFocus,
    chosen,
    onGoTo: choose,
  });
  const { report, standsAt, history } = props;
  const found = useMemo(
    () =>
      report && document && current
        ? stepFindings(report, document)
        : undefined,
    [report, document, current],
  );
  const traceFor = useMemo(() => findingTraces(report?.results), [report]);
  const keys = useRowKeys(root, {
    open: openFinding ?? chosen,
    onSelect: (name) => {
      if (name === null) (openFinding ? setOpenFinding : choose)(null);
      else if (document && stepById(document.blocks, name)) choose(name);
      else setOpenFinding(name);
    },
    onLeave: () => {},
    follows: false,
  });
  const findingsAt = (id: string) => {
    const all = found?.at.get(id) ?? [];
    // A broken rule says at its line how it comes to that, and no more.
    const broken = all
      .flatMap(({ places }) => places)
      .map(({ finding }) => ({ finding, says: atItsRule(finding) }));
    const kind = stepById(document?.blocks ?? [], id)?.kind;
    if (
      (kind === "invariant" || kind === "eventually") &&
      broken.length &&
      broken.every(({ says }) => says)
    )
      return broken.map(({ finding, says }) => (
        <Broken
          key={finding.message}
          says={says!}
          result={traceFor(finding)}
          onTrace={props.onTrace}
        />
      ));
    return (
      all.length > 0 && (
        <FindingRows
          label="Found here"
          groups={all}
          open={openFinding}
          isOlder={false}
          file={document!.file}
          onOpen={setOpenFinding}
          detail={({ finding }) => (
            <FindingDetail
              finding={finding}
              isElsewhere={finding.span.file !== document!.file}
              explain={found!.explain}
              text={textOf(report!, finding.span.file)}
              onJump={props.onJump}
              actions={
                <TraceLink result={traceFor(finding)} onTrace={props.onTrace} />
              }
            />
          )}
        />
      )
    );
  };
  // Show every definition that holds an unfinished range edit.
  if (
    useChanged([document, props.file, props.rangeDrafts]) &&
    document &&
    document.text === props.value
  ) {
    const keys = new Set(
      props.rangeDrafts
        .filter((draft) => draft.file === props.file)
        .map((draft) => draft.key),
    );
    const hasDraft = (block: DesignBlock): boolean =>
      !!(block.numericRange && keys.has(block.numericRange.key)) ||
      (block.children ?? []).some(hasDraft);
    const owners = document.blocks.filter(hasDraft);
    if (owners.length) {
      const last = Math.max(...owners.map((b) => ordered.indexOf(b)));
      setVisible((n) => Math.max(n, last + 1));
    }
  }
  // What had the focus can go with an Undo, or with the last thing there was
  // to undo: then it goes to the chosen line, or to the first one.
  const isHere = useRef(false);
  useEffect(() => {
    if (
      isHere.current &&
      current &&
      !structuring &&
      !pendingFocus.current &&
      window.document.activeElement === window.document.body
    )
      root.current
        ?.querySelector<HTMLElement>(
          "[data-row][aria-expanded=true], [data-row]",
        )
        ?.focus();
  });
  const { askedRange, onRangeShown } = props;
  useEffect(() => {
    if (askedRange && root.current && goToRange(root.current, askedRange))
      onRangeShown();
  });
  const disclosure = (id: string) => ({
    open: openSections[id] ?? false,
    // The browser tells of `toggle` a moment after the press. An edit by then
    // takes the list away, and it would come back closed: so the press says it.
    onClick: (event: React.MouseEvent<HTMLDetailsElement>) => {
      const summary = (event.target as Element).closest("summary");
      if (summary?.parentElement !== event.currentTarget) return;
      event.preventDefault();
      setOpenSections((old) => ({ ...old, [id]: !old[id] }));
    },
    onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => {
      const open = event.currentTarget.open;
      setOpenSections((old) =>
        old[id] === open ? old : { ...old, [id]: open },
      );
    },
  });
  function changeField(field: BlockField, value: string) {
    const doc = docRef.current;
    if (!doc || doc.text !== props.value || props.readonly) return;
    try {
      const next = replaceBlockField(doc, field, value);
      docRef.current = next;
      setDocument(next);
      props.onChange(next.text);
      setError("");
    } catch (e) {
      setError(messageOf(e));
    }
  }
  async function structure(
    make: (doc: BlockDocument) => string | Promise<string | null>,
    target?: FocusTarget,
    signal?: AbortSignal,
  ) {
    const doc = docRef.current;
    if (!doc || !editable || structureActive.current) return;
    structureActive.current = true;
    setStructuring(true);
    const trigger = window.document.activeElement,
      asked = trigger?.closest("[role=group], li.step");
    try {
      const text = await make(doc);
      if (text === null || signal?.aborted) return;
      if (!mounted.current) return;
      if (
        latest.current.file !== props.file ||
        latest.current.value !== doc.text
      ) {
        setError(
          "The source changed while this step was prepared. Check it and try again.",
        );
        return;
      }
      const edit = { file: props.file, text, before: doc.text };
      // Who has gone on meanwhile stays where they are.
      const active = window.document.activeElement;
      const hasGone =
        !!active &&
        active !== window.document.body &&
        active !== trigger &&
        !asked?.contains(active);
      const stay =
        hasGone && root.current ? placeOf(root.current, active) : null;
      pendingFocus.current = !hasGone
        ? {
            ...edit,
            trigger,
            target: target ?? {
              blockId:
                (trigger?.closest("[data-block-id]") as HTMLElement | null)
                  ?.dataset.blockId ?? "",
            },
          }
        : stay && { ...edit, trigger: active, target: stay };
      docRef.current = null;
      props.onChange(text);
      setError("");
      props.onCheck();
      return true;
    } catch (e) {
      if (!signal?.aborted) setError(messageOf(e));
    } finally {
      structureActive.current = false;
      setStructuring(false);
    }
  }
  const cards: BlockCards = {
    props,
    editable,
    setError,
    chosen: [chosen, choose],
    changeField,
    structure,
    disclosure,
    callChoices: [callChoices, setCallChoices],
    resourceTypes: [resourceTypes, setResourceTypes],
    resourceSteps: [resourceSteps, setResourceSteps],
  };
  // Source text between shown blocks appears as notes in source order.
  const shownBlocks = ordered.slice(0, visible);
  /** Where the one before it in the text ends. */
  const endBefore = (block: DesignBlock) =>
    document!.blocks[document!.blocks.indexOf(block) - 1]?.span.end ?? 0;
  /** What the file begins with is said of all of it; of the machine itself
   * where there is nothing else. */
  const isOneMachine =
    document?.blocks.length === 1 && document.blocks[0]!.kind === "machine";
  const noteOf = (block: DesignBlock) =>
    (isOneMachine || block !== document!.blocks[0]) && (
      <BlockEditorNote
        document={document!}
        from={endBefore(block)}
        to={block.span.start}
      />
    );
  // What the file is about and what the check found of it stand under the name
  // of what comes first, where that has one.
  const stands = <div className="step-stands" ref={standsAt} />,
    named = document && current ? shownBlocks[0] : undefined,
    isUnderName = !!named && ["flow", "machine"].includes(named.kind);
  const about = document && !isOneMachine && (
    <BlockEditorNote
      document={document}
      from={0}
      to={document.blocks[0]?.span.start ?? 0}
    />
  );
  const under = (block: DesignBlock) =>
    isUnderName &&
    block === named && (
      <>
        {about}
        {stands}
      </>
    );
  return (
    <div
      className="block-editor"
      role="region"
      aria-label="Steps"
      ref={root}
      onFocus={(event) => {
        isHere.current = true;
        keys.onFocus(event);
      }}
      onBlur={() => {
        isHere.current = false;
      }}
      onKeyDown={keys.onKeyDown}
    >
      {!isUnderName && stands}
      <div className="step-status" role="status" tabIndex={-1}>
        {structuring
          ? "Preparing the change…"
          : loading
            ? "Reading the steps…"
            : !document
              ? "Check this design to read its steps."
              : !current
                ? "The text has changed since. Check it to go on with the steps."
                : !document.parsed
                  ? "Something in the text is not finished. Nothing is lost: put it right, and check."
                  : ""}
        {!structuring && !loading && !(current && document.parsed) && (
          <>
            {" "}
            <button className="text-link" onClick={props.onCheck}>
              Check
            </button>
          </>
        )}
      </div>
      {(history?.canUndo || history?.canRedo) && (
        <p className="step-changed">
          {history.canUndo && (
            <button
              className="text-link"
              disabled={props.readonly}
              onClick={props.onUndo}
            >
              Undo
            </button>
          )}{" "}
          {history.canRedo && (
            <button
              className="text-link"
              disabled={props.readonly}
              onClick={props.onRedo}
            >
              Redo
            </button>
          )}
        </p>
      )}
      {document && current && findingsAt("")}
      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      {document &&
        current &&
        props.rangeDrafts
          .filter(
            (draft) =>
              draft.file === props.file &&
              !rangesIn(document).some((range) => range.key === draft.key),
          )
          .map((draft) => (
            <div className="message" role="status" key={draft.key}>
              Unfinished range for {draft.label}: this state was removed,
              renamed, or cannot be edited in Steps. Your input is preserved
              above. Inspect Text or discard the range edit; it will not be
              applied to another state.
              <Button bar onClick={() => props.onText()}>
                Inspect Text
              </Button>
            </div>
          ))}
      {document && current && (
        <>
          {!isUnderName && about}
          {shownBlocks.map((b) => {
            return (
              <div key={b.id}>
                {b.kind !== "machine" && noteOf(b)}
                {["flow", "op", "rule"].includes(b.kind) ? (
                  <Steps
                    cards={cards}
                    document={document}
                    block={b}
                    findingsAt={findingsAt}
                    under={under(b)}
                  />
                ) : b.kind === "machine" ? (
                  <Machine
                    cards={cards}
                    document={document}
                    block={b}
                    findingsAt={findingsAt}
                    isCurrent={current}
                    isToldAbove={isUnderName && b === named}
                    note={
                      <>
                        {noteOf(b)}
                        {under(b)}
                      </>
                    }
                  />
                ) : (
                  <>
                    <details
                      className="visual-definition"
                      {...disclosure(`definition/${b.id}`)}
                    >
                      <summary>
                        <strong>{b.title}</strong>
                        <span>{b.summary}</span>
                      </summary>
                      <BlockEditorCard
                        cards={cards}
                        document={document}
                        block={b}
                      />
                    </details>
                    {findingsAt(b.id)}
                  </>
                )}
              </div>
            );
          })}
          {visible < document.blocks.length ? (
            <button
              className="button secondary"
              onClick={() => setVisible((v) => v + 20)}
            >
              Show more components ({document.blocks.length - visible}{" "}
              remaining)
            </button>
          ) : (
            <BlockEditorNote
              document={document}
              from={document.blocks.at(-1)?.span.end ?? 0}
              to={document.text.length}
            />
          )}
          {document.truncated && (
            <p className="message">
              This view stops at 1,200 steps. The rest is in Text, and nothing
              of it is lost.
            </p>
          )}
          {!document.blocks.length && (
            <p>Nothing yet. Add a flow, or write one in Text.</p>
          )}
          <button
            type="button"
            className="text-link"
            disabled={!editable}
            onClick={props.onCreate}
          >
            Add to this design
          </button>
        </>
      )}
    </div>
  );
}
