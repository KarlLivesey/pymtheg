// SPDX-License-Identifier: MIT
// The coding agents a project can be worked on with, as Studio is told of them.

export type AgentAsks = "asks" | "decides" | "allows";

/** One that Pymtheg knows how to connect. */
export interface AgentOffer {
  id: string;
  name: string;
  /** What the name begins with that it gives itself to a server it starts. */
  callsItself: string;
  /** It is on the computer Studio runs on. */
  isFound: boolean;
  /** Its configuration has Pymtheg already. */
  isAdded: boolean;
  /** The older version that its settings start; null where they name none, or
   * no older one than this. */
  starts: string | null;
  /** Takes Pymtheg, and the leave to use it, out of its settings again. */
  remove: string;
  /** Brings that up to date, and changes nothing of what it may do. */
  refresh: string;
  /** What it does before it uses Pymtheg, where no rule of ours is written:
   * it asks, goes by its own settings or judgement, or just uses it. */
  asks: AgentAsks | null;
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

export interface AgentsHere {
  /** The time where the servers are: they say theirs by the same clock. */
  now: string;
  agents: AgentHere[];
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
