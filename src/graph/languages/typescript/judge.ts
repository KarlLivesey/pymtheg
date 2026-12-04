// SPDX-License-Identifier: MIT
import {
  HANDLED,
  type Judge,
  type JudgeInput,
  type Judged,
} from "./judge-model.js";
import type { JudgeScope } from "./judge-scope.js";
import { createJudgeCore } from "./judge-core.js";
import { createJudgeTaint } from "./judge-taint.js";
import { createJudgeGraph } from "./judge-graph.js";
import { createJudgeTypes } from "./judge-types.js";
import { createJudgeExpressions } from "./judge-expressions.js";
import { createJudgeMembers } from "./judge-members.js";
import { createJudgeDeclarations } from "./judge-declarations.js";
import { createJudgeCalls } from "./judge-calls.js";

export {
  HANDLED,
  JUDGE_BOUND_REASON,
  JUDGE_BUDGET,
  JUDGE_DEPTH,
  JUDGE_PROGRAM_BUDGET,
  JudgeLimit,
  judgeStatistics,
  setGraphBudgets,
  setJudgeBudget,
  setJudgeProgramBudget,
  type Env,
  type Judge,
  type JudgeInput,
  type Judged,
} from "./judge-model.js";

export function createJudge(input: JudgeInput): Judge {
  const { checker, program, taint, failedNames } = input;
  // The parts are built in this order (it fixes the order of HANDLED).
  const judge = {
    input,
    checker,
    program,
    taint,
    failedNames,
    flight: 0,
  } as JudgeScope;
  Object.assign(judge, createJudgeCore(judge));
  Object.assign(judge, createJudgeTaint(judge));
  Object.assign(judge, createJudgeGraph(judge));
  Object.assign(judge, createJudgeTypes(judge));
  Object.assign(judge, createJudgeExpressions(judge));
  Object.assign(judge, createJudgeMembers(judge));
  Object.assign(judge, createJudgeDeclarations(judge));
  Object.assign(judge, createJudgeCalls(judge));

  // The kinds handled by the J-kind switches (all of them, by construction).
  HANDLED.element = [
    "failed",
    "clean",
    "union",
    "tuple",
    "checked",
    "object (library iterables)",
  ];
  HANDLED.await = [
    "failed",
    "clean",
    "union",
    "checked",
    "object (library promises, non-thenables)",
    "literal (non-thenable)",
    "other non-thenables",
  ];
  HANDLED.call = [
    "failed",
    "clean",
    "checked",
    "function",
    "static (new of a class)",
    "object (call/construct signatures)",
    "literal (call/construct signatures)",
    "union",
  ];

  return {
    expression: judge.entry(judge.expression),
    tainted: judge.entry((judged: Judged) => judge.tainted(judged)),
    signatureDependsOnFailed: judge.signatureDependsOnFailed,
    reaches: (node) => judge.reachesGraph([node]),
  };
}
