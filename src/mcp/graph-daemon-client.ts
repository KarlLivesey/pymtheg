// SPDX-License-Identifier: MIT
/**
 * A long-lived process's side of the shared auto-sync daemon
 * (graph-daemon.ts): it connects, starting the daemon when none answers,
 * and reads the tree and the sync state from it. A daemon running other
 * code, or one that cannot be reached, is not used: the caller then runs
 * auto-sync itself (graph-sync.ts). A daemon of an older release (after an
 * upgrade), or one serving a root since deleted and made again at the same
 * path, is asked to retire: it stops its sync as it does when its last
 * client leaves, closes the connection, and the client starts its own.
 */
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import type { AutoSyncStatus } from "../graph/auto-sync.js";
import type {
  InventorySnapshot,
  InventorySource,
} from "../graph/live-inventory.js";
import { installedCodeVersion } from "./graph-jobs.js";

/** The daemon's socket for a project root: short enough for any root. */
export function daemonSocketPath(root: string): string {
  const name = `pymtheg-graph-${createHash("sha256").update(root).digest("hex").slice(0, 20)}`;
  if (process.platform === "win32") return `\\\\.\\pipe\\${name}`;
  return join(process.env.XDG_RUNTIME_DIR || tmpdir(), `${name}.sock`);
}

export interface DaemonHello {
  pymthegGraphDaemon: 1;
  code: string;
  pid: number;
  /** It retires when a client of a newer release asks. */
  retire?: 1;
  /** The identity of the root it serves (`rootIdentity`). */
  root?: string;
}

/**
 * A project root's identity: its device and inode. A folder deleted and made
 * again at the same path is another root, which a process that served the
 * old one (its working directory now gone) must not serve. Undefined when
 * the root cannot be read.
 */
export function rootIdentity(root: string): string | undefined {
  try {
    const info = statSync(root);
    return `${info.dev}:${info.ino}`;
  } catch {
    return undefined;
  }
}
export type DaemonRequest =
  | { id: number; op: "status" }
  | { id: number; op: "snapshot"; since?: number }
  // An explicit index holds the daemon's syncs while it runs (holdAutoSync);
  // closing the connection releases its holds too.
  | { id: number; op: "hold" }
  | { id: number; op: "release" }
  // A client's sync left the Rust route pending (rust-upgrade.ts).
  | { id: number; op: "upgrade"; explicit: boolean }
  | { id: number; op: "retire" };

export interface DaemonClient {
  readonly root: string;
  readonly socket: Socket;
  readonly waiting: Map<number, (reply: Record<string, unknown>) => void>;
  next: number;
  /** The last snapshot read, kept until the daemon notices a change. */
  snapshot: InventorySnapshot | undefined;
  closed: boolean;
}

type Distribute<T> = T extends unknown ? Omit<T, "id"> : never;

/**
 * Connects to the project's daemon, starting it if none answers (unless
 * `start` is false); undefined when no daemon running this code can be
 * reached.
 */
export async function connectDaemon(
  root: string,
  { start = true }: { start?: boolean } = {},
): Promise<DaemonClient | undefined> {
  const path = daemonSocketPath(root);
  let started = !start;
  // The daemon binds its socket once its watch and lease are set up: a new
  // one is waited for by trying again, a bounded number of times.
  for (let attempt = 0; attempt < 100; attempt++) {
    const connected = await open(path);
    if (connected) {
      const client = await greet(root, connected);
      // An older daemon has stopped and closed: start this release's.
      if (client === "retired") continue;
      if (client) return client;
      connected.destroy();
      return undefined;
    }
    if (!start) return undefined;
    if (!started) {
      started = true;
      try {
        spawn(
          process.execPath,
          [
            fileURLToPath(new URL("../cli/main.js", import.meta.url)),
            "graph-daemon",
            root,
          ],
          { detached: true, stdio: "ignore", env: process.env },
        ).unref();
      } catch {
        return undefined;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
}

/** Leaves the daemon; settles once the daemon has closed the connection,
 * which it does after it has stopped when this was its last client and it
 * does not linger (graph-daemon.ts). */
export function closeDaemonClient(client: DaemonClient): Promise<void> {
  client.closed = true;
  const socket = client.socket;
  if (socket.closed) return Promise.resolve();
  return new Promise((resolve) => {
    socket.once("close", () => resolve());
    socket.end();
  });
}

/** The tree as the daemon's live inventory holds it. */
export const daemonSource = (client: DaemonClient): InventorySource => ({
  capture: async () => {
    const reply = await ask(client, {
      op: "snapshot",
      ...(client.snapshot ? { since: client.snapshot.notices } : {}),
    });
    if (!reply.unchanged) client.snapshot = reply.snapshot as InventorySnapshot;
    if (!client.snapshot) throw Error("The graph daemon sent no inventory");
    return client.snapshot;
  },
  notices: () => client.snapshot?.notices ?? 0,
  // As the daemon reports it now (its notices reach this client only with
  // a snapshot): watching, with nothing pending or syncing.
  settled: async () => {
    const status = await daemonStatus(client).catch(() => undefined);
    return status?.mode === "watching" && !status.pending;
  },
});

/** Holds the daemon's syncs (see DaemonRequest); resolves once none is
 * writing, with the release. */
export async function holdDaemonSync(
  client: DaemonClient,
): Promise<() => Promise<void>> {
  await ask(client, { op: "hold" });
  return async () => {
    if (!client.closed) await ask(client, { op: "release" }).catch(() => {});
  };
}

/** Holds the project's running daemon's syncs, if a daemon of this code
 * answers (none is started); the release closes the connection. */
export async function holdRunningDaemon(
  root: string,
): Promise<() => Promise<void>> {
  const client = await connectDaemon(root, { start: false });
  if (!client) return () => Promise.resolve();
  try {
    await holdDaemonSync(client);
  } catch {
    // The daemon went away: nothing to hold.
  }
  return () => closeDaemonClient(client);
}

/** Has the daemon run the Rust route; false when it cannot be asked. */
export async function upgradeByDaemon(
  client: DaemonClient,
  explicit: boolean,
): Promise<boolean> {
  try {
    return (await ask(client, { op: "upgrade", explicit })).taken === true;
  } catch {
    return false;
  }
}

export async function daemonStatus(
  client: DaemonClient,
): Promise<AutoSyncStatus> {
  return (await ask(client, { op: "status" })).status as AutoSyncStatus;
}

function open(path: string): Promise<Socket | undefined> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    socket.once("connect", () => resolve(socket));
    socket.once("error", () => resolve(undefined));
  });
}

