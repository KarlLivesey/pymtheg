// SPDX-License-Identifier: MIT
// Planning from the code graph: add a planned item where you are looking,
// and write or connect an existing one. Both write ordinary planning records
// and plan versions, the same ones the design documents and MCP tools use.
import { useState } from "react";
import type { PlanVersionItem } from "../../src/architecture/plan-versions-store";
import { api } from "./api";
import { useOneAction } from "./OneAction";

/** What a planned item is: the code it will be, or what the design states. */
const KINDS = [
  ["module", "Module"],
  ["type", "Type"],
  ["interface", "Interface"],
  ["function", "Function"],
  ["method", "Method"],
  ["constant", "Constant"],
  ["requirement", "Requirement"],
  ["decision", "Decision"],
  ["test", "Test"],
] as const;
const CONNECTIONS = [
  ["depends-on", "depends on"],
  ["supports", "supports"],
  ["implements", "implements"],
  ["satisfies", "satisfies"],
  ["tests", "tests"],
] as const;

function Connect({
  items,
  value,
  onChange,
  disabled = false,
  missing = false,
}: {
  disabled?: boolean;
  missing?: boolean;
  items: PlanVersionItem[];
  value: { kind: string; to: string };
  onChange: (value: { kind: string; to: string }) => void;
}) {
  return (
    <div className="code-graph-connect">
      <select
        disabled={disabled}
        aria-label="How it connects"
        value={value.kind}
        onChange={(e) => onChange({ ...value, kind: e.target.value })}
      >
        {CONNECTIONS.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
      <select
        disabled={disabled}
        aria-label="Planned record it connects to"
        value={value.to}
        onChange={(e) => onChange({ ...value, to: e.target.value })}
      >
        <option value="">(nothing)</option>
        {missing && (
          <option disabled value={value.to}>
            {value.to} (unavailable)
          </option>
        )}
        {items.map((i) => (
          <option key={i.item} value={i.item}>
            {i.title || i.item}
          </option>
        ))}
      </select>
    </div>
  );
}

export function PlanHereForm({
  group,
  parent,
  items,
  onPlanned,
}: {
  /** Where it is planned: the folder or file being viewed (its planned place). */
  group: string;
  /** The planned item whose parts are shown, when planning inside one. */
  parent?: { item: string; title: string } | undefined;
  items: PlanVersionItem[];
  onPlanned: (item: string) => void;
}) {
  const action = useOneAction();
  const [form, setForm] = useState({
    title: "",
    kind: "module",
    note: "",
    acceptance: "",
  });
  const [connect, setConnect] = useState({ kind: "depends-on", to: "" });
  const [state, setState] = useState<{ busy: boolean; error: string }>({
    busy: false,
    error: "",
  });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState({ busy: true, error: "" });
    try {
      const result = (await api("code-graph/plan-here", {
        ...form,
        group,
        ...(group ? { path: group } : {}),
        ...(parent ? { parent: parent.item } : {}),
        ...(connect.to ? { connect } : {}),
      })) as { item: string };
      setForm({ title: "", kind: form.kind, note: "", acceptance: "" });
      setConnect({ kind: "depends-on", to: "" });
      setState({ busy: false, error: "" });
      onPlanned(result.item);
    } catch (error) {
      setState({ busy: false, error: String(error) });
    }
  }
  return (
    <details
      className="code-graph-plan-form"
      onToggle={(e) =>
        e.currentTarget.open ? action.claim() : action.release()
      }
    >
      <summary>Plan something here</summary>
      <form onSubmit={(e) => void submit(e)}>
        <label>
          What it is
          <select
            value={form.kind}
            onChange={(e) => setForm({ ...form, kind: e.target.value })}
          >
            {KINDS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name
          <input
            required
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </label>
        <label>
          Note: what it is for
          <textarea
            rows={3}
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
          />
        </label>
        <label>
          Done when
          <textarea
            rows={2}
            value={form.acceptance}
            onChange={(e) => setForm({ ...form, acceptance: e.target.value })}
          />
        </label>
        {items.length > 0 && (
          <Connect items={items} value={connect} onChange={setConnect} />
        )}
        <p className="muted">
          {parent
            ? `Planned as part of ${parent.title}`
            : `Planned in ${group || "the project"}`}
          ; added to the open plan version.
        </p>
        {state.error && <p className="message error-message">{state.error}</p>}
        <button
          className={`button ${action.primary ? "primary" : "secondary"}`}
          disabled={state.busy || !form.title}
        >
          {state.busy ? "Planning…" : "Add to the plan"}
        </button>
      </form>
    </details>
  );
}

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
  const [connect, setConnect] = useState({ kind: "depends-on", to: "" });
  const [state, setState] = useState<{ busy: boolean; error: string }>({
    busy: false,
    error: "",
  });
  const missing = !!connect.to && !items.some((i) => i.item === connect.to);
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
        ...(connect.to ? { connect } : {}),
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
          missing={missing}
          disabled={state.busy}
          items={items.filter((i) => i.item !== item)}
          value={connect}
          onChange={setConnect}
        />
        {state.error && <p className="message error-message">{state.error}</p>}
        <button
          className={`button ${action.primary ? "primary" : "secondary"}`}
          disabled={state.busy || missing}
        >
          {state.busy ? "Saving…" : "Save"}
        </button>
      </form>
    </details>
  );
}
