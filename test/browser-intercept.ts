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
  url: string | RegExp,
  handle: (route: Route) => unknown,
) {
  let isOn = false;
  await page.route(url, async (route) => {
    if (!isOn) return route.fallback();
    await handle(route);
  });
  return {
    on: () => {
      isOn = true;
    },
    off: () => {
      isOn = false;
    },
  };
}
