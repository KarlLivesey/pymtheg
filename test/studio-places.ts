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
export const editText = (page: Page, action: string) => act(page, action);
/** How the open design is edited. */
export async function editAs(page: Page, mode: "Text" | "Steps") {
  await press(page, "button", mode);
}
/** Opens the list of all that a check found, beside the text or in its place: it
 * stays until one closes it. The text alone has each fault at its line. */
export const openFindings = (page: Page) => openView(page, "Findings");
/** What is seen of the open design, where the window has room for one side. */
export async function showSide(page: Page, side: "Results" | "Text" | "Steps") {
  if (side === "Results") return openFindings(page);
  await page
    .getByRole("group", { name: "What is seen of the design" })
    .getByRole("button", { name: side, exact: true })
    .click();
}
/** It, in the open sheet. */
export const actionOf = (page: Page, action: string | RegExp) =>
  page
    .getByRole("dialog", { name: "More" })
    .getByRole("button", { name: action, exact: true });
/** One of the actions of the open design. */
export async function act(page: Page, action: string) {
  await press(page, "button", "More");
  await actionOf(page, action).press("Enter");
}
/** The list of the designs, where it is behind the name of the open one. */
export async function openDesignList(page: Page) {
  await page
    .getByRole("heading", { name: /^Design editor: / })
    .getByRole("button")
    .press("Enter");
}
/** What the behaviour of the chosen entry is asked. */
export const askBehaviour = (
  page: Page,
  question:
    | "Try it with inputs"
    | "Go through every state"
    | "Look for a state with no way on"
    | "Try it at random"
    | "Scenario…",
) => act(page, question);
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
export const showResults = (steps: Locator) => openFindings(steps.page());
/** What of a flow, an operation or a rule stands folded under its line. */
export async function changeOf(steps: Locator, name: string) {
  const one = steps.getByRole("article", { name, exact: true });
  const isFlow = await one.evaluate((e) => e.classList.contains("is-flow"));
  if (!isFlow) await openStep(one, name);
  await one.getByText("Change its inputs, output and rules").click();
  return one;
}
/** What one asks of the plan's list, over it: a phone has it in a menu. */
export const planQuestion = (
  page: Page,
  name: "All records" | "Next to build" | "Needs attention" | "Built",
) =>
  page
    .getByRole("group", { name: "Which records" })
    .getByRole("button", { name, exact: true });
/** The button of the filters of the plan's list, also where it is a sign. */
export const planFilter = (page: Page) =>
  page.getByRole("button", { name: /^Filter(, \d+ chosen)?$/ });
/** The field that finds in the list that is open, of records or documents. */
export const findHere = (page: Page) =>
  page.getByRole("textbox", {
    name: /^Find in the (plan|documents)$/,
  });
/** A line of what needs attention in the plan, each cause once. */
export const causeOf = (page: Page, words: string | RegExp) =>
  page
    .getByRole("navigation", { name: "What needs attention" })
    .getByRole("button")
    .filter({ hasText: words });
/** A part of what was checked, by its heading. */
export const checkedPart = (page: Page, heading: string | RegExp) =>
  page
    .locator(".checked")
    .getByRole("region", { name: heading, exact: typeof heading === "string" });

/** One of the views of what a check found. */
export async function openView(
  page: Page,
  view:
    | "Findings"
    | "How it comes to that"
    | "How much work"
    | "What was checked"
    | "Structure"
    | "Start the code"
    | "History"
    | "Compare",
) {
  // Two open from the sentence, on a phone behind one word; with a panel in the
  // place of the text they are with the others.
  const isOfText =
    (view === "How much work" || view === "What was checked") &&
    !(await page.locator('.work-area[data-side="results"]').isVisible());
  if (!isOfText) return act(page, view);
  const more = page.getByRole("button", { name: /^More about it/ }),
    itself = page.getByRole("button", { name: view, exact: true });
  await expect(more.or(itself).first()).toBeVisible();
  if (await more.isVisible()) {
    await more.click();
    await press(page, "menuitem", view);
  } else if ((await itself.getAttribute("aria-pressed")) !== "true")
    await itself.click();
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
