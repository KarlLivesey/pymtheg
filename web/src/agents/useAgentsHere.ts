// SPDX-License-Identifier: MIT
// Which agents are connected to this checkout now, or were: looked at again and
// again while somebody waits for one.
import { useEffect, useState } from "react";
import type { AgentHere, AgentsHere } from "../../../src/shared/agents";
import { moment } from "../home/moment";
import { usePanelRead } from "../usePanelRead";

const againMs = 2_000;

export function useAgentsHere(): AgentsHere | undefined {
  const [round, setRound] = useState(0);
  const { data, error, last } = usePanelRead<AgentsHere>("agents/here", round);
  // A while after each answer, however long that took.
  const isAnswered = !!(data ?? error);
  useEffect(() => {
    if (!isAnswered) return;
    const timer = setTimeout(() => setRound((n) => n + 1), againMs);
    return () => clearTimeout(timer);
  }, [isAnswered, round]);
  return last;
}

/** "connected now", or when it was here. */
export const whenHere = ({ isOn, at }: AgentHere) =>
  isOn ? "connected now" : `was here, ${moment(at)}`;
/** "Claude Code is connected", or when it was. */
export const hereWords = ({ name, isOn, at }: AgentHere) =>
  isOn ? `${name} is connected` : `${name} was here, ${moment(at)}`;
