// SPDX-License-Identifier: MIT
/**
 * A call of what a function holds in a local or a parameter (`f(x)` where
 * `f` was passed in, or is a closure written there). Its link leads to its
 * binding, so to the function it stands in, as a value read of one does; it
 * is no call of that function. So it has a kind of its own: whatever asks
 * for `calls` does not meet it, and only a list of callees shows it, as what
 * `data.through` says it goes through.
 */
export const LOCAL_CALLS = "local-calls";

/** What is said of a link's `unwrittenMethod`, which leads to the type. */
export const unwrittenText =
  "in no code that was read: a macro, a build script or a file that was not read has it";
