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
