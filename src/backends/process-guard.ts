// SPDX-License-Identifier: MIT
/**
 * Ends a tool's process group when the process that started it is gone
 * without a chance to do so itself: killed hard, or crashed. A small shell
 * in a group of its own holds one end of a pipe; the system closes the other
 * end with its owner, however that ends. Node opens that end for this
 * process alone: nothing else it starts has it. After an orderly end the
 * shell is told so and touches nothing.
 *
 * The system can give a process's number to another one later. So the shell
 * notes when the group's first process began, and ends the group only while
 * that one is there.
 *
 * Not on Windows, which has neither process groups nor this shell: a tool
 * goes on there until it ends by itself.
 */
import { spawn } from "node:child_process";

/** When process $1 began, as the system writes it; nothing if it is gone. */
const BEGAN =
  process.platform === "linux"
    ? // Its name, in brackets, can hold anything; then the 20th field.
      `{ read -r line < "/proc/$1/stat"; } 2>/dev/null || return
  line=\${line##*) }; set -- $line; shift 19; echo "$1"`
    : `/bin/ps -o lstart= -p "$1"`;
const SCRIPT = `trap '' HUP INT TERM
began() { ${BEGAN}; }
first=$(began "$1")
read -r told
[ -z "$told" ] && [ "$first" ] && [ "$(began "$1")" = "$first" ] &&
  kill -KILL -- "-$1"`;

/** Watches the group `leader` leads; what it returns ends the watch, and is
 * called once the group has ended. */
export function guardGroup(leader: number): () => void {
  if (process.platform === "win32") return () => {};
  const guard = spawn("/bin/sh", ["-c", SCRIPT, "sh", String(leader)], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  // Without it the tool runs as it would have.
  guard.on("error", () => {});
  guard.stdin.on("error", () => {});
  guard.unref();
  (guard.stdin as { unref?: () => void }).unref?.();
  return () => void guard.stdin.end("ended\n");
}
