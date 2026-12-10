// SPDX-License-Identifier: MIT
import {
  graphSyncStatus,
  holdGraphSync,
  startGraphSync,
  stopGraphSync,
} from "../mcp/graph-sync.js";
import { findWorkspace } from "../project/workspace.js";
import {
  emptyOutputRegistry,
  type OutputRegistry,
} from "../contracts/registry.js";
import { createServer, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { resolve, extname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { json } from "../shared/identity.js";
import { StudioService, StudioError } from "./service.js";
import { sendError, type StudioRoute } from "./server-http.js";
import { designRoutes } from "./server-design.js";
import { authoringRoutes } from "./server-authoring.js";
import { implementationRoutes } from "./server-implementation.js";
import { planVersionRoutes } from "./server-plan-versions.js";
import { architectureReadRoutes } from "./server-architecture-read.js";
import { architectureWriteRoutes } from "./server-architecture-write.js";
import { projectRoutes } from "./server-project.js";
import { codeGraphRoutes } from "./server-code-graph.js";
import {
  closeCodeIndex,
  codeIndex,
  codeIndexRoutes,
} from "./server-code-index.js";
import { closeCodeGraph, codeGraphJobs } from "./code-graph-jobs.js";
import * as studio from "./service.js";
import { forgetKeptAnswers } from "../architecture/plan-status-memo.js";
import { vouchForReads } from "../architecture/design-vouch.js";
import { shareReadCheck } from "../architecture/design-sync.js";
import {
  type DesignLoad,
  dropDesignLoad,
  forkDesignLoad,
  runDesignLoad,
} from "./design-load-process.js";
import {
  holdPlanning,
  stopPlanningWatch,
  watchPlanning,
} from "./planning-watch.js";
import { stopCodeWatch, watchCode } from "./code-watch.js";
import {
  startDesignWatch,
  stopDesignWatch,
  watchDesign,
  type DesignOutcome,
  type DesignWatch,
} from "./design-watch.js";
/** The design watch's word for reads (design-vouch.ts): its count of
 * notices and its folders' identities while it watches, is starting or
 * loading nothing, has handled every notice and its last load was not
 * refused; else null. */
const designWord = (design: DesignWatch) =>
  !design.closed &&
  design.watch &&
  !design.watch.closed &&
  !design.starting &&
  !design.loading &&
  design.noticed === design.handled &&
  design.outcome !== "refused"
    ? { notices: design.noticed, folders: design.watch.identities }
    : null;

/** The design watch's notices and folders while it watches, a load of its
 * own under way or not (design-vouch.ts `unchangedSince`). */
const designSeen = (design: DesignWatch) =>
  !design.closed && design.watch && !design.watch.closed && !design.starting
    ? { notices: design.noticed, folders: design.watch.identities }
    : null;

export async function startStudio(options: {
  path: string;
  port?: number;
  assets?: string;
  outputRegistry?: OutputRegistry;
  /** Keep the code graph current as files change (the CLI's default). */
  autoSync?: boolean;
  /** The start-up design load's process, started by the caller before
   * Studio's modules loaded (the CLI); one is started here otherwise. */
  designLoad?: DesignLoad;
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
  const input = await realpath(options.path);
  const root =
    (await findWorkspace(input))?.root ??
    ((await stat(input)).isDirectory() ? input : resolve(input, ".."));
  const service = studio.createStudioService(
      root,
      (await stat(input)).isFile() ? relative(root, input) : null,
      options.outputRegistry ?? emptyOutputRegistry(),
    ),
    token = randomBytes(32).toString("hex"),
    assets =
      options.assets ??
      fileURLToPath(new URL("../../dist-web/", import.meta.url));
  await studio.initializeRecovery(service);
  const codeGraph = codeGraphJobs(root);
  // Auto-sync: a failure to start it leaves the graph as the last index left it.
  const sync = options.autoSync
    ? await startGraphSync(root).catch(() => undefined)
    : undefined;
  const index = codeIndex(root);
  const routes = [
    designRoutes,
    implementationRoutes,
    planVersionRoutes(() => graphSyncStatus(sync)),
    architectureReadRoutes,
    architectureWriteRoutes,
    projectRoutes(root),
    authoringRoutes,
    codeGraphRoutes(codeGraph, () => graphSyncStatus(sync)),
    codeIndexRoutes(
      index,
      () => graphSyncStatus(sync),
      () => holdGraphSync(sync),
    ),
  ];
  const streams = new Set<ServerResponse>();
  // The design folder's watch, once started (below).
  const designWatched: {
    watch?: DesignWatch;
    withdraw?: () => void;
    /** The design load started with Studio, settled. */
    load?: Promise<void>;
  } = {};
  // Set once Studio starts closing: nothing more is read or announced.
  let closing = false;
  // A planning store change by any process tells open screens the head
  // revision, so they refresh records, versions and code links; from the
  // design folder's watch, with what its load found (`designFiles`).
  const announcePlanning = async (
    extra: { designFiles?: DesignOutcome } = {},
  ) => {
    if (closing) return;
    const revision = await studio.architectureHead(service).catch(() => null);
    const line =
      JSON.stringify({ kind: "planning", revision, ...extra }) + "\n";
    for (const stream of streams) if (!stream.destroyed) stream.write(line);
  };
  const planning = watchPlanning(root, async () => {
    if (closing) return;
    // The first design write makes the design folder: it is watched before
    // the change is announced, so an edit made after is noticed.
    if (designWatched.watch) await startDesignWatch(designWatched.watch);
    return announcePlanning();
  });
  // A new code index revision (auto-sync, or any index) tells open screens
  // to read code-link states and graph views again.
  const code = watchCode(root, (revision) => {
    const line = JSON.stringify({ kind: "code", revision }) + "\n";
    for (const stream of streams) if (!stream.destroyed) stream.write(line);
  });
  let origin = "";
  const server = createServer((req, res) => {
    // A request that may write holds the planning watcher's interval looks
    // while it runs and answers only after any planning change it made has
    // been announced: one announcement per write, before its answer, so a
    // screen that reads after the answer has already been told of it.
    const settle = req.method === "GET" ? null : holdPlanning(planning);
    if (settle) res.once("close", () => void settle());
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
        void announced().then(() => res.end(json(value)));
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
        if (req.method === "GET" && url.pathname === "/api/events") {
          res.writeHead(200, { "Content-Type": "application/x-ndjson" });
          res.write(json({ kind: "connected" }).replace(/\n/g, "") + "\n");
          streams.add(res);
          const unsubscribe = studio.subscribe(service, (event) => {
            if (!res.destroyed)
              res.write(
                JSON.stringify(event, (_, v: unknown) =>
                  typeof v === "bigint" ? String(v) : v,
                ) + "\n",
              );
          });
          req.on("close", () => {
            streams.delete(res);
            unsubscribe();
          });
          return;
        }
        const route: StudioRoute = { req, res, url, service, send };
        for (const handle of routes) if (await handle(route)) return;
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
          } as Record<string, string>
        )[extname(path)] ?? "application/octet-stream",
      );
      res.end(content);
    })().catch((error) => announced().then(() => sendError(res, error)));
  });
  /** Ends what startup made: on close, and on a startup that fails. */
  const release = async () => {
    closing = true;
    designWatched.withdraw?.();
    if (designWatched.watch) await stopDesignWatch(designWatched.watch);
    // Stopping the watch stops the start-up load's wait for the lock.
    await designWatched.load;
    stopPlanningWatch(planning);
    stopCodeWatch(code);
    await studio.close(service);
    await forgetKeptAnswers(service.root);
    if (sync) await stopGraphSync(sync);
    await closeCodeGraph(codeGraph);
    await closeCodeIndex(index);
    for (const stream of streams) stream.end();
    server.closeAllConnections();
  };
  const stopServer = () =>
    new Promise<void>((yes, no) => server.close((e) => (e ? no(e) : yes())));
  let design: DesignWatch, designLoaded: Promise<void>;
  const designLoad = options.designLoad ?? forkDesignLoad();
  try {
    // Clients are served only once both watchers hold the state they
    // compare with, so a change made after any read a client can make is
    // announced.
    await Promise.all([planning.ready, code.ready]);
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
    // An edit to the design files outside Studio is loaded and announced
    // as a planning change (design-watch.ts). Watched once the server
    // listens, before anyone has its address.
    design = await watchDesign(root, planning, (designFiles) =>
      announcePlanning({ designFiles }),
    );
    designWatched.watch = design;
    // Reads in this process take the watch's word that the folder has not
    // changed, while it can give one (design-vouch.ts).
    designWatched.withdraw = vouchForReads(
      root,
      () => designWord(design),
      () => designSeen(design),
    );
    // The design is loaded now, by the check the first read would make, so
    // the first screen does not wait for all of it: a read arriving while
    // it runs shares it (design-sync.ts). It runs in a process of its own
    // (design-load-process.ts), so the page and every other request are
    // answered meanwhile. What it finished with is that read's; one that
    // did not finish leaves the read to check on its own. Start-up does not
    // wait. Like Studio's own writes, it holds the planning watch's looks:
    // the child's commits are announced once, when it ends, not each by a
    // look that would make this process load again meanwhile. Closing does
    // not wait for that look (it may queue behind one waiting for the
    // design lock), and a look once closing announces nothing.
    const stopLoad = design.abort.signal,
      settle = holdPlanning(planning);
    designLoaded = shareReadCheck(
      root,
      () => runDesignLoad(designLoad, root, stopLoad),
      stopLoad,
    )
      .then(
        () => undefined,
        () => undefined,
      )
      // A child that shared another's check instead was never told.
      .finally(() => dropDesignLoad(designLoad));
    designWatched.load = designLoaded;
    void designLoaded.then(settle);
  } catch (error) {
    // A port in use, say: nothing startup made is left running.
    dropDesignLoad(designLoad);
    await release();
    if (server.listening) await stopServer();
    throw error;
  }
  return {
    url: origin + "/#token=" + token,
    token,
    service,
    design,
    designLoaded,
    close: async () => {
      await release();
      await stopServer();
    },
  };
}
