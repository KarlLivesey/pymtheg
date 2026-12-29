// SPDX-License-Identifier: MIT
// Diagnostics only: this entire controller must run inside pc-tools headless.
import { chromium, firefox, webkit } from "@playwright/test";
import type { Page, Request } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFileSync, renameSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { syncBuiltinESMExports } from "node:module";
import threads from "node:worker_threads";
import { isBrowserJourney } from "../scripts/test/files.ts";
const file = process.argv[2];
if (!file || !isBrowserJourney(file))
  throw Error("Choose a repository browser journey.");
// What a journey chooses for the look of Studio, and any trust answer, is its
// own: not the next journey's, nor that of whoever runs it.
process.env.PYMTHEG_CONFIG_HOME ??= mkdtempSync(join(tmpdir(), "pym-config-"));
const root = process.env.PYM_BROWSER_EVIDENCE_DIR;
// Each worker's thread has the name of its file: gui-check.mjs tells which one
// is left in a journey that does not end.
threads.Worker = class extends threads.Worker {
  constructor(of: string | URL, options?: threads.WorkerOptions) {
    super(of, { name: basename(String(of)).slice(0, 15), ...options });
  }
};
syncBuiltinESMExports();
interface PageState {
  url: string;
  closed: boolean;
  crashed: boolean;
  lastDOM: unknown;
  capture?: () => Promise<void>;
}
interface JourneyRecord {
  file: string;
  engine: string;
  started: string;
  events: { at: string; kind: string; detail: unknown }[];
  pages: PageState[];
  pendingRequests: unknown[];
  maximumControllerEventLoopDelayMs: number;
  deadlineSignal?: boolean;
  failure?: string;
  finished?: string;
}
const record: JourneyRecord = {
  file,
  engine: process.env.PYM_TEST_ENGINE ?? "chromium",
  started: new Date().toISOString(),
  events: [],
  pages: [],
  pendingRequests: [],
  maximumControllerEventLoopDelayMs: 0,
};
const pending = new Map<
  Request,
  { method: string; url: string; started: string }
