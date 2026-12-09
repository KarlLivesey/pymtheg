// SPDX-License-Identifier: MIT
// Small workspace dialogs: agent connection, symbol references, recovery
// review, the getting-started guide and the data-shape loading notice.
import { useMemo, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { identity as publicIdentity } from "../../src/shared/identity-values";
import type { ProjectView, SymbolView } from "../../src/studio/protocol";
import type { RecoveryView } from "../../src/studio/recovery";
import { basename, downloadJson } from "./app-helpers";

export function AgentConnectionDialog({
  agentConnection,
  onClose,
}: {
  agentConnection: ProjectView["agentConnection"] | undefined;
  onClose: () => void;
}) {
  const [connectionNotice, setConnectionNotice] = useState("");
  return (
    <div className="modal-backdrop">
      <section
        className="modal agent-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-title"
      >
        <span className="eyebrow">USE YOUR CODING AGENT</span>
        <h2 id="agent-title">Let your agent check the design</h2>
        <p>
          Add this server to your agent’s MCP configuration: it checks designs
          and generates stubs.
        </p>
        <pre className="connection-config">
          {JSON.stringify(
            { mcpServers: { pymtheg: agentConnection } },
            null,
            2,
          )}
        </pre>
        <ul>
          <li>Local, and limited to this project.</li>
          <li>Pymtheg never writes your code or business logic.</li>
          <li>Formats vary by client; nothing is installed automatically.</li>
        </ul>
        <p role="status">{connectionNotice}</p>
        <div className="modal-actions">
          <button className="button secondary" onClick={onClose}>
            Close
          </button>
          <button
            className="button primary"
            onClick={() =>
              void navigator.clipboard
                .writeText(
                  JSON.stringify(
                    { mcpServers: { pymtheg: agentConnection } },
                    null,
                    2,
                  ),
                )
                .then(() =>
                  setConnectionNotice(
                    "Configuration copied. Paste it into your agent’s MCP settings.",
                  ),
                )
                .catch(() =>
                  setConnectionNotice(
                    "Copy was unavailable. Select and copy the configuration above.",
                  ),
                )
            }
          >
            Copy configuration
          </button>
        </div>
      </section>
    </div>
  );
}

export function ReferencesDialog({
  symbol,
  report,
  onJump,
  onClose,
}: {
  symbol: SymbolView;
  report: Report | null;
  onJump: (span: Span) => void;
  onClose: () => void;
}) {
  const lineIndex = useMemo(
    () =>
      new Map(
        (report?.snapshot.files ?? []).map((s) => {
          const starts = [0];
          for (let i = 0; i < s.text.length; i++)
            if (s.text[i] === "\n") starts.push(i + 1);
          return [s.file, starts] as const;
        }),
      ),
    [report],
  );
  function sourceLocation(span: Span) {
    if (
      report?.snapshot.files.some((f) => f.file === span.file && f.text === "")
    )
      return `${basename(span.file)} · offset ${span.start} (source omitted)`;
    const starts = lineIndex.get(span.file) ?? [0];
    let lo = 0,
      hi = starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid]! <= span.start) lo = mid;
      else hi = mid;
    }
    return `${basename(span.file)}:${lo + 1}:${span.start - starts[lo]! + 1}`;
  }
  return (
    <div className="modal-backdrop">
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="references-title"
      >
        <h2 id="references-title">References to {symbol.name}</h2>
        <p>{symbol.signature}</p>
        {(symbol.references ?? []).slice(0, 200).map((span, i) => (
          <button
            key={i}
            className="reference-row"
            onClick={() => {
              onJump(span);
              onClose();
            }}
          >
            {sourceLocation(span)} <span>Go to source ↗</span>
          </button>
        ))}
        {!symbol.references?.length && (
          <p>No resolved call references in this snapshot.</p>
        )}
        <button className="button secondary" onClick={onClose}>
          Close references
        </button>
      </section>
    </div>
  );
}

