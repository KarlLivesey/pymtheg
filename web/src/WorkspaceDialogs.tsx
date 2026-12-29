// SPDX-License-Identifier: MIT
// Small workspace dialogs: agent connection, recovery review and the
// data-shape loading notice.
import { useState } from "react";
import type { ProjectView } from "../../src/studio/protocol";
import type { RecoveryView } from "../../src/studio/recovery";
import { downloadJson } from "./app-helpers";
import { Dialog } from "./ui/Dialog";

export function AgentConnectionDialog({
  agentConnection,
  onClose,
}: {
  agentConnection: ProjectView["agentConnection"] | undefined;
  onClose: () => void;
}) {
  const [connectionNotice, setConnectionNotice] = useState("");
  return (
    <Dialog
      title="Let your agent check the design"
      wide
      onClose={onClose}
      actions={
        <>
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
        </>
      }
    >
      <p>
        Add this server to your agent’s MCP configuration: it checks designs and
        generates stubs.
      </p>
      <pre className="connection-config">
        {JSON.stringify({ mcpServers: { pymtheg: agentConnection } }, null, 2)}
      </pre>
      <ul>
        <li>Local, and limited to this project.</li>
        <li>Pymtheg never writes your code or business logic.</li>
        <li>Formats vary by client; nothing is installed automatically.</li>
      </ul>
      <p role="status">{connectionNotice}</p>
    </Dialog>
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
    <Dialog
      title="Review the saved recovery draft"
      wide
      onClose={onClose}
      actions={
        <>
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
        </>
      }
    >
      <p>
        Your current editor buffers are unchanged. Another window may have saved
        the versions below. Download them before replacing recovery if you need
        both. Original source files will not change.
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
    </Dialog>
  );
}

export function OpeningTypeDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      title="Opening data shape"
      onClose={onClose}
      actions={
        <button className="button secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      <p>Checking the current source and loading its fields.</p>
    </Dialog>
  );
}
