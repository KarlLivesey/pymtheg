// SPDX-License-Identifier: MIT
/** A thrown or emitted value as an Error, for rejecting a promise with it. */
export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
/** Keep validation locations and guidance, never dump validator internals. */
export function errorMessage(error: unknown): string {
  let message = (
    error instanceof Error ? error.message : String(error)
  ).replace(/^Error:\s*/, "");
  try {
    // A ZodError's message is its issues as JSON (zod itself is not loaded
    // here: the CLI's commands load this file at their start).
    const issues: unknown = JSON.parse(message);
    if (Array.isArray(issues) && issues.length && issues.every(isIssue))
      return validation(issues);
  } catch {
    /* ordinary error text */
  }
  if (
    /^(Unexpected (end|token|non-whitespace).*JSON|[^:]*JSON.*position)/i.test(
      message,
    )
  )
    return "Stored data is not valid JSON. Re-export a healthy version before importing.";
  let imported = false;
  message = message.replace(/Nothing was imported\.\s*(?:Error:\s*)?/g, () => {
    if (imported) return "";
    imported = true;
    return "Nothing was imported. ";
  });
  return message.trim();
}
interface Issue {
  path: readonly unknown[];
  message: string;
}
function isIssue(value: unknown): value is Issue {
  return (
    typeof value === "object" &&
    value !== null &&
    "path" in value &&
    Array.isArray(value.path) &&
    "message" in value &&
    typeof value.message === "string"
  );
}
function validation(issues: readonly Issue[]) {
  return (
    "Invalid data: " +
    issues
      .slice(0, 4)
      .map((i) => `${i.path.map(String).join(".") || "request"}: ${i.message}`)
      .join("; ") +
    (issues.length > 4
      ? `; ${issues.length - 4} more validation issues. Fix these fields and preview again.`
      : "")
  );
}
