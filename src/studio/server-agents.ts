// SPDX-License-Identifier: MIT
/** The coding agents, over HTTP: how to connect one. */
import { outputRegistryLaunchArguments } from "../contracts/registry.js";
import { agentOffers } from "../install/offers.js";
import type { AgentOffers } from "../shared/agents.js";
import type { StudioRoute } from "./server-http.js";

export function agentsRoute({ req, url, service, send }: StudioRoute) {
  if (req.method !== "GET" || url.pathname !== "/api/agents")
    return Promise.resolve(false);
  return send({
    agents: agentOffers(
      service.root,
      outputRegistryLaunchArguments(service.outputRegistry),
    ),
    folder: service.root,
  } satisfies AgentOffers);
}
