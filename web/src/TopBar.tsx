// SPDX-License-Identifier: MIT
// The Studio top bar: the project name, the views (design editor,
// architecture, code graph), the trust question, one menu of project actions
// (setup, report import, agent connection), the guide and connection state.
import type React from "react";
import { useRef } from "react";
import { ActionMenu } from "./ActionMenu";
import { ThemePicker } from "./ThemePicker";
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
  projectButton,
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
  projectButton: React.RefObject<HTMLButtonElement | null>;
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
        <ActionMenu
          label="Project"
          buttonRef={projectButton}
          className="quiet-action"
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
        <ThemePicker />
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
