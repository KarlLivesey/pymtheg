// SPDX-License-Identifier: MIT
// The Studio top bar: project name, setup and trust, report import, agent
// connection, the editor/architecture switch, the guide and connection state.
import type React from "react";
import { useRef } from "react";
import type { ProjectView } from "../../src/studio/protocol";
import { basename } from "./app-helpers";

export function TopBar({
  project,
  connected,
  architectureOpen,
  codeGraphOpen,
  designGraphOpen,
  modalOpen,
  onHome,
  onSetup,
  onImport,
  onConnect,
  onDesignEditor,
  onArchitecture,
  onCodeGraph,
  onDesignGraph,
  onGuide,
}: {
  project: ProjectView | null;
  connected: boolean;
  architectureOpen: boolean;
  codeGraphOpen: boolean;
  designGraphOpen: boolean;
  modalOpen: boolean;
  onHome: () => void;
  onSetup: () => void;
  onImport: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onConnect: () => void;
  onDesignEditor: () => void;
  onArchitecture: () => void;
  onCodeGraph: () => void;
  onDesignGraph: () => void;
  onGuide: () => void;
}) {
  const reportInput = useRef<HTMLInputElement>(null);
  return (
    <header className="topbar" inert={modalOpen}>
      <a
        href="#"
        className="brand"
        onClick={(e) => {
          e.preventDefault();
          onHome();
        }}
      >
        <span className="brand-mark" aria-hidden="true">
          P<span>15</span>
        </span>
        <span>
          Pymtheg<small>DESIGN WORKSPACE</small>
        </span>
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
        <span className="local-pill">LOCAL</span>
      </div>
      <div className="top-actions">
        {project && (
          <button className="quiet-action" onClick={onSetup}>
            Project setup
          </button>
        )}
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
        <button
          type="button"
          className="quiet-action"
          onClick={() => reportInput.current?.click()}
        >
          Import check report
        </button>
        <input
          ref={reportInput}
          hidden
          type="file"
          accept=".json"
          onChange={onImport}
        />
        <button className="quiet-action" onClick={onConnect}>
          Connect agent
        </button>
        <button
          className="quiet-action"
          aria-pressed={!architectureOpen && !codeGraphOpen && !designGraphOpen}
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
