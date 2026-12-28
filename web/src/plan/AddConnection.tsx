// SPDX-License-Identifier: MIT
// What a record needs, or is connected with otherwise, added on its own page:
// how, a search, and a press on what is found keeps it. Records, documents and
// parts of a design are found by the same words.
import { useEffect, useRef, useState } from "react";
import {
  planConnectionKinds,
  type PlanConnectionKind,
  type PlanItem,
} from "../../../src/architecture/schema";
import {
  sourceContractPageSchema,
  sourceSelectionSchema,
  type SourceSelection,
} from "../../../src/shared/source-contracts";
import { api } from "../api";
import { RecordPicker } from "../RecordPicker";
import { toAdd } from "./to-add";

/** How one is connected with the other, as one says it of the first. */
const said: Record<PlanConnectionKind, string> = {
  "depends-on": "needs",
  satisfies: "satisfies",
  tests: "tests",
  implements: "implements",
  supersedes: "replaces",
  supports: "supports",
  calls: "calls",
  "uses-type": "uses the type",
  imports: "imports",
  extends: "extends",
};
export const verbOf = (kind: string) =>
  said[kind as PlanConnectionKind] ??
  (kind === "references" ? "refers to" : kind.replaceAll("-", " "));

type Part = ReturnType<typeof sourceContractPageSchema.parse>["items"][number];
/** Letters after which the designs are searched too. */
const enough = 2;

export function AddConnection({
  item,
  revision,
  waits,
  onKeep,
  onClose,
}: {
  item: PlanItem;
  revision: string;
  /** Why nothing can be kept now. */
  waits: string | undefined;
  /** Keeps the connection; fails where it was not kept. */
  onKeep: (
    link: PlanItem["links"][number],
    name: string,
    /** A part of a design, as it was when it was chosen. */
    selection?: SourceSelection,
  ) => Promise<void>;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<PlanConnectionKind>("depends-on"),
    [query, setQuery] = useState(""),
    [isSaving, setSaving] = useState(false),
    [trouble, setTrouble] = useState("");
  // What was found before a refusal may be another by now.
  const [round, setRound] = useState(0);
  const parts = usePartsOfDesigns(query, round);
  const root = useRef<HTMLElement>(null);
  const has = (target: string) =>
    item.links.some((link) => link.kind === kind && link.target === target);
  function close() {
    const record = root.current?.closest(".architecture-detail");
    onClose();
    requestAnimationFrame(() => toAdd(record));
  }
  async function keep(target: string, name: string, part?: Part) {
    if (waits || isSaving) return;
    if (has(target)) return setTrouble(`It ${verbOf(kind)} “${name}” already.`);
    setSaving(true);
    setTrouble("");
    try {
      await onKeep(
        { kind, target },
        name,
        part &&
          sourceSelectionSchema.parse(
            await api("architecture/source-selection", {
              snapshotId: part.snapshotId,
              targets: [target],
            }),
          ),
      );
      close();
    } catch (error) {
      setTrouble(
        `Not kept: ${error instanceof Error ? error.message : String(error)}`,
      );
      setSaving(false);
      setRound((n) => n + 1);
    }
  }
  return (
    <section
      ref={root}
      className="add-connection"
      aria-label="What it is connected with"
      aria-busy={isSaving}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <label>
        It{" "}
        <select
          className="in-place-choice"
          aria-label="How it is connected"
          value={kind}
          onChange={({ target }) => {
            setTrouble("");
            setKind(target.value as PlanConnectionKind);
          }}
        >
          {planConnectionKinds.map((one) => (
            <option key={one} value={one}>
              {said[one]}
            </option>
          ))}
        </select>
      </label>
      <RecordPicker
        autoFocus
        label="What it is connected with"
        scope="targets"
        hasOthers={parts.length > 0}
        revision={revision}
        exclude={[`plan:${item.id}`]}
        value={query}
        onChange={(text) => {
          setTrouble("");
          setQuery(text);
        }}
        placeholder="A record, a document or a part of a design"
        onPick={(record) => void keep(record.id, record.name)}
      />
      {parts.length > 0 && (
        <div role="group" aria-label="Parts of designs">
          <p className="muted">Parts of designs</p>
          <ul>
            {parts.map((part) => (
              <li key={part.id}>
                <button
                  type="button"
                  className="text-link"
                  // Two of one name in a file: which is meant is not known.
                  disabled={part.modelStatus === "ambiguous"}
                  onClick={() => void keep(part.id, part.name, part)}
                >
                  {part.name}
                </button>{" "}
                <small>
                  {part.kind} in {part.file}
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}
      {kind === "satisfies" && (
        <small>
          Once this is settled or built, what it satisfies counts as done.
        </small>
      )}
      {waits && <small>{waits}</small>}
      {isSaving && <p role="status">Adding it…</p>}
      {trouble && <p role="alert">{trouble}</p>}
      <p>
        <button type="button" className="text-link" onClick={close}>
          Add nothing
        </button>
      </p>
    </section>
  );
}

/** Flows, types and the like of the designs whose names fit. None is told
 * where the designs cannot be read: the records are found all the same. */
function usePartsOfDesigns(query: string, round: number): readonly Part[] {
  const words = query.trim();
  const [found, setFound] = useState<{
    words: string;
    round: number;
    parts: Part[];
  }>();
  useEffect(() => {
    if (words.length < enough) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      api(
        "architecture/source-contracts?" +
          new URLSearchParams({ q: words, offset: "0", limit: "8" }).toString(),
        undefined,
        request.signal,
      )
        .then((value) => {
          if (request.signal.aborted) return;
          const { items } = sourceContractPageSchema.parse(value);
          setFound({ words, round, parts: items });
        })
        .catch(() => {
          if (!request.signal.aborted) setFound({ words, round, parts: [] });
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [words, round]);
  return found?.words === words && found.round === round ? found.parts : [];
}
