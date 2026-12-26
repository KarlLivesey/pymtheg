// SPDX-License-Identifier: MIT
/**
 * Auto-sync's shared engine: one detached process per project root that
 * watches the tree, keeps the live inventory and syncs the index in a warm
 * worker (graph-sync.ts), for every MCP server and Studio on that project.
 * Agents start and stop their MCP servers often; the daemon's index session
 * (a TypeScript program, Rust setup) outlives them, so a sync after a
 * restart is as warm as the one before it.
 *
 * - The first client that finds no daemon starts one detached (its own
 *   process group, no stdio), so closing one client never stops the others'.
 * - Clients talk to it over a local socket named after the project root
 *   (`daemonSocketPath`), one JSON line per message. The daemon's first line
 *   names its code version; a client running other code does not use it.
 * - Binding the socket elects the daemon: a second one finds it taken and
 *   exits. A socket file no process listens on is removed and bound again.
 * - It counts connected clients and exits `lingerMs` after the last leaves
 *   (or after starting, if none connects), releasing its lease. A command
 *   that only holds the syncs while it writes is no client. A Rust run the
 *   daemon has started is finished first, for the next session; if the time
 *   is over by then, it exits at once. One that does not linger ends its run
 *   with its last client.
 * - After an upgrade, a client of a newer release asks it to retire: it
 *   stops as above at once and closes every connection; that client then
 *   starts the new release's daemon. Its own clients go on without one.
 * - It serves the root it started on (`rootIdentity`): when the folder is
 *   deleted and made again at its path, it retires as above at its next
 *   request or sync, and a new client of the new folder asks it to.
 * - A client leaves by ending its side of the socket and waits for the
 *   daemon to close it: at once while the daemon stays, or, when it was the
 *   last and the daemon does not linger, once the daemon has stopped writing
 *   to the project. Closing a client then leaves nothing writing there.
 */
import { unlinkSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import {
  autoSyncStatus,
  holdAutoSync,
  noticedSoFar,
  watchedSource,
} from "../graph/auto-sync.js";
import { installedCodeVersion } from "../graph/installed-code.js";
import { startProjectSync, stopProjectSync } from "./graph-sync.js";
import {
  daemonSocketPath,
  rootIdentity,
  type DaemonHello,
  type DaemonRequest,
} from "../graph/daemon-client.js";

const firstClientMs = 30_000;

/** How long the daemon outlives its last client (back-to-back sessions). */
export const daemonLingerMs = () =>
  Number(process.env.PYMTHEG_GRAPH_DAEMON_LINGER_MS ?? 300_000);

/** Runs the daemon for `root` until it has had no client for `lingerMs`. */
export async function runGraphDaemon(root: string): Promise<void> {
  const path = daemonSocketPath(root);
  const lingerMs = daemonLingerMs();
  const identity = rootIdentity(root);
  // The root deleted and made again at its path: retire (see shutdown).
  const sync = await startProjectSync(root, () => shutdown());
  if (!sync) return;
  const clients = new Set<Socket>();
  /** Those among them that only hold the syncs: a `graph index` at work, the
   * daemon's own included. Nobody waits for the daemon there. */
  const commands = new Set<Socket>();
  const inUse = () => clients.size > commands.size;
  /** Each client's holds on the syncs, released when it closes. */
  const holds = new Map<Socket, (() => void)[]>();
  const releaseAll = (socket: Socket) => {
    for (const release of holds.get(socket) ?? []) release();
    holds.delete(socket);
  };
  /** Those that have asked something. */
  const known = new WeakSet<Socket>();
  /** Clients that left and wait for the daemon to stop. */
  const leaving = new Set<Socket>();
  let linger: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  let done!: () => void;
  const finished = new Promise<void>((resolve) => (done = resolve));
  // Stops writing first; only then are the clients' sockets closed, so a
  // closed socket tells a client the daemon has finished with the project.
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    if (linger) clearTimeout(linger);
    server.close();
    void stopProjectSync(sync).finally(() => {
      if (process.platform !== "win32")
        try {
          unlinkSync(path);
        } catch {
          // Another daemon's socket now, or already gone.
        }
      for (const client of [...clients, ...leaving]) client.destroy();
      done();
    });
  };
  // The client that started it is still connecting: it waits at least
  // `firstClientMs` for one.
  let connected = false;
  let lastLeft = performance.now();
  const idle = () => {
    if (stopping) return;
    if (linger) clearTimeout(linger);
    linger = undefined;
    if (inUse()) return;
    const until =
      lastLeft + (connected ? lingerMs : Math.max(lingerMs, firstClientMs));
    linger = setTimeout(
      () => {
        const { upgrade } = sync.jobs;
        if (lingerMs > 0 && upgrade.child) void upgrade.exited.then(idle);
        else shutdown();
      },
      Math.max(0, until - performance.now()),
    );
  };
  /** Whether it was a client, not a command, that has just left. */
  const leave = (socket: Socket) => {
    releaseAll(socket);
    if (!clients.delete(socket) || commands.delete(socket)) return false;
    connected = true;
    lastLeft = performance.now();
    return true;
  };
  const hello: DaemonHello = {
    pymthegGraphDaemon: 1,
    code: installedCodeVersion(),
    pid: process.pid,
    retire: 1,
    ...(identity === undefined ? {} : { root: identity }),
  };
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    clients.add(socket);
    // A new client keeps the daemon: those leaving need not wait for it.
    for (const left of leaving) left.end();
    leaving.clear();
    idle();
    socket.setEncoding("utf8");
    socket.write(JSON.stringify(hello) + "\n");
    let buffered = "";
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      for (
        let end = buffered.indexOf("\n");
        end >= 0;
        end = buffered.indexOf("\n")
      ) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        void answer(line, socket).then((reply) => {
          if (!socket.destroyed) socket.write(JSON.stringify(reply) + "\n");
        });
      }
    });
    socket.on("end", () => {
      if (leave(socket) && !inUse() && lingerMs <= 0) leaving.add(socket);
      else socket.end();
      idle();
    });
    socket.on("close", () => {
      leave(socket);
      leaving.delete(socket);
      idle();
    });
    socket.on("error", () => socket.destroy());
  });
  async function answer(line: string, socket: Socket): Promise<unknown> {
    let request: DaemonRequest;
    try {
      request = JSON.parse(line) as DaemonRequest;
    } catch {
      return { error: "Malformed request" };
    }
    // What it asks first says which it is.
    if (!known.has(socket) && request.op === "hold") {
      commands.add(socket);
      idle();
    }
    known.add(socket);
    // A replaced root is not served: no answer comes from the old one.
    if (rootIdentity(root) !== identity) {
      shutdown();
      return {
        id: request.id,
        error:
          "The project folder was deleted and made again: this graph daemon has retired",
      };
    }
    try {
      if (request.op === "status") {
        // An edit made before the request was sent shows as pending.
        await (request.shown
          ? new Promise(setImmediate)
          : noticedSoFar(sync!.autoSync));
        return { id: request.id, status: autoSyncStatus(sync!.autoSync) };
      }
      if (request.op === "hold") {
        const release = await holdAutoSync(sync!.autoSync);
        // The client left while it waited: nothing holds.
        if (socket.destroyed || !clients.has(socket)) release();
        else holds.set(socket, [...(holds.get(socket) ?? []), release]);
        return { id: request.id, held: true };
      }
      if (request.op === "retire") {
        shutdown();
        return { id: request.id, retiring: true };
      }
      if (request.op === "release") {
        holds.get(socket)?.pop()?.();
        return { id: request.id, released: true };
      }
      if (request.op === "snapshot") {
        if (!watchedSource(sync!.autoSync))
          return { id: request.id, error: "The project is not watched" };
        const { source } = sync!.autoSync;
        if (request.since === source.notices())
          await noticedSoFar(sync!.autoSync);
        const notices = source.notices();
        if (request.since === notices && !sync!.autoSync.inventory.rewalk)
          return { id: request.id, notices, unchanged: true };
        const snapshot = await sync!.autoSync.source.capture(
          new AbortController().signal,
        );
        return { id: request.id, notices: snapshot.notices, snapshot };
      }
      return { id: (request as { id?: number }).id, error: "Unknown request" };
    } catch (error) {
      return {
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  if (!(await bind(server, path))) {
    // Another daemon serves this project.
    await stopProjectSync(sync);
    return;
  }
  idle();
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  await finished;
}

/** Listens on `path`; false when a live daemon already does. */
async function bind(
  server: ReturnType<typeof createServer>,
  path: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const error = await new Promise<NodeJS.ErrnoException | undefined>(
      (resolve) => {
        server.once("error", resolve);
        server.listen(path, () => {
          server.removeListener("error", resolve);
          resolve(undefined);
        });
      },
    );
    if (!error) return true;
    if (error.code !== "EADDRINUSE" || process.platform === "win32")
      return false;
    if (await answering(path)) return false;
    try {
      unlinkSync(path);
    } catch {
      // Removed by another candidate: try to bind again.
    }
  }
  return false;
}

/** Whether a process listens on `path`. */
function answering(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}
