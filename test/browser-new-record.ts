// SPDX-License-Identifier: MIT
// A new record as one adds it to say more of it: its title in the line of the
// plan, then its own page, and from there the form for what the page cannot
// change yet.
import type { Page } from "@playwright/test";

export async function addAndGoOn(page: Page, title: string) {
  await page.getByRole("button", { name: "New record", exact: true }).click();
  await page.getByLabel("What it is called").fill(title);
  await page.getByRole("button", { name: "Add and go on" }).click();
  // One writes on at once: what it is.
  const field = page.getByRole("textbox", { name: "what it is", exact: true });
  await field.waitFor();
  return field;
}
export async function newRecordInForm(page: Page, title: string) {
  await (await addAndGoOn(page, title)).press("Escape");
  await page
    .getByRole("button", { name: "Edit planning record", exact: true })
    .click();
  const form = page.getByRole("region", { name: "Planning record" });
  await form.waitFor();
  return form;
}
