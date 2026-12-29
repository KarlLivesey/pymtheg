// SPDX-License-Identifier: MIT
// The ways to Studio's places that take more than one press, for the
// browser journeys: where a thing moves to is then changed once, here.
import type { Page } from "@playwright/test";

const press = (
  page: Page,
  role: "link" | "button" | "menuitem" | "menuitemradio",
  name: string,
) => page.getByRole(role, { name, exact: true }).click();

export async function openMap(page: Page) {
  await press(page, "link", "Plan");
  await press(page, "button", "Map");
}
/** The list of the plan, from any place. */
export async function openList(page: Page) {
  await press(page, "link", "Plan");
  await press(page, "button", "List");
}
/** The stored revisions, from any view of the plan or the documents. */
export async function openHistory(page: Page) {
  await press(page, "button", "More");
  await press(page, "menuitem", "History");
}
export async function openImport(page: Page) {
  await press(page, "link", "Documents");
  await press(page, "button", "More");
  await press(page, "menuitem", "Import documents");
}
/** One of the actions on the text of a design. */
export async function editText(page: Page, action: string) {
  await press(page, "button", "Edit");
  await press(page, "menuitem", action);
}
/** How the open design is edited. */
export async function editAs(page: Page, mode: "Text" | "Blocks") {
  await press(page, "button", mode);
}
/** What is seen of the open design, where the window has room for one side. */
export async function showSide(
  page: Page,
  side: "Results" | "Text" | "Blocks",
) {
  await page
    .getByRole("group", { name: "What is seen of the design" })
    .getByRole("button", { name: side, exact: true })
    .click();
}
/** One of the actions of a phone's sheet. */
export async function act(page: Page, action: string) {
  await press(page, "button", "More");
  await page
    .getByRole("dialog", { name: "More" })
    .getByRole("button", { name: action, exact: true })
    .press("Enter");
}
/** The list of the designs, where it is behind the name of the open one. */
export async function openDesignList(page: Page) {
  await page
    .getByRole("heading", { name: /^Design editor: / })
    .getByRole("button")
    .press("Enter");
}
/** What the behaviour of the chosen entry is asked, beside the likeliest. */
export async function askBehaviour(
  page: Page,
  question: "Simulate" | "Scenario…" | "Verify" | "Check for deadlocks",
) {
  await press(page, "button", "More to ask of its behaviour");
  await press(page, "menuitem", question);
}
/** The rows of the findings of one rule: its code is said only in an open one. */
export function finding(page: Page, code: string) {
  return page.locator(`.finding-rows [data-code="${code}"]`);
}
/** One of the views of a run by the menu of them all. */
export async function openView(
  page: Page,
  view: "Structure" | "Start the code" | "History" | "Compare",
) {
  await page.getByRole("button", { name: /^All results/ }).click();
  await press(page, "menuitemradio", view);
}
export async function openSetup(page: Page) {
  await press(page, "button", "Settings");
  await press(page, "button", "Project setup");
}
/** Notices share one line; the others are behind a button that counts them. */
export async function allNotices(page: Page) {
  await page.getByRole("button", { name: /^\d+ more$/ }).click();
}
/** One of the actions on the document that is open. */
export async function ofDocument(page: Page, action: string) {
  await press(page, "button", "More for this document");
  await press(page, "menuitem", action);
}
