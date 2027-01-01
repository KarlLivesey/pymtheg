// SPDX-License-Identifier: MIT
/** The coding agents, over HTTP: how to connect one, and which are here. */
import { existsSync } from "node:fs";
import { agentsHere } from "../project/agents-here.js";
import { outputRegistryLaunchArguments } from "../contracts/registry.js";
import { agentOffers } from "../install/offers.js";
import type { AgentOffers, AgentsHere } from "../shared/agents.js";
import { packageVersion } from "../shared/package-version.js";
import { storagePath } from "../storage/local.js";
import type { StudioRoute } from "./server-http.js";

export function agentsRoute({ req, url, service, send }: StudioRoute) {
  if (req.method !== "GET") return Promise.resolve(false);
  if (url.pathname === "/api/agents/here")
    return send({
      now: new Date().toISOString(),
      agents: agentsHere(service.root),
    } satisfies AgentsHere);
  if (url.pathname !== "/api/agents") return Promise.resolve(false);
  return send({
    version: packageVersion,
    agents: agentOffers(
      service.root,
      outputRegistryLaunchArguments(service.outputRegistry),
    ),
    folder: service.root,
    isSetUp: existsSync(storagePath(service.root, "settings")),
  } satisfies AgentOffers);
}