>();
function flush() {
  if (!root) return;
  record.pendingRequests = [...pending.values()];
  mkdirSync(root, { recursive: true });
  const target = join(root, basename(file!) + ".diagnostics.json");
  writeFileSync(
    target + ".tmp",
    // Studio's address carries its session token.
    JSON.stringify(record, null, 2).replace(/#token=[0-9a-f]+/g, "#token=…"),
  );
  renameSync(target + ".tmp", target);
}
function event(kind: string, detail: unknown) {
  record.events.push({ at: new Date().toISOString(), kind, detail });
  record.events = record.events.slice(-200);
  flush();
}
// Studio has no embedded frames. Keep the same WCAG rules while avoiding axe's
// auxiliary blank-page finishRun path in headless WebKit. Never omit a frame.
const analyzeAccessibility = AxeBuilder.prototype.analyze;
AxeBuilder.prototype.analyze = async function (this: AxeBuilder) {
  if (record.engine === "webkit") {
    // The builder keeps its page in a field private to its types.
    const { page } = this as unknown as { page: Page };
    if (page.frames().length !== 1)
      throw Error(
        "WebKit same-page accessibility audit requires exactly one frame; no frame was excluded.",
      );
    this.setLegacyMode(true);
    event("axe-same-page", {
      frames: 1,
      reason:
        "Headless WebKit auxiliary-page creation stalls; same-page rules retained.",
    });
  }
  return analyzeAccessibility.call(this);
};
const pages = new Map<Page, PageState>();
function watchPage(page: Page) {
  const state: PageState = {
    url: page.url(),
    closed: false,
    crashed: false,
    lastDOM: null,
  };
  pages.set(page, state);
  record.pages.push(state);
  let capturing = false;
  const capture = async () => {
    if (capturing || page.isClosed()) return;
    capturing = true;
    try {
      state.lastDOM = await page.evaluate(() => ({
        at: new Date().toISOString(),
        title: document.title,
        active: document.activeElement?.outerHTML.slice(0, 2000),
        status: document.querySelector(".statusbar")?.textContent,
        window: [innerWidth, innerHeight],
        // Whatever is scrolled: a wait for a place says nothing else.
        scrolled: [...document.querySelectorAll("*")]
          .filter((part) => part.scrollTop)
          .map(
            (part) =>
              `${part.localName}.${part.classList[0] ?? ""}: ${Math.round(part.scrollTop)} of ${part.scrollHeight - part.clientHeight}`,
          ),
        html: document.documentElement.outerHTML.slice(0, 50000),
      }));
      state.url = page.url();
      flush();
    } catch (error) {
      event("diagnostic-read", String(error));
    } finally {
      capturing = false;
    }
  };
  state.capture = capture;
  page.on("domcontentloaded", () => {
    event("domcontentloaded", page.url());
    void capture();
  });
  page.on("crash", () => {
    state.crashed = true;
    event("crash", page.url());
  });
  page.on("close", () => {
    state.closed = true;
    event("page-closed", state.url);
  });
  page.on("pageerror", (error) => event("pageerror", String(error)));
  page.on("console", (message) =>
    event("console:" + message.type(), message.text().slice(0, 2000)),
  );
  // Taking a page's last route away loses requests that are just being asked:
  // the browser never sends them and never says so (49 of 1,360, none of 3,840
  // where a route stayed). Once a journey has a route, this one stays.
  const route = page.route.bind(page);
  let isKept = false;
  page.route = async (...args) => {
    if (!isKept) {
      isKept = true;
      await route("https://kept.invalid/", (kept) => kept.abort());
    }
    return route(...args);
  };
  page.on("request", (request) => {
    if (pending.size < 1000)
      pending.set(request, {
        method: request.method(),
        url: request.url(),
        started: new Date().toISOString(),
      });
  });
  page.on("requestfinished", (request) => {
    pending.delete(request);
  });
  page.on("requestfailed", (request) => {
    pending.delete(request);
    event("requestfailed", { url: request.url(), failure: request.failure() });
  });
  page.on("response", (response) => {
    if (response.status() >= 400)
      event("http-error", { url: response.url(), status: response.status() });
  });
}
for (const type of [chromium, firefox, webkit]) {
  const launch = type.launch.bind(type);
  type.launch = async (...args) => {
    if (type.name() === "webkit") {
      args[0] = {
        ...args[0],
        env: {
          ...process.env,
          ...args[0]?.env,
          LP_NUM_THREADS: "1",
          OMP_NUM_THREADS: "1",
        },
      };
    }
    event("launch", type.name());
    const browser = await launch(...args);
    if (type.name() === "webkit") {
      const close = browser.close.bind(browser);
      browser.close = async (...options) => {
        event("browser-close-requested", "webkit");
        for (const context of browser.contexts()) await context.close();
        event("contexts-closed", "webkit");
        await close(...options);
        event("browser-close-complete", "webkit");
      };
    }
    browser.on("disconnected", () =>
      event("browser-disconnected", type.name()),
    );
    const create = browser.newContext.bind(browser);
    browser.newContext = async (...options) => {
      const context = await create(...options);
      context.on("page", watchPage);
      return context;
    };
    return browser;
  };
}
let last = performance.now(),
  ticks = 0;
const timer = setInterval(() => {
  const now = performance.now();
  record.maximumControllerEventLoopDelayMs = Math.max(
    record.maximumControllerEventLoopDelayMs,
    now - last - 1000,
  );
  last = now;
  if (++ticks % 5 === 0) for (const page of record.pages) void page.capture!();
  flush();
}, 1000);
timer.unref();
const terminate = () => {
  record.deadlineSignal = true;
  event(
    "SIGTERM",
    "Last cached DOM and pending requests retained; helper owns cleanup.",
  );
};
process.on("SIGTERM", terminate);
flush();
try {
  await import(pathToFileURL(resolve(file)).href);
} catch (error) {
  record.failure = String(error);
  throw error;
} finally {
  clearInterval(timer);
  process.removeListener("SIGTERM", terminate);
  record.finished = new Date().toISOString();
  flush();
}
