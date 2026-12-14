// SPDX-License-Identifier: MIT
export interface FlowScope {
  inputs?: Record<string, unknown[]>;
  results?: Record<string, unknown[]>;
  maxStates?: number;
}

export function flowStateLimit(scope: FlowScope) {
  return scope.maxStates ?? 5000;
}

/** Check the shape of a scope. The flow engine decodes each value against its type. */
export function parseFlowScope(rawScope: unknown): FlowScope | string {
  if (
    typeof rawScope !== "object" ||
    rawScope === null ||
    Array.isArray(rawScope)
  )
    return "Flow scope must be an object";
  const scope = rawScope as FlowScope;
  for (const key of Object.keys(scope))
    if (!["inputs", "results", "maxStates"].includes(key))
      return `Unknown flow scope setting ${key}`;
  for (const key of ["inputs", "results"] as const) {
    const value = scope[key];
    if (
      value !== undefined &&
      (typeof value !== "object" ||
        value === null ||
        Array.isArray(value) ||
        !Object.values(value).every(Array.isArray))
    )
      return `${key} must map names to arrays of finite values`;
  }
  if (
    scope.maxStates !== undefined &&
    (!Number.isSafeInteger(scope.maxStates) ||
      scope.maxStates < 1 ||
      scope.maxStates > 100000)
  )
    return "maxStates must be 1..100000";
  return scope;
}
