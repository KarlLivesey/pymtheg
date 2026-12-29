// SPDX-License-Identifier: MIT
// The files below a folder that could not be read whole, each with what was said
// of it. One opens at its problem.
import type { NotRead } from "../../../src/shared/code-folder";
import { writeAddress } from "../address";
import { GraphReadError } from "../GraphReadError";
import { follow } from "../Rail";
import { usePanelRead } from "../usePanelRead";

export function NotReadFiles({
  dir,
  codeChanges,
  onOpen,
}: {
  dir: string;
  codeChanges: number;
  onOpen: (path: string) => void;
}) {
  const { last, error, retry } = usePanelRead<NotRead>(
    "code-graph/not-read?dir=" + encodeURIComponent(dir),
    codeChanges,
  );
  const more = last ? last.total - last.files.length : 0;
  return (
    <>
      <h2>Not read whole</h2>
      <p>
        What they declare and use may be missing here. Mend them, then read the
        code again.
      </p>
      <GraphReadError error={error} label="Read the list again" retry={retry} />
      {!last && !error && (
        <p role="status" className="muted">
          Reading which they are…
        </p>
      )}
      {last && !last.total && <p>All of it was read by now.</p>}
      <ul role="list" className="not-read">
        {last?.files.map(({ path, isFailed, said }) => (
          <li key={path}>
            <a
              className="text-link"
              href={writeAddress({
                view: "code",
                graph: "file",
                file: path,
                selected: "@file",
              })}
              onClick={(event) => follow(event, () => onOpen(path))}
            >
              {dir ? path.slice(dir.length + 1) : path}
            </a>
            <small>
              {isFailed ? said : `Read in part${said ? `: ${said}` : ""}`}
            </small>
          </li>
        ))}
      </ul>
      {more > 0 && (
        <p className="muted">and {more.toLocaleString("en")} more</p>
      )}
    </>
  );
}