export function RecoveryReviewDialog({
  review,
  buffers,
  onClose,
  onResume,
}: {
  review: RecoveryView;
  buffers: Record<string, string>;
  onClose: () => void;
  onResume: (revision: RecoveryView["revision"]) => void;
}) {
  return (
    <div className="modal-backdrop">
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="recovery-title"
      >
        <h2 id="recovery-title">Review the saved recovery draft</h2>
        <p>
          Your current editor buffers are unchanged. Another window may have
          saved the versions below. Download them before replacing recovery if
          you need both. Original source files will not change.
        </p>
        {review.drafts.length === 0 ? (
          <p>No unsaved files in the saved recovery record.</p>
        ) : (
          review.drafts.map((d) => (
            <details key={d.path}>
              <summary>{d.path}</summary>
              <h3>Saved recovery</h3>
              <pre className="disk-preview">{d.text}</pre>
              <h3>This window</h3>
              <pre className="disk-preview">
                {buffers[d.path] ?? "No buffer open for this file."}
              </pre>
            </details>
          ))
        )}
        <div className="modal-actions">
          <button className="button secondary" onClick={onClose}>
            Keep both unchanged
          </button>
          <button
            className="button secondary"
            onClick={() => downloadJson(review, "pymtheg-recovery.json")}
          >
            Download saved recovery
          </button>
          <button
            className="button primary"
            onClick={() => {
              onResume(review.revision);
              onClose();
            }}
          >
            Use this window for recovery
          </button>
        </div>
      </section>
    </div>
  );
}

export function GuideDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal guide-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="guide-title"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className="modal-close"
          aria-label="Close guide"
          onClick={onClose}
        >
          ×
        </button>
        {/* The text scrolls (focusable, so the keyboard can scroll it); its
            one action stays in view below it. */}
        <div
          className="guide-body"
          role="region"
          aria-label="Guide"
          tabIndex={0}
        >
          <span className="eyebrow">GETTING STARTED</span>
          <h2 id="guide-title">Design with the consequences in view.</h2>
          <ol className="guide-steps">
            <li>
              <b>Describe the boundaries.</b> Define types, operations, outcomes
              and effects in a {publicIdentity.extension} file.
            </li>
            <li>
              <b>Check the design.</b> Follow a finding to its source. Use Work,
              Structure and Evidence to understand why it matters.
            </li>
            <li>
              <b>Explore behaviour.</b> Select an entry, run a bounded
              simulation, and step through a counterexample.
            </li>
            <li>
              <b>Refine and repeat.</b> Edit the model, check again, and save
              when you are ready. Old evidence stays tied to its source.
            </li>
          </ol>
          <div className="shortcut-grid">
            <span>Check current file</span>
            <kbd>Ctrl / ⌘ Enter</kbd>
            <span>Save</span>
            <kbd>Ctrl / ⌘ S</kbd>
            <span>Completion</span>
            <kbd>Ctrl / ⌘ Space</kbd>
          </div>
          <h3>Reading results</h3>
          <ul className="guide-notes">
            <li>
              Unknowns and unsupported checks stay visible. A completed run is
              not a universal correctness proof.
            </li>
            <li>
              Structure arrows follow calls and declared dependencies. They do
              not prove that every consumer breaks after a change.
            </li>
            <li>
              Work counts are structural counters under declared assumptions,
              not elapsed-time predictions.
            </li>
            <li>
              A finding that disappears between runs does not prove what it
              found is fixed.
            </li>
            <li>Importing documents and records does not check them.</li>
          </ul>
        </div>
        <div className="modal-actions">
          <button className="button primary" onClick={onClose}>
            Got it
          </button>
        </div>
      </section>
    </div>
  );
}

export function OpeningTypeDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop">
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Opening data shape"
      >
        <h2>Opening data shape</h2>
        <p>Checking the current source and loading its fields.</p>
        <button className="button secondary" onClick={onClose}>
          Close
        </button>
      </section>
    </div>
  );
}
