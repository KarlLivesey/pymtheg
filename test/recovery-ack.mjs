// SPDX-License-Identifier: MIT
import { expect } from "@playwright/test";
import * as studio from "../dist/studio/service.js";
/** The server has acknowledged these exact fields; status text may belong to a prior payload. */
export async function waitForRecovery(app, select, expected) {
  await expect
    .poll(() => select(studio.readRecovery(app.service)), { timeout: 0 })
    .toEqual(expected);
}
