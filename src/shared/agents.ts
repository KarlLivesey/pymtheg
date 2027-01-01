// SPDX-License-Identifier: MIT
// The coding agents a project can be worked on with, as Studio is told of them.

/** One that Pymtheg knows how to connect. */
export interface AgentOffer {
  id: string;
  name: string;
  /** It is on the computer Studio runs on. */
  isFound: boolean;
  /** Its configuration has Pymtheg already. */
  isAdded: boolean;
  /** The older version that its settings start; null where they name none, or
   * no older one than this. */
  starts: string | null;
  /** Takes Pymtheg, and the leave to use it, out of its settings again. */
  remove: string;
  /** Adds Pymtheg to it; none where only the entry by hand has all. */
  command: string | null;
  /** The file that this changes. */
  file: string;
  /** The file that lets it use Pymtheg without asking each time, if the command
   * writes one. */
  allows: string | null;
  /** What goes into `file`, in the form of that agent. */
  entry: string;
}
export interface AgentOffers {
  /** The version of the Pymtheg that Studio is. */
  version: string;
  agents: AgentOffer[];
  /** The project's folder, to start it in. */
  folder: string;
  /** It is a project. Before that no agent leaves word here that it came. */
  isSetUp: boolean;
}

/** One whose server was started in this checkout, by the name it gave itself. */
export interface AgentHere {
  name: string;
  /** When it last was. */
  at: string;
  /** It is now. */
  isOn: boolean;
  /** When its server started, the last of several; none while it is not there. */
  since?: string;
}
