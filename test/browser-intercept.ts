// SPDX-License-Identifier: MIT
import type { Page, Route } from "@playwright/test";

/**
 * Handle the first request to `url` and let the later ones through. The
 * intercept stays: Playwright's own `{ times: 1 }` is removed with its first
 * request, and one the page sends at that moment can be lost.
 */
export async function interceptFirst(
  page: Page,
  url: string | RegExp,
  handle: (route: Route) => unknown,
) {
  let taken = false;
  await page.route(url, async (route) => {
    if (taken) return route.fallback();
    taken = true;
    await handle(route);
  });
}

/**
 * A route for one step of a journey: it stands before the page loads, and a
 * switch turns it on. Set up right before the press that it is meant for, a
 * slow page can still send its request past it, and nothing tells of that.
 */
export async function switchedRoute(
  page: Page,
  url: Parameters<Page["route"]>[0],
  handle: (route: Route) => unknown,
) {
  let isOn = false,
    isOver = () => Promise.resolve(false);
  await page.route(url, async (route) => {
    if (!isOn || (await isOver())) return route.fallback();
    await handle(route);
  });
  return {
    on: () => {
      isOn = true;
      isOver = () => Promise.resolve(false);
    },
    off: () => {
      isOn = false;
    },
    /** From the moment that `over` says so. */
    offOnce: (over: () => Promise<boolean>) => {
      isOver = over;
    },
  };
}

/**
 * Presses "Try again", and only what is asked for after that press is answered
 * again. The page also reads again by itself: were the way open before, its own
 * read could take the button away, and the press would wait for ever.
 */
export async function tryAgain(
  page: Page,
  ways: readonly Awaited<ReturnType<typeof switchedRoute>>[],
  press: () => Promise<unknown>,
) {
  await page.evaluate(() => {
    const at = window as { hasTriedAgain?: boolean };
    at.hasTriedAgain = false;
    const pressed = ({ target }: Event) => {
      if (!(target as Element).closest("button")) return;
      at.hasTriedAgain = true;
      removeEventListener("click", pressed, true);
    };
    addEventListener("click", pressed, true);
  });
  const hasPressed = () =>
    page.evaluate(
      () => !!(window as { hasTriedAgain?: boolean }).hasTriedAgain,
    );
  for (const way of ways) way.offOnce(hasPressed);
  // A key can be too late for a button that goes as it comes.
  let presses = 0;
  do {
    await press();
    presses++;
  } while (!(await hasPressed()));
  if (presses > 1)
    console.log(`"Try again" was lost ${presses - 1} times before it landed.`);
  for (const way of ways) way.off();
}
