// SPDX-License-Identifier: MIT
/** What Studio says beside records of other worktrees, as it was found last. It
 * is looked at again when somebody asks for it and something there or here is
 * another: one worktree at a time, so that whoever asks for the plan meanwhile
 * waits for one of them at most. */
import {
  elsewhereMark,
  othersWithPlan,
  restsAsBefore,
  type OthersHave,
} from "../architecture/other-worktrees.js";
import type { Remarks } from "../shared/elsewhere.js";
import { askPlan } from "./plan-reader.js";
import type { StudioService } from "./service.js";

interface Look {
  remarks: Remarks;
  /** What they were found from. */
  mark: string;
  rests: OthersHave["rests"];
  /** The look that is under way. */
  running: Promise<Remarks> | undefined;
}
const looks = new WeakMap<StudioService, Look>();

/** One that is asked for while another looks takes that answer. */
export async function remarksElsewhere(
  service: StudioService,
  signal: AbortSignal,
): Promise<Remarks> {
  let look = looks.get(service);
  if (!look)
    looks.set(
      service,
      (look = { remarks: {}, mark: "", rests: [], running: undefined }),
    );
  while (look.running)
    try {
      return await look.running;
    } catch {
      // Whoever began it has left, or it failed for them: this one looks.
      signal.throwIfAborted();
    }
  const mine = look,
    running = lookAgain(service, mine, signal).finally(() => {
      mine.running = undefined;
    });
  mine.running = running;
  return running;
}
async function lookAgain(
  service: StudioService,
  look: Look,
  signal: AbortSignal,
): Promise<Remarks> {
  const { root } = service,
    others = await othersWithPlan(root);
  if (!others.length) return {};
  // Taken first: what changes meanwhile is found changed the next time.
  const mark = elsewhereMark(root, others);
  if (look.mark === mark && restsAsBefore(look.rests)) return look.remarks;
  let found = await askPlan(service, { what: "elsewhere", others }, signal);
  // Between two worktrees whoever asked can have left: then it ends, and what
  // was read of those is kept for the next look (other-worktrees.ts).
  while (!found) found = await askPlan(service, { what: "elsewhere" }, signal);
  // One that was locked is read the next time, though no file changes.
  look.mark = found.unread.length ? "" : mark;
  look.rests = found.rests;
  return (look.remarks = found.remarks);
}
