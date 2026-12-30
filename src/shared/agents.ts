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
  agents: AgentOffer[];
  /** The project's folder, to start it in. */
  folder: string;
}
