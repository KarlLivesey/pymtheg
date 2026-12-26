// SPDX-License-Identifier: MIT
/** Whether a file is test code, from its path alone, by the rules of its
 * language's own tools: `go test`'s `_test.go`, Cargo's `tests` folder, and
 * the names `node --test` looks for with the two that runners add to them
 * (`.spec.`, `__tests__`). Tests elsewhere are told as other code. */
export function isTestPath(path: string): boolean {
  if (path.endsWith(".go")) return path.endsWith("_test.go");
  if (path.endsWith(".rs")) return /(^|\/)tests\//.test(path);
  return (
    /(^|\/)(test|__tests__)\//.test(path) ||
    /(^|\/)test(-[^/]*)?\.[cm]?[jt]sx?$/.test(path) ||
    /[._-](test|spec)\.[cm]?[jt]sx?$/.test(path)
  );
}
