// SPDX-License-Identifier: MIT
// The ways to Studio's places that take more than one press, for the
// browser journeys: where a thing moves to is then changed once, here.
import { expect, type Locator, type Page } from "@playwright/test";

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
/** What changed in the plan, from any view of it or of the documents. */
export async function openChanges(page: Page) {
  await press(page, "button", "More");
  await press(page, "menuitem", "History");
}
/** The plan as a save left it, by the address that the links to it have. */
export async function openVersion(page: Page, revision: string) {
  await openList(page);
  await page.evaluate((rev) => {
    location.hash = `#view=plan&show=list&rev=${rev}`;
  }, revision);
  await expect(page.locator(".past-band")).toBeVisible();
}
export async function openImport(page: Page) {
  await press(page, "link", "Documents");
  await press(page, "button", "Add documents");
}
/** The files to add replace what came before from this source. */
export async function renew(page: Page, source: string) {
  const form = page.getByRole("region", { name: "Add documents" });
  await form
    .locator("summary")
    .filter({ hasText: /^More$/ })
    .click();
  await form
    .getByLabel("They replace what came before from")
    .selectOption(source);
}
/** What a new design begins with, in the open form. */
export async function beginWith(page: Page, what: string) {
  await page.getByRole("radio", { name: new RegExp(`^${what}`) }).check();
}
/** What its file is called, where that is said. */
export async function callFile(page: Page, path: string) {
  await press(page, "button", "Call it something else");
  await page.getByLabel("Design file name").fill(path);
}
/** One of the actions on the text of a design. */
export async function editText(page: Page, action: string) {
  await press(page, "button", "Edit");
  await press(page, "menuitem", action);
}
/** How the open design is edited. */
export async function editAs(page: Page, mode: "Text" | "Steps") {
  await press(page, "button", mode);
}
/** What is seen of the open design, where the window has room for one side. */
export async function showSide(page: Page, side: "Results" | "Text" | "Steps") {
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
  return page
    .locator(`.finding-rows [data-code="${code}"]`)
    .filter({ visible: true })
    .first();
}
/** The steps of the open design. */
export const stepsOf = (page: Page) =>
  page.getByRole("region", { name: "Steps", exact: true });
/** They are those of the text as it is, and can be changed. */
export const stepsAreRead = (steps: Locator) =>
  expect(steps.locator(".step-status")).toBeEmpty();
/** Opens a step, a rule or an operation by its words. */
export async function openStep(steps: Locator, words: string | RegExp) {
  const row = steps.locator(".step-row").filter({ hasText: words }).first();
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
}
/** The results stand beside the steps only when asked for. */
export async function showResults(steps: Locator) {
  const show = steps.getByRole("button", { name: "Show the results" });
  const results = steps
    .page()
    .getByRole("button", { name: "Close the results" });
  await expect(show.or(results)).toBeVisible();
  if (await show.isVisible()) await show.click();
}
/** What of a flow, an operation or a rule stands folded under its line. */
export async function changeOf(steps: Locator, name: string) {
  const one = steps.getByRole("article", { name, exact: true });
  const isFlow = await one.evaluate((e) => e.classList.contains("is-flow"));
  if (!isFlow) await openStep(one, name);
  await one.getByText("Change its inputs, output and rules").click();
  return one;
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
