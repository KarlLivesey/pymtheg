// SPDX-License-Identifier: MIT
import { chromium, firefox, webkit } from "@playwright/test";
import type {
  Browser,
  BrowserType,
  LaunchOptions,
  Page,
} from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";

// Browser journeys are scripts for scripts/gui-check.mjs, which bounds each
// one and stops what it leaves behind. Picked up by `node --test` (whose
// default pattern takes every file under test/), a journey that waits has
// nothing to stop it, and its browser stays open with it.
if (process.env.NODE_TEST_CONTEXT)
  throw Error(
    "Browser journeys run through `node scripts/gui-check.mjs`, not `node --test`.",
  );

/** Resolve the browser belonging to the pinned Playwright version. No download or launch. */
export function browserExecutable(
  engine = process.env.PYM_TEST_ENGINE ?? "chromium",
): string {
  const types: Record<string, BrowserType | undefined> = {
    chromium,
    firefox,
    webkit,
  };
  if (!types[engine]) throw Error("Choose chromium, firefox or webkit.");
  const override = process.env["PYM_" + engine.toUpperCase()];
  const path = override || types[engine]!.executablePath();
  if (!existsSync(path))
    throw Error(
      "The " +
        engine +
        " browser for the pinned Playwright version is missing. " +
        "Run node node_modules/playwright/cli.js install " +
        engine +
        ", or set PYM_" +
        engine.toUpperCase() +
        " to an explicit executable. " +
        "PLAYWRIGHT_BROWSERS_PATH selects a nondefault installation directory.",
    );
  return path;
}

const guarded = new Set<number>();
/** This process's children that lead their own process group (Linux /proc). */
function childGroupLeaders() {
  const task = `/proc/${process.pid}/task`;
  if (!existsSync(task)) return [];
  const children = readdirSync(task).flatMap((tid) => {
    try {
      return readFileSync(`${task}/${tid}/children`, "utf8")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map(Number);
    } catch {
      return [];
    }
  });
  return children.filter((pid) => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // Fields after "(comm) ": state, ppid, pgrp.
      return (
        Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]) === pid
      );
    } catch {
      return false;
    }
  });
}

/**
 * Playwright starts a browser as the leader of its own process group and
 * kills that group only from its exit and signal handlers. A browser that
 * cannot react when its test process dies (stopped, hung or crashing) then
 * outlives a SIGKILLed test process under pid 1, with its helpers. Playwright
 * does not expose a launched browser's pid, so the new group-leading child is
 * taken from /proc. One watchdog per browser, outside the test's process
 * group, waits for the test process to go and then kills the browser's group;
 * once the browser has exited by itself it just ends.
 */
// The watchdog, run by Node rather than a shell: `kill -- -group` is not
// portable (dash, the usual /bin/sh, rejects it), process.kill(-group) is.
const watchdog = `
const [test, group] = process.argv.slice(1).map(Number);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
setInterval(() => {
  if (!alive(group)) process.exit(0);
  if (alive(test)) return;
  try {
    process.kill(-group, "SIGKILL");
  } catch {}
  process.exit(0);
}, 1000);
`;
export function guardBrowser(browser: Browser): Browser {
  for (const pid of childGroupLeaders()) {
    if (guarded.has(pid)) continue;
    guarded.add(pid);
    spawn(
      process.execPath,
      ["-e", watchdog, String(process.pid), String(pid)],
      { detached: true, stdio: "ignore" },
    ).unref();
  }
  return browser;
}

/** A browser type whose launched browsers cannot outlive the test process. */
export function browserType(
  engine = process.env.PYM_TEST_ENGINE ?? "chromium",
) {
  const types: Record<string, BrowserType | undefined> = {
    chromium,
    firefox,
    webkit,
  };
  const type = types[engine];
  if (!type) throw Error("Choose chromium, firefox or webkit.");
  return {
    launch: async (options?: LaunchOptions) =>
      guardBrowser(await type.launch(options)),
  };
}

/** Test-profile settings only. Keep Firefox inside the shared process/thread budget. */
export function browserLaunchOptions(
  engine = process.env.PYM_TEST_ENGINE ?? "chromium",
) {
  return {
    headless: true,
    executablePath: browserExecutable(engine),
    ...(engine === "firefox"
      ? {
          firefoxUserPrefs: {
            "dom.ipc.processCount": 1,
            "dom.ipc.processCount.webIsolated": 1,
            "dom.ipc.processPrelaunch.enabled": false,
            "gfx.webrender.software": true,
            "gfx.webrender.multithreading": false,
          },
        }
      : {}),
  };
}

/** Gives the page another size and waits until it is drawn in it: what the
 * page arranges itself, such as the header of a phone, follows a frame after
 * the styles. */
export async function resize(
  page: Page,
  size: { width: number; height: number },
) {
  await page.setViewportSize(size);
  await page.evaluate(
    () =>
      new Promise((drawn) =>
        requestAnimationFrame(() => requestAnimationFrame(drawn)),
      ),
  );
}