/** The release a code version names (`installedCodeVersion`), as numbers. */
function release(code: string): number[] {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\0|$)/.exec(code);
  return match ? match.slice(1).map(Number) : [];
}

/** Whether code version `a` is a later release than `b`. */
export function laterRelease(a: string, b: string): boolean {
  const [x, y] = [release(a), release(b)];
  if (x.length !== 3 || y.length !== 3) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

/** Reads the daemon's first line; a client only for a daemon of this code.
 * "retired" when it was an older release's daemon, asked to stop, that has
 * stopped writing to the project and closed the connection. */
function greet(
  root: string,
  socket: Socket,
): Promise<DaemonClient | "retired" | undefined> {
  socket.setEncoding("utf8");
  return new Promise((resolve) => {
    let buffered = "";
    let client: DaemonClient | undefined;
    let retiring = false;
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      for (
        let end = buffered.indexOf("\n");
        end >= 0;
        end = buffered.indexOf("\n")
      ) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        // Retiring: only the close is awaited.
        if (retiring) continue;
        if (!client) {
          let hello: DaemonHello | undefined;
          try {
            hello = JSON.parse(line) as DaemonHello;
          } catch {
            // Not a daemon of ours.
          }
          const code = installedCodeVersion();
          // An older release's daemon, or one that serves a root since
          // deleted and made again at this path, is asked to retire.
          if (
            hello?.pymthegGraphDaemon === 1 &&
            hello.retire === 1 &&
            (laterRelease(code, hello.code) ||
              (hello.root !== undefined && hello.root !== rootIdentity(root)))
          ) {
            retiring = true;
            socket.write(JSON.stringify({ id: 0, op: "retire" }) + "\n");
            return;
          }
          if (hello?.pymthegGraphDaemon !== 1 || hello.code !== code) {
            resolve(undefined);
            return;
          }
          client = {
            root,
            socket,
            waiting: new Map(),
            next: 0,
            snapshot: undefined,
            closed: false,
          };
          resolve(client);
          continue;
        }
        let reply: Record<string, unknown>;
        try {
          reply = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const id = reply.id as number;
        client.waiting.get(id)?.(reply);
        client.waiting.delete(id);
      }
    });
    const end = () => {
      if (!client) resolve(retiring ? "retired" : undefined);
      else {
        client.closed = true;
        for (const settle of client.waiting.values())
          settle({ error: "The graph daemon closed the connection" });
        client.waiting.clear();
      }
    };
    socket.on("close", end);
    socket.on("error", end);
  });
}

async function ask(
  client: DaemonClient,
  request: Distribute<DaemonRequest>,
): Promise<Record<string, unknown>> {
  if (client.closed) throw Error("The graph daemon is not connected");
  const id = client.next++;
  const reply = await new Promise<Record<string, unknown>>((resolve) => {
    client.waiting.set(id, resolve);
    client.socket.write(JSON.stringify({ ...request, id }) + "\n");
  });
  if (typeof reply.error === "string") throw Error(reply.error);
  return reply;
}
