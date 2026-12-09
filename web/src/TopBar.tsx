// SPDX-License-Identifier: MIT
// The Studio top bar: the project name, the views (design editor,
// architecture, code graph), the trust question, one menu of project actions
// (setup, report import, agent connection), the guide and connection state.
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ProjectView } from "../../src/studio/protocol";
import { basename } from "./app-helpers";

export function TopBar({
  project,
  connected,
  overviewOpen,
  architectureOpen,
  codeGraphOpen,
  designGraphOpen,
  modalOpen,
  onSetup,
  onImport,
  onConnect,
  onOverview,
  onDesignEditor,
  onArchitecture,
  onCodeGraph,
  onDesignGraph,
  onGuide,
}: {
  project: ProjectView | null;
  connected: boolean;
  overviewOpen: boolean;
  architectureOpen: boolean;
  codeGraphOpen: boolean;
  designGraphOpen: boolean;
  modalOpen: boolean;
  onSetup: () => void;
  onImport: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onConnect: () => void;
  onOverview: () => void;
  onDesignEditor: () => void;
  onArchitecture: () => void;
  onCodeGraph: () => void;
  onDesignGraph: () => void;
  onGuide: () => void;
}) {
  const reportInput = useRef<HTMLInputElement>(null);
  return (
    <header className="topbar" inert={modalOpen}>
      {/* The brand opens the Overview, Studio's home screen. */}
      <a
        href="#"
        className="brand"
        aria-label="Pymtheg: Overview"
        title="Overview"
        aria-current={overviewOpen ? "page" : undefined}
        onClick={(e) => {
          e.preventDefault();
          onOverview();
        }}
      >
        <span className="brand-mark" aria-hidden="true">
          P<span>15</span>
        </span>
        <span>Pymtheg</span>
      </a>
      <div className="project-breadcrumb">
        <span className="breadcrumb-dot" />
        <span
          className="project-title"
          title={project?.workspace?.name ?? project?.root}
        >
          {project
            ? (project.workspace?.name ?? basename(project.root))
            : "Opening workspace"}
        </span>
      </div>
      <nav className="view-switch" aria-label="Views">
        <button
          className="quiet-action"
          aria-pressed={overviewOpen}
          onClick={onOverview}
        >
          Overview
        </button>
        <button
          className="quiet-action"
          aria-pressed={
            !overviewOpen &&
            !architectureOpen &&
            !codeGraphOpen &&
            !designGraphOpen
          }
          onClick={onDesignEditor}
        >
          Design editor
        </button>
        <button
          className="quiet-action"
          aria-pressed={architectureOpen && !codeGraphOpen && !designGraphOpen}
          onClick={onArchitecture}
        >
          Architecture
        </button>
        <button
          className="quiet-action"
          aria-pressed={codeGraphOpen}
          onClick={onCodeGraph}
        >
          Code graph
        </button>
        <button
          className="quiet-action"
          aria-pressed={designGraphOpen}
          onClick={onDesignGraph}
        >
          Design graph
        </button>
      </nav>
      <div className="top-actions">
        {project?.trust === "unanswered" && (
          // D22: a checkout with no trust answer on this machine (a clone)
          // runs nothing until the question is answered.
          <button
            className="quiet-action trust-unanswered"
            title="No build tool runs on this repository until you answer."
            onClick={onSetup}
          >
            Do you trust this repository? Answer
          </button>
        )}
        <ProjectMenu
          items={[
            ...(project ? [{ label: "Project setup", onSelect: onSetup }] : []),
            {
              label: "Import check report",
              onSelect: () => reportInput.current?.click(),
            },
            { label: "Connect agent", onSelect: onConnect },
          ]}
        />
        <input
          ref={reportInput}
          hidden
          type="file"
          accept=".json"
          onChange={onImport}
        />
        <button className="quiet-action" onClick={onGuide}>
          Guide <kbd>?</kbd>
        </button>
        <span
          className={`connection ${connected ? "online" : ""}`}
          title={connected ? "Connected to local workspace" : "Disconnected"}
        >
          {connected ? "Connected" : "Offline"}
        </span>
      </div>
    </header>
  );
}

/** One menu of the project's one-off actions: opens below its button, moves
 * with the arrow keys, closes with Escape, Tab or a click outside. */
function ProjectMenu({
  items,
}: {
  items: readonly { label: string; onSelect: () => void }[];
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Opened right-aligned under its button; where that would leave the
  // viewport (the button wraps to the left on a narrow screen), left-aligned.
  useLayoutEffect(() => {
    const list = menu.current;
    if (open && list && list.getBoundingClientRect().left < 0)
      list.classList.add("align-start");
  }, [open]);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target))
        setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  const onKeyDown = (event: React.KeyboardEvent) => {
    const all = [
      ...(menu.current?.querySelectorAll<HTMLButtonElement>(
        "[role=menuitem]",
      ) ?? []),
    ];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : all.length - 1;
      all[(at + step) % all.length]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      button.current?.focus();
    } else if (event.key === "Tab") setOpen(false);
  };
  return (
    <div className="top-menu">
      <button
        ref={button}
        type="button"
        className="quiet-action"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        Project <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label="Project"
          className="top-menu-list"
          onKeyDown={onKeyDown}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                // A dialog the action opens returns focus where it was: here.
                button.current?.focus();
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
