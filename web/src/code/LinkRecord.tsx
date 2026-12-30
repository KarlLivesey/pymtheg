// SPDX-License-Identifier: MIT
// To say what a declaration was built for, where one reads it: a search for the
// record, and a press on what is found links it. It can be taken back.
import { useRef, useState } from "react";
import { api } from "../api";
import { useSavingWaits } from "../SaveButton";
import type { FoundRow } from "../search/found-rows";
import { RecordField } from "../search/RecordField";
import { tellDone } from "../ui/undo";

export function LinkRecord({
  id,
  name,
  linked,
  likely,
  round,
  onChanged,
}: {
  /** The declaration, by its ID in the code index, and its name. */
  id: string;
  name: string;
  /** The records it is linked with already. */
  linked: readonly string[];
  /** Those that it may well be. */
  likely: readonly (readonly [title: string, rows: readonly FoundRow[]])[];
  /** Another number whenever the plan may be another. */
  round: string;
  /** The plan is another now. */
  onChanged: () => void;
}) {
  const [isOpen, setOpen] = useState(false),
    [isBusy, setBusy] = useState(false),
    [trouble, setTrouble] = useState("");
  const waits = useSavingWaits();
  const root = useRef<HTMLDivElement>(null),
    opener = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    setTrouble("");
    requestAnimationFrame(() => opener.current?.focus());
  };
  async function link(record: string) {
    if (isBusy || waits) return;
    setBusy(true);
    setTrouble("");
    try {
      const { status, message, link, target, title } = (await api(
        "architecture/code-links/add",
        { record, selector: id },
      )) as {
        status: string;
        message: string;
        link?: string;
        target?: string;
        /** What the record is called now. */
        title?: string;
      };
      if (status !== "created") {
        setTrouble(message);
        return;
      }
      close();
      onChanged();
      const at = root.current;
      tellDone({
        text: `${name} is linked to ${title ?? record.replace(/^plan:/, "")}`,
        undo: async () => {
          await api("architecture/code-links/remove", {
            link,
            expectedTarget: target,
          });
          onChanged();
        },
        here: () => !!at?.isConnected,
        focus: () => opener.current?.focus(),
      });
    } catch (error) {
      setTrouble(
        `Not linked: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      ref={root}
      className="link-record"
      onBlur={({ currentTarget, relatedTarget }) => {
        // A press elsewhere leaves it as it is, and has the focus.
        if (relatedTarget && !currentTarget.contains(relatedTarget) && !isBusy)
          setOpen(false);
      }}
    >
      {isOpen ? (
        <>
          <RecordField
            label={`What ${name} was built for`}
            likely={likely}
            without={linked}
            round={round}
            onPick={(record) => void link(record)}
            onLeave={close}
          />
          {(isBusy || waits || trouble) && (
            <p role="status">{isBusy ? "Linking it…" : (waits ?? trouble)}</p>
          )}
        </>
      ) : (
        <button
          ref={opener}
          type="button"
          className="text-link"
          title={waits}
          aria-disabled={!!waits || undefined}
          onClick={() => {
            if (!waits) setOpen(true);
          }}
        >
          {linked.length ? "Link another record" : "Link a record"}
        </button>
      )}
    </div>
  );
}
