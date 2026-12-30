// SPDX-License-Identifier: MIT
import {
  graphSyncStatus,
  holdGraphSync,
  startGraphSync,
  stopGraphSync,
} from "../mcp/graph-sync.js";
import {
  emptyOutputRegistry,
  type OutputRegistry,
} from "../contracts/registry.js";
import { createServer, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { resolve, extname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { json } from "../shared/identity.js";
import { withoutRunBuffers, type StudioEvent } from "./protocol.js";
import { StudioService, StudioError } from "./service.js";
import {
  abortOnClose,
  cancelRequest,
  omitRunBuffers,
  sendError,
  type StudioRoute,
} from "./server-http.js";
import { designRoutes } from "./server-design.js";
import { authoringRoutes } from "./server-authoring.js";
import { implementationRoutes } from "./server-implementation.js";
import { planVersionRoutes } from "./server-plan-versions.js";
import { happenedRoute } from "./server-happened.js";
import { planChangesRoute } from "./server-plan-changes.js";
import { questionsRoute } from "./server-questions.js";
import { architectureReadRoutes } from "./server-architecture-read.js";
import { architectureWriteRoutes } from "./server-architecture-write.js";
import { projectRoutes } from "./server-project.js";
import { codeGraphRoutes } from "./server-code-graph.js";
import { agentsRoute } from "./server-agents.js";
import { searchRoutes } from "./server-search.js";
import {
  closeCodeIndex,
  codeIndex,
  codeIndexRoutes,
} from "./server-code-index.js";
import { closeCodeGraph, codeGraphJobs } from "./code-graph-jobs.js";
import * as studio from "./service.js";
import { forgetKeptAnswers } from "../architecture/plan-status-memo.js";
import {
  type DesignLoad,
  type DesignLoadStopped,
  forkDesignLoadOr,
} from "./design-load-process.js";
import { holdPlanning } from "./planning-watch.js";
import { markOf, pageFor, preferencesRoute } from "./preferences.js";
import { architectureHead, withReaderLeases } from "../architecture/access.js";
import { here, leave } from "./visit.js";
import { lastPlanRead } from "../architecture/design-last-plan.js";
import { lastPlanHeader, writeLastPlan } from "../shared/last-plan.js";
import { stopCodeWatch, watchCode } from "./code-watch.js";
import type { DesignOutcome, DesignWatch } from "./design-watch.js";
import { beginStudio, endStudioStart, type StudioStart } from "./start.js";
/** The longest closing waits for the answers to writes it cancelled. */
const answerLimitMs = 1_000;
function eventLine(event: StudioEvent) {
  return (
    JSON.stringify(event, (_, v: unknown) =>
      typeof v === "bigint" ? String(v) : v,
    ) + "\n"
  );
}

export async function startStudio(options: {
  path: string;
  port?: number;
  assets?: string;
  outputRegistry?: OutputRegistry;
  /** Keep the code graph current as files change (the CLI's default). */
  autoSync?: boolean;
  /** The start-up design load's process, started by the caller before
   * Studio's modules loaded (the CLI); one is started here otherwise. */
  designLoad?: DesignLoad | DesignLoadStopped;
  /** Studio's start on `path`, begun by the caller (the CLI) before
   * Studio's modules loaded (start.ts); it is begun here otherwise. Ended
   * when Studio closes or fails to start. */
  start?: StudioStart;
}): Promise<{
  url: string;
  token: string;
  service: StudioService;
  /** The design folder's watch (design-watch.ts), as its state says. */
  design: DesignWatch;
  /** Settles once the design load Studio starts with has ended. */
  designLoaded: Promise<void>;
  close: () => Promise<void>;
}> {
  const start =
    options.start ??
    (await beginStudio(options.path, options.designLoad ?? forkDesignLoadOr()));
  const { root, planning } = start;
  const service = studio.createStudioService(
      root,
      start.file,
      options.outputRegistry ?? emptyOutputRegistry(),
    ),
    token = randomBytes(32).toString("hex"),
    assets =
      options.assets ??
      fileURLToPath(new URL("../../dist-web/", import.meta.url));
  // Once: a folder that gets its ID while Studio runs (the plan's second save
  // gives one) is still the same project, and what was typed stays with it.
  const mark = markOf(root);
  const codeGraph = codeGraphJobs(root);
  // Auto-sync: a failure to start it leaves the graph as the last index left it.
  const sync = options.autoSync
    ? await startGraphSync(root).catch(() => undefined)
    : undefined;
  const index = codeIndex(root);
  const routes = [
    preferencesRoute,
    agentsRoute,
    designRoutes,
    implementationRoutes,
    planVersionRoutes(() => graphSyncStatus(sync)),
    happenedRoute,
    planChangesRoute,
    questionsRoute,
    architectureReadRoutes,
    architectureWriteRoutes,
    projectRoutes(root),
    authoringRoutes,
    codeGraphRoutes(codeGraph, () => graphSyncStatus(sync, { shown: true })),
    searchRoutes(
      codeGraph,
      () => graphSyncStatus(sync, { shown: true }),
      () => !!index.last && !index.last.exited,
    ),
    codeIndexRoutes(
      index,
      () => graphSyncStatus(sync, { shown: true }),
      () => holdGraphSync(sync),
    ),
  ];
  const streams = new Map<ServerResponse, boolean>();
  // Tabs use the checked snapshot, so they can skip the draft text on
  // every progress update. Encode each requested version once per event.
  function broadcast(event: StudioEvent) {
    let full: string | undefined;
    let compact: string | undefined;
    for (const [stream, omitBuffers] of streams) {
      if (stream.destroyed) continue;
      if (omitBuffers && event.kind === "run") {
        compact ??= eventLine({ ...event, run: withoutRunBuffers(event.run) });
        stream.write(compact);
      } else {
        full ??= eventLine(event);
        stream.write(full);
      }
    }
  }
  studio.subscribe(service, broadcast);
  // A planning store change by any process tells open screens the head
  // revision, so they refresh records, versions and code links (start.ts).
  start.announce = async (extra: { designFiles?: DesignOutcome } = {}) => {
    // Once closing, nothing more is read.
    if (start.closing) return;
    // Closing ends its wait for the design lock, which another process may
    // hold for long: closing waits for a load, and a load for this.
    const revision = await withReaderLeases(
      () => architectureHead(service.architecture),
      start.design.abort.signal,
    ).catch(() => null);
    if (start.closing) return;
    broadcast({ kind: "planning", revision, ...extra });
  };
  // A new code index revision (auto-sync, or any index) tells open screens
  // to read code-link states and graph views again.
  const code = watchCode(root, (state) => {
    broadcast({ kind: "code", ...state });
  });
  let origin = "";
  // Writes not answered yet. One that closing ends is answered with why
  // before its connection is closed.
  const writes = new Map<ServerResponse, Promise<void>>();
  const server = createServer((req, res) => {
    // A request that may write holds the planning watcher's interval looks
    // while it runs and answers only after any planning change it made has
    // been announced: one announcement per write, before its answer, so a
    // screen that reads after the answer has already been told of it.
    const settle = req.method === "GET" ? null : holdPlanning(planning);
    let answered = () => {};
    if (settle) {
      res.once("close", () => void settle());
      const answer = new Promise<void>((resolve) => (answered = resolve));
      res.once("finish", answered).once("close", answered);
      writes.set(res, answer);
      void answer.then(() => writes.delete(res));
    }
    const announced = () => settle?.() ?? Promise.resolve();
    void (async () => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
      );
      res.setHeader("Cache-Control", "no-store");
      if (req.headers.host !== new URL(origin).host)
        throw new StudioError(403, "Unexpected host");
      if (req.headers.origin && req.headers.origin !== origin)
        throw new StudioError(403, "Cross-origin request rejected");
      const url = new URL(req.url ?? "/", origin);
      const send = (value: unknown, status = 200): true => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        void announced().then(() => {
          res.end(json(value));
          answered();
        });
        return true;
      };
      if (url.pathname.startsWith("/api/")) {
        const auth = req.headers.authorization ?? "",
          expected = "Bearer " + token;
        if (
          auth.length !== expected.length ||
          !timingSafeEqual(Buffer.from(auth), Buffer.from(expected))
        )
          throw new StudioError(401, "Studio session token required");
        // Each answer, however it is sent, says whether it is of an older plan.
        const head = res.writeHead.bind(res) as (...a: unknown[]) => typeof res;
        res.writeHead = (...args: unknown[]) => {
          const last = lastPlanRead(service.root);
          if (last.count) res.setHeader(lastPlanHeader, writeLastPlan(last));
          return head(...args);
        };
        if (req.method === "GET" && url.pathname === "/api/events") {
          res.writeHead(200, { "Content-Type": "application/x-ndjson" });
          res.write(json({ kind: "connected" }).replace(/\n/g, "") + "\n");
          // An idle workspace still has a live connection. Keep each
          // line valid JSON for readers following the event stream.
          const heartbeat = setInterval(() => {
            if (!res.destroyed && !res.writableNeedDrain)
              res.write('{"kind":"heartbeat"}\n');
            here(service.root);
          }, 15000);
          here(service.root);
          streams.set(res, omitRunBuffers(req));
          req.on("close", () => {
            clearInterval(heartbeat);
            streams.delete(res);
            if (!streams.size) leave(service.root);
          });
          return;
        }
        const route: StudioRoute = { req, res, url, service, send };
        // The readers a route opens stay open until it has answered.
        const handled = await withReaderLeases(async () => {
          for (const handle of routes) if (await handle(route)) return true;
          return false;
        }, abortOnClose(res).signal);
        if (handled) return;
        throw new StudioError(404, "Unknown API route");
      }
      if (req.method !== "GET")
        throw new StudioError(405, "Method not allowed");
      // A missing, unreadable or malformed asset name is a plain 404: the
      // filesystem's own error would name the install path.
      let path: string, content: Buffer;
      try {
        const name =
          url.pathname === "/"
            ? "index.html"
            : decodeURIComponent(url.pathname).slice(1);
        path = await realpath(resolve(assets, name));
        if (relative(assets, path).startsWith(".."))
          throw new StudioError(403, "Asset outside public directory");
        content = await readFile(path);
      } catch (error) {
        if (error instanceof StudioError) throw error;
        throw new StudioError(404, "Not found");
      }
      res.setHeader(
        "Content-Type",
        (
          {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".svg": "image/svg+xml",
            ".woff2": "font/woff2",
          } as Record<string, string>
        )[extname(path)] ?? "application/octet-stream",
      );
      res.end(
        extname(path) === ".html"
          ? pageFor(await mark, String(content))
          : content,
      );
    })().catch((error) =>
      announced().then(() => {
        sendError(res, error);
        answered();
      }),
    );
  });
  // Whoever keeps a connection ends it first: this is longer than any client
  // keeps one. Were it Studio, one that was busy for that long would end it and
  // look afterwards, and the request that came meanwhile be lost with it. What
  // nobody uses any more goes all the same.
  server.keepAliveTimeout = 10 * 60_000;
  /** Ends what startup made: on close, and on a startup that fails. */
  const release = async () => {
    for (const res of writes.keys()) cancelRequest(res);
    await endStudioStart(start);
    stopCodeWatch(code);
    await studio.close(service);
    await forgetKeptAnswers(service.root);
    if (sync) await stopGraphSync(sync);
    await closeCodeGraph(codeGraph);
    await closeCodeIndex(index);
    // Not for ever: one still being sent to Studio, or whose work does not
    // end when it is cancelled, loses its connection.
    let limit: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(writes.values()),
      new Promise((resolve) => (limit = setTimeout(resolve, answerLimitMs))),
    ]);
    clearTimeout(limit);
    for (const stream of streams.keys()) stream.end();
    server.closeAllConnections();
  };
  const stopServer = () =>
    new Promise<void>((yes, no) => server.close((e) => (e ? no(e) : yes())));
  try {
    // Clients are served only once both watchers hold the state they
    // compare with, so a change made after any read a client can make is
    // announced. The planning watch's is held already (start.ts).
    await code.ready;
    await studio.initializeRecovery(service);
    await new Promise<void>((yes, no) => {
      server.once("error", no);
      server.listen(options.port ?? 0, "127.0.0.1", () => {
        server.removeListener("error", no);
        yes();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("Missing server address");
    origin = `http://127.0.0.1:${address.port}`;
  } catch (error) {
    // A port in use, say: nothing startup made is left running.
    await release();
    if (server.listening) await stopServer();
    throw error;
  }
  return {
    url: origin + "/#token=" + token,
    token,
    service,
    design: start.design,
    designLoaded: start.loaded,
    close: async () => {
      await release();
      await stopServer();
    },
  };
}
