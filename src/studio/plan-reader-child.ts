// SPDX-License-Identifier: MIT
/** The process that reads a large plan's list (plan-reader.ts): it answers one
 * request after the other and keeps what it judged between them. It ends when
 * told, and when Studio is gone. */
import "../shared/quiet-warnings.js";
import { registerSource } from "../graph/live-inventory.js";
import { StudioError } from "./errors.js";
import {
  answerPlan,
  type ChildAsk,
  type ChildReply,
  type PlanHeld,
} from "./plan-reader.js";
import { planJudged } from "./plan-standing.js";
import { createStudioService } from "./service.js";

process.on("disconnect", () => process.exit());
const send = (reply: ChildReply) => process.send!(reply);

const service = createStudioService(process.argv[2]!);
const held: PlanHeld = {};
// Studio watches the files; this process has its word for them.
let notices: number | null = null;
registerSource(service.root, {
  capture: () => Promise.reject(Error("The plan is read from the index.")),
  notices: () => notices ?? 0,
  settled: () => notices !== null,
});
process.on("message", (message: ChildAsk) => {
  ({ notices } = message);
  answerPlan(service, held, message.asked, new AbortController().signal).then(
    (value) =>
      send({
        id: message.id,
        value,
        judged: held.plan ? planJudged(held.plan.standing) : null,
      }),
    (error: unknown) =>
      send({
        id: message.id,
        error: {
          ...(error instanceof StudioError ? { status: error.status } : {}),
          message: error instanceof Error ? error.message : String(error),
        },
      }),
  );
});
send({ ready: true });
