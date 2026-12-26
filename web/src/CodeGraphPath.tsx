// SPDX-License-Identifier: MIT
import type { FocusTarget } from "./CodeGraphPanel";
import { unwrittenText } from "../../src/graph/link-kinds";
import type { FocusView } from "../../src/studio/code-graph-focus";
import { CopyText } from "./CopyId";
import { CopyLocation, NumberedSource } from "./DeclarationSource";

/** The start stays available while browsing for a destination. */
export function CallPathStart({
  start,
  onShow,
  onClear,
}: {
  start: FocusTarget;
  onShow: () => void;
  onClear: () => void;
}) {
  return (
    <div className="code-graph-start" role="group" aria-label="Call path start">
      <span>Next call path starts at</span>
      <button type="button" className="text-link" onClick={onShow}>
        {start.name} · {start.file}
      </button>
      <button type="button" className="button secondary" onClick={onClear}>
        Clear start
      </button>
    </div>
  );
}

/** Use the displayed endpoints even if the next path's start has changed. */
export function CallPathResult({
  data,
  to,
  onTrace,
}: {
  data: FocusView;
  to: string;
  onTrace: (from: FocusTarget, to: string) => void;
}) {
  const start = data.nodes.find((node) => node.id === data.focus);
  const end = data.nodes.find((node) => node.id === to);
  if (
    !start ||
    !end ||
    (data.found && data.nodes.length !== data.edges.length + 1)
  )
    return (
      <p className="message notice-message">
        A declaration in this call path is no longer in the code index.
      </p>
    );
  const path = data.found
    ? data.nodes
        .map(({ name, file, line }) => `${name} (${file}:${line})`)
        .join("\n")
    : "";
  return (
    <div className="code-graph-start">
      <span>
        {data.found
          ? `Call path from ${start.name} to ${end.name}`
          : data.incomplete
            ? `Search limit reached. The path search from ${start.name} to ${end.name} is incomplete. Try starting closer to ${end.name}.`
            : data.depth === 1
              ? `No direct call from ${start.name} to ${end.name} (definite calls only).`
              : `No call path within ${data.depth} calls from ${start.name} to ${end.name} (definite calls only).`}
      </span>
      <button
        className="button secondary"
        type="button"
        onClick={() => onTrace(end, start.id)}
      >
        Trace reverse path
      </button>
      {path && (
        <CopyText
          key={path}
          text={path}
          label="Copy call path"
          manualLabel="Copy call path manually"
          multiline
        />
      )}
      {path && data.edges.length > 0 && (
        <details className="code-call-sites">
          <summary>Call sites</summary>
          <ol>
            {data.edges.map(({ from, site }, i) => (
              <li key={from}>
                {data.nodes[i]!.name} calls {data.nodes[i + 1]!.name}
                {site?.method && `, method ${site.method} (${unwrittenText})`}
                {site && (
                  <>
                    {" at "}
                    <code>
                      {site.file}:{site.line}
                    </code>{" "}
                    <CopyLocation source={site} />
                    {site.context && (
                      <NumberedSource
                        lines={site.context.lines}
                        firstLine={site.context.firstLine}
                        highlight={site.line}
                      />
                    )}
                  </>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}

/** Changing the next path's start leaves the displayed trace alone. */
export function CallPathActions({
  start,
  selected,
  onStart,
  onPath,
}: {
  start: FocusTarget | null;
  selected: FocusTarget;
  onStart: (node: FocusTarget) => void;
  onPath: (to: string) => void;
}) {
  if (start?.id === selected.id)
    return (
      <span className="muted">
        Select another declaration to trace a call path.
      </span>
    );
  return (
    <>
      {start && (
        <button
          type="button"
          className="button secondary"
          onClick={() => onPath(selected.id)}
        >
          Call path from {start.name} to here
        </button>
      )}
      <button
        type="button"
        className="text-link"
        onClick={() => onStart(selected)}
      >
        {start ? "Start here instead" : "Start a call path here"}
      </button>
    </>
  );
}
