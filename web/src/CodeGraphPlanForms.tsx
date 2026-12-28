// SPDX-License-Identifier: MIT
// Writing on a planned record from the code: what it is for, when it is done,
// and what it goes with.
import { useState } from "react";
import type { PlanVersionItem } from "../../src/architecture/plan-versions-store";
import { Connect, connectionInput, type Choice } from "./GraphConnection";
import { api } from "./api";
import { useOneAction } from "./OneAction";
import { SaveButton } from "./SaveButton";

export function PlannedEdit({
  item,
  note,
  acceptance,
  items,
  onSaved,
}: {
  item: string;
  note: string;
  acceptance: string;
  items: PlanVersionItem[];
  onSaved: () => void;
}) {
  const action = useOneAction();
  // Each field follows the latest read until edited. Keep its original
  // text for the server's conflict check, independent of the other field.
  type Field = "note" | "acceptance";
  type Draft = { text: string; base: string };
  const [drafts, setDrafts] = useState<Partial<Record<Field, Draft>>>({});
  const [connect, setConnect] = useState<Choice>({
    kind: "depends-on",
    to: "",
  });
  const [state, setState] = useState<{ busy: boolean; error: string }>({
    busy: false,
    error: "",
  });
  const missing =
    !!connect.to &&
    !connect.picked &&
    !items.some((i) => i.item === connect.to);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (state.busy || missing) return;
    setState({ busy: true, error: "" });
    try {
      const { note, acceptance } = drafts;
      await api("code-graph/plan-edit", {
        item,
        ...(note && { note: note.text, noteBase: note.base }),
        ...(acceptance && {
          acceptance: acceptance.text,
          acceptanceBase: acceptance.base,
        }),
        ...connectionInput(connect),
      });
      setDrafts({});
      setConnect({ kind: "depends-on", to: "" });
      setState({ busy: false, error: "" });
      onSaved();
    } catch (error) {
      setState({ busy: false, error: String(error) });
    }
  }
  function field(name: Field, saved: string) {
    const draft = drafts[name];
    const base = draft?.base ?? saved;
    const what = name === "note" ? "note" : "criteria";
    return (
      <div>
        <label>
          {name === "note" ? "Note: what it is for" : "Done when"}
          <textarea
            disabled={state.busy}
            rows={name === "note" ? 4 : 2}
            value={draft?.text ?? saved}
            onChange={(e) => {
              const text = e.target.value;
              setDrafts({
                ...drafts,
                [name]: text === base ? undefined : { text, base },
              });
            }}
          />
        </label>
        {base !== saved && !state.busy && (
          <p className="message notice-message">
            The saved {what} changed while you were editing.{" "}
            <button
              type="button"
              className="text-link"
              onClick={() => {
                setDrafts({ ...drafts, [name]: undefined });
                setState({ busy: false, error: "" });
              }}
            >
              Use saved {what}
            </button>
          </p>
        )}
      </div>
    );
  }
  return (
    <details
      className="code-graph-plan-form"
      onToggle={(e) =>
        e.currentTarget.open ? action.claim() : action.release()
      }
    >
      <summary>Edit note, criteria or connection</summary>
      <form onSubmit={(e) => void save(e)}>
        {field("note", note)}
        {field("acceptance", acceptance)}
        <Connect
          self={item}
          missing={missing}
          disabled={state.busy}
          items={items.filter((i) => i.item !== item)}
          value={connect}
          onChange={setConnect}
        />
        {state.error && <p className="message error-message">{state.error}</p>}
        <SaveButton
          type="submit"
          look={action.primary ? "primary" : "secondary"}
          disabled={state.busy || missing}
        >
          {state.busy ? "Saving…" : "Save"}
        </SaveButton>
      </form>
    </details>
  );
}
