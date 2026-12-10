// SPDX-License-Identifier: MIT
// The explorer sidebar: the view's title, searchable design files with
// unsaved markers, the new-design button and the workspace guide link.
import { useState } from "react";
import type { ProjectView } from "../../src/studio/protocol";
import { basename } from "./app-helpers";

export function FileExplorer({
  project,
  file,
  buffers,
  modalOpen,
  architectureOpen,
  onNewDesign,
  onOpen,
}: {
  project: ProjectView | null;
  file: string;
  buffers: Record<string, string>;
  modalOpen: boolean;
  architectureOpen: boolean;
  onNewDesign: () => void;
  onOpen: (path: string) => void;
}) {
  const [fileQuery, setFileQuery] = useState(""),
    [fileLimit, setFileLimit] = useState(200);
  const workspace = project
    ? (project.workspace?.name ?? basename(project.root))
    : "Your project";
  return (
    <aside className="sidebar" inert={modalOpen} hidden={architectureOpen}>
      {/* The view's title, where every view has its own. */}
      <div className="editor-title">
        <h1 className="view-title">Design editor</h1>
      </div>
      <div className="workspace-name">
        {/* The name takes the room the button leaves, cut short with an
            ellipsis (in full as its title); the button keeps its size. */}
        <div className="workspace-label">
          <strong title={workspace}>{workspace}</strong>
          <span>
            {project?.files.length ?? 0} design{" "}
            {project?.files.length === 1 ? "file" : "files"}
          </span>
        </div>
        <button
          aria-label="New design file"
          title="New design file"
          onClick={onNewDesign}
        >
          ＋
        </button>
      </div>
      <div className="file-list" role="navigation" aria-label="Design files">
        <input
          className="file-search"
          aria-label="Find design files"
          placeholder="Find a design file…"
          value={fileQuery}
          onChange={(e) => {
            setFileQuery(e.target.value);
            setFileLimit(200);
          }}
        />
        {byFolder(
          (project?.files ?? [])
            .filter((f) =>
              f.path.toLowerCase().includes(fileQuery.toLowerCase()),
            )
            .sort(
              (a, b) =>
                a.path.localeCompare(b.path, "en", { numeric: true }) ||
                (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
            )
            .slice(0, fileLimit),
        ).map(([folder, files]) => (
          <div key={folder} className="file-folder">
            {folder && <div className="file-folder-name">{folder}/</div>}
            <ul
              className="file-folder-files"
              aria-label={`${folder || "Project"} files`}
            >
              {files.map((f) => (
                <li key={f.path}>
                  <button
                    className={`file-row ${file === f.path ? "selected" : ""}`}
                    onClick={() => onOpen(f.path)}
                    title={f.path}
                    aria-label={f.path}
                  >
                    <strong>{basename(f.path)}</strong>
                    {buffers[f.path] !== undefined &&
                      buffers[f.path] !== f.text && (
                        <i className="dirty-dot" aria-label="Unsaved changes" />
                      )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {(project?.files.filter((f) =>
          f.path.toLowerCase().includes(fileQuery.toLowerCase()),
        ).length ?? 0) > fileLimit && (
          <button onClick={() => setFileLimit((n) => n + 200)}>
            Show 200 more files
          </button>
        )}
      </div>
    </aside>
  );
}

/** Files under their folder, the project root's first, in the given order. */
function byFolder<T extends { path: string }>(files: readonly T[]) {
  const folders = new Map<string, T[]>();
  for (const f of files) {
    const folder = f.path.includes("/")
      ? f.path.slice(0, f.path.lastIndexOf("/"))
      : "";
    folders.set(folder, [...(folders.get(folder) ?? []), f]);
  }
  return [...folders].sort(([a], [b]) => (a ? (b ? 0 : 1) : b ? -1 : 0));
}
