// SPDX-License-Identifier: MIT
/** A JSON document read as a plan, by the index's rule (`indexPlan`): a
 * document whose path ends in `.json` (any case) and whose text, a
 * byte-order mark aside, parses as a `pymtheg.plan/v1` plan. The planning
 * rows, the heading readers and the plan-version reads use this one rule. */
import { parseArchitectureJson, readArchitectureJson } from "./json.js";
import { mayBePlan, planSchema, type PlanItem } from "./schema.js";

/** A JSON document, by its path, as the index reads one. */
export const jsonDocument = (path: string) =>
  path.toLowerCase().endsWith(".json");

/** The planning records of document `path`, or none when it is not a JSON
 * plan that parses (`planItemsOf`). */
export const documentPlanItems = (path: string, text: string): PlanItem[] =>
  jsonDocument(path) ? planItemsOf(text) : [];

/** The planning records of one document, or none when it is not a plan
 * that parses: the same rule as the index (`indexPlan`). */
export function planItemsOf(text: string): PlanItem[] {
  return planItemForms(text).items;
}

/** Why document `path`, whose text names the plan schema
 * (`"schema": "pymtheg.plan/v1"`), is not a plan that parses: the document,
 * the record and the first problem. Null for a plan that parses and for a
 * document that does not name itself one. Such a document would otherwise
 * read as no plan at all, hiding its valid records. */
export function invalidPlanProblem(path: string, text: string): string | null {
  if (!jsonDocument(path) || !mayBePlan(text)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    // Text that names the plan schema but does not parse is a plan with an
    // error, not some other document.
    return text.includes('"pymtheg.plan/v1"')
      ? `${path} is not valid JSON${jsonProblem(text, error)}.`
      : null;
  }
  if ((raw as { schema?: unknown } | null)?.schema !== "pymtheg.plan/v1")
    return null;
  const parsed = planSchema.safeParse(raw);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0]!;
  const [top, at, ...field] = issue.path;
  const record =
    top === "items" && typeof at === "number"
      ? (raw as { items: { id?: unknown }[] }).items[at]
      : undefined;
  const where = record
    ? `record ${typeof record.id === "string" ? record.id : `at position ${Number(at) + 1}`}${field.length ? `, ${field.join(".")}` : ""}`
    : issue.path.join(".");
  return `${path} is not a valid plan: ${where ? `${where}: ` : ""}${issue.message}.`;
}

/** Why `JSON.parse` refused `text`, as " at line L, column C: reason":
 * the reason without the parser's own position wording, so a message that
 * names a file reads as that file's problem wherever it is shown. */
export function jsonProblem(text: string, error: unknown): string {
  const message = String((error as Error)?.message ?? error);
  const reason = message
    .replace(/\s*in JSON at position \d+.*$/s, "")
    .replace(/\s*\(line \d+ column \d+\)/, "");
  const at = /position (\d+)/.exec(message);
  if (!at) return `: ${reason}`;
  const before = text.replace(/^\uFEFF/, "").slice(0, Number(at[1]));
  const line = before.split("\n").length;
  const column = before.length - before.lastIndexOf("\n");
  return ` at line ${line}, column ${column}: ${reason}`;
}

/** `invalidPlanProblem` of the first of `documents` that has one. */
export function invalidPlanIn(
  documents: readonly { path: string; text: string }[],
): string | null {
  for (const d of documents) {
    const problem = invalidPlanProblem(d.path, d.text);
    if (problem) return problem;
  }
  return null;
}

/** `planItemsOf`, with each record as the index reads it
 * (`parseArchitectureJson`) when that differs: a number JavaScript cannot
 * hold exactly (a decimal, an integer past 2^53) kept as its literal. */
export function planItemForms(text: string): {
  items: PlanItem[];
  exact: PlanItem[] | null;
  /** How many numbers the index keeps as literals; null when the text is
   * not a plan that parses. */
  exactNumbers: number | null;
} {
  const none = { items: [], exact: null, exactNumbers: null };
  if (!mayBePlan(text)) return none;
  let raw: unknown, read: ReturnType<typeof parseArchitectureJson>;
  try {
    read = readArchitectureJson(text);
    // Without exact numbers the two readings are one value: parsed and
    // checked once.
    raw = read.exactNumbers
      ? JSON.parse(text.replace(/^\uFEFF/, ""))
      : read.value;
  } catch {
    return none;
  }
  const plan = planSchema.safeParse(raw);
  if (!plan.success) return none;
  if (!read.exactNumbers)
    return { items: plan.data.items, exact: null, exactNumbers: 0 };
  const exact = planSchema.safeParse(read.value);
  if (!exact.success) return none;
  return {
    items: plan.data.items,
    exact: exact.data.items,
    exactNumbers: read.exactNumbers,
  };
}
