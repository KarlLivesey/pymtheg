// SPDX-License-Identifier: MIT
// A new record as one adds it to say more of it: its title in the line of the
// plan, then its own page. The form is met only by a draft that came back.
import type { Page } from "@playwright/test";
import type { StudioService } from "../dist/studio/service.js";
import type { PlanItem } from "../dist/architecture/schema.js";
import { architectureHead } from "../dist/architecture/access.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as studio from "../dist/studio/service.js";

export async function addAndGoOn(page: Page, title: string) {
  await page
    .getByRole("button", { name: /^(New record|Write the first record)$/ })
    // Both are there once a plan has documents and no record.
    .first()
    .click();
  await page.getByLabel("What it is called").fill(title);
  await page.getByRole("button", { name: "Add and go on" }).click();
  // One writes on at once: what it is.
  const field = page.getByRole("textbox", { name: "what it is", exact: true });
  await field.waitFor();
  return field;
}
/** Says something of the open record that is not said there yet. */
export async function sayOf(
  page: Page,
  invitation: string,
  label: string,
  words: string,
) {
  await page.getByRole("button", { name: invitation, exact: true }).click();
  await page.getByLabel(label, { exact: true }).fill(words);
  await page.keyboard.press("Enter");
  await page
    .locator(".architecture-detail")
    .getByRole("button", { name: `Change ${label}`, exact: true })
    .waitFor();
}
/** Opens a record in the form as one meets it there: by a draft of this tab
 * that came back. Without an ID it is a new one. */
export async function draftInForm(
  page: Page,
  service: StudioService,
  id: string,
  change: Partial<PlanItem> = {},
) {
  // The tab names itself as its page starts: a draft of before that is not its.
  const named = await page.waitForFunction(() =>
    sessionStorage.getItem("pymtheg.draftTab"),
  );
  const tab = (await named.jsonValue()) ?? undefined,
    head = (await architectureHead(service.architecture)) ?? "",
    { version } = await studio.architectureDraft(service, tab);
  const known =
    id &&
    (await queries.architectureRecord(
      service.architecture,
      head,
      `plan:${id}`,
    ));
  await studio.saveArchitectureDraft(
    service,
    version,
    {
      kind: "plan",
      baseRevision: head,
      item: {
        ...(known ? (known.data as PlanItem) : newPlanItem("")),
        ...change,
      },
      ...(known && {
        target: { document: known.entity.document, originalId: id },
      }),
    },
    tab,
  );
  await page.reload();
  // Back leads to the record under the form: it is open before the press.
  if (known && page.url().includes(`record=plan:${id}`))
    await page.locator(".architecture-detail h2").first().waitFor();
  await page
    .getByRole("button", { name: "Go on with it", exact: true })
    .click();
  const form = page.getByRole("region", { name: "Planning record" });
  await form.waitFor();
  return form;
}
/** Opens what adds a connection on the page of a record, and looks for these
 * words. */
export async function connectWith(page: Page, words: string, how?: string) {
  await page.getByRole("button", { name: "Add to this record" }).click();
  await page.getByRole("menuitem", { name: "What it needs" }).click();
  const adding = page.getByRole("region", {
    name: "What it is connected with",
  });
  if (how) await adding.getByLabel("How it is connected").selectOption(how);
  await adding.getByRole("textbox").fill(words);
  return adding;
}
