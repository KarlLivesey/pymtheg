// SPDX-License-Identifier: MIT
/** What Studio says beside records of other worktrees, as it was found last. It
 * is looked at again when somebody asks for it and something there or here is
 * another: one worktree at a time, so that whoever asks for the plan meanwhile
 * waits for one of them at most. */
import {
  elsewhereMark,
  othersWithPlan,
} from "../architecture/other-worktrees.js";
import type { Remarks } from "../shared/elsewhere.js";
import { askPlan } from "./plan-reader.js";
import type { StudioService } from "./service.js";

interface Look {
  remarks: Remarks;
  /** What they were found from. */
  mark: string;
  /** The look that is under way. */
  turn: Promise<unknown>;
}
const looks = new WeakMap<StudioService, Look>();

export async function remarksElsewhere(
  service: StudioService,
  signal: AbortSignal,
): Promise<Remarks> {
  let look = looks.get(service);
  if (!look)
    looks.set(
      service,
      (look = { remarks: {}, mark: "", turn: Promise.resolve() }),
    );
  const mine = look,
    answer = mine.turn.then(() => lookAgain(service, mine, signal));
  mine.turn = answer.catch(() => {});
  return answer;
}
async function lookAgain(
  service: StudioService,
  look: Look,
  signal: AbortSignal,
): Promise<Remarks> {
  signal.throwIfAborted();
  const { root } = service,
    others = othersWithPlan(root);
  if (!others.length) return {};
  // Taken first: what changes meanwhile is found changed the next time.
  const mark = elsewhereMark(root, others);
  if (look.mark === mark) return look.remarks;
  for (let isFirst = true; ; isFirst = false) {
    const remarks = await askPlan(
      service,
      { what: "elsewhere", others, isFirst },
      signal,
    );
    if (!remarks) continue;
    look.mark = mark;
    return (look.remarks = remarks);
  }
}
