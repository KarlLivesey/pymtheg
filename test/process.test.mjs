// SPDX-License-Identifier: MIT
import { processState } from "./process-safety.ts";
import { controlledClock as manualClock } from "./controlled-clock.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "./until.ts";
import { guardGroup } from "../dist/backends/process-guard.js";
import { runProcess as productionRunProcess } from "../dist/backends/process.js";
import { atomicWrite } from "../dist/reporting/publish.js";
const opts = { cwd: process.cwd(), timeoutMs: 2000 };
/** The production runner on a controlled clock unless the test gives one. */
const runProcess = (command, args, options) =>
  productionRunProcess(command, args, {
    ...options,
    clock: options.clock ?? manualClock(),
  });
test("process distinguishes success, crash, spawn failure and nonzero result", async () => {
  assert.equal(
    (await runProcess(process.execPath, ["-e", 'console.log("ok")'], opts))
      .code,
    0,
  );
  assert.equal(
    (await runProcess(process.execPath, ["-e", "process.exit(12)"], opts)).code,
    12,
  );
  assert.equal(
    (await runProcess("/missing/pym-checker", [], opts)).kind,
    "spawn_failed",
  );
  const crash = await runProcess(
    process.execPath,
    ["-e", 'process.kill(process.pid,"SIGKILL")'],
    opts,
  );
  assert.equal(crash.signal, "SIGKILL");
  assert.equal(crash.kind, "exited");
});
test("timeout and cancellation terminate group, including retained pipes and child", async () => {
  // Both processes ignore TERM, so completion requires the controlled KILL.
  const leaf = `process.on('SIGTERM',()=>{});process.send('READY');setInterval(()=>{},1000);`;
  const script = `process.on('SIGTERM',()=>{});const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(leaf)}],{stdio:['ignore','inherit','inherit','ipc']});c.once('message',()=>console.log(c.pid));setInterval(()=>{},1000);`;
  const clock = manualClock();
  let ready = "";
  let triggered = false;
  const p = await runProcess(process.execPath, ["-e", script], {
    ...opts,
    clock,
    onStdout(text) {
      ready += text;
      if (!triggered && ready.includes("\n")) {
        triggered = true;
        assert.equal(clock.fireNext(), opts.timeoutMs);
        assert.equal(clock.fireNext(), 100, "advance TERM grace explicitly");
      }
    },
  });
  assert.equal(p.kind, "timed_out");
  const pid = Number(p.stdout.trim());
  assert.ok(pid > 0);
  // The descendant is gone after the group SIGKILL.
  await processState(pid, ["Z"], true);
  const c = new AbortController();
  const cancelClock = manualClock();
  const running = runProcess(
    process.execPath,
    [
      "-e",
      'process.on("SIGTERM",()=>{});console.log("READY");setInterval(()=>{},1000)',
    ],
    {
      ...opts,
      clock: cancelClock,
      signal: c.signal,
      onStdout: () => {
        c.abort();
        assert.equal(cancelClock.fireNext(), opts.timeoutMs);
        assert.equal(cancelClock.fireNext(), 100);
      },
    },
  );
  assert.equal((await running).kind, "cancelled");
});
test("exiting leader cannot leave a child holding output pipes", async () => {
  const leaf = `process.on('SIGTERM',()=>{process.stdout.write('CHILD_EXITING\\n',()=>process.exit(0));});process.send('READY');setInterval(()=>{},1000);`;
  const leader = `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(leaf)}],{stdio:['ignore','inherit','inherit','ipc']});c.on('message',()=>{console.log('CHILD_READY');c.disconnect();c.unref();});`;
  const r = await runProcess(process.execPath, ["-e", leader], opts);
  assert.equal(r.kind, "exited");
  assert.match(r.stdout, /CHILD_READY/);
  assert.match(r.stdout, /CHILD_EXITING/);
  // Once the exit grace has ended (the descendant keeps the pipes open), the
  // leader's exit is the outcome: an abort or timeout after it changes
  // nothing. The test owns every deadline and orders them.
  const holder = `process.on('SIGTERM',()=>{});process.send('READY');setInterval(()=>{},1000);`;
  const exiting = `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(holder)}],{stdio:['ignore','inherit','inherit','ipc']});c.once('message',()=>{c.disconnect();c.unref();});`;
  for (const late of ["abort", "timeout"]) {
    const controller = new AbortController();
    const deadlines = [];
    const clock = {
      schedule(callback, milliseconds) {
        deadlines.push({ callback, milliseconds });
        if (milliseconds === 120)
          queueMicrotask(() => {
            callback();
            if (late === "abort") controller.abort();
            else deadlines.find((d) => d.milliseconds === 2000).callback();
          });
        return deadlines.length;
      },
      cancel() {},
    };
    const ended = await productionRunProcess(
      process.execPath,
      ["-e", exiting],
      {
        cwd: process.cwd(),
        clock,
        ...(late === "abort"
          ? { signal: controller.signal }
          : { timeoutMs: opts.timeoutMs }),
      },
    );
    assert.deepEqual([ended.kind, ended.code], ["exited", 0], late);
  }
  // A guarded tool and what it started end with a starter that is killed
  // hard: each holds a connection here for as long as it lives. The guard is
  // no shell's own: Debian's reads it as any other.
  const module = (name) =>
    JSON.stringify(
      new URL(`../dist/backends/${name}.js`, import.meta.url).href,
    );
  const run = `import { runProcess } from ${module("process")};
    await runProcess(process.execPath, ["-e", tool], { cwd: "/", guarded: true });`;
  const inDash = `import { spawn } from "node:child_process";
    import { guardGroup } from ${module("process-guard")};
    const child = spawn(process.execPath, ["-e", tool], { detached: true, stdio: "ignore" });
    guardGroup(child.pid, "/bin/dash");
    setInterval(() => {}, 1000);`;
  for (const start of existsSync("/bin/dash") ? [run, inDash] : [run]) {
    const sockets = [];
    const both = Promise.withResolvers();
    const server = createServer((socket) => {
      sockets.push(socket.on("error", () => {}).resume());
      if (sockets.length === 2) both.resolve();
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    const connect = `require('net').connect(${server.address().port},'127.0.0.1');`;
    const tool = `${connect}require('child_process').spawn(process.execPath,['-e',${JSON.stringify(connect)}],{stdio:'ignore'});`;
    const starter = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const tool = ${JSON.stringify(tool)};\n${start}`,
      ],
      { stdio: "ignore" },
    );
    await both.promise;
    starter.kill("SIGKILL");
    // A hang backstop, counted in polls: only a guard that does nothing comes
    // to it. The tools end with their connections then.
    let polls = 6_000;
    await until(() => sockets.every(({ closed }) => closed) || !polls--);
    for (const socket of sockets) socket.destroy();
    server.close();
    assert.ok(polls > 0, "the guard did not end the tool of a killed starter");
  }
  // One that is stopped does not hold the run whose tool has ended.
  const dir = await mkdtemp(join(tmpdir(), "pym-guard-"));
  const stopped = join(dir, "stopped");
  await writeFile(stopped, "#!/bin/sh\nkill -STOP $$\n", { mode: 0o755 });
  let gone = false;
  void guardGroup(process.pid, stopped)().then(() => (gone = true));
  let polls = 6_000;
  await until(() => gone || !polls--);
  assert.ok(gone, "a stopped guard held the run");
  await rm(dir, { recursive: true, force: true });
});

test("output limits are explicit failures", async () => {
  const p = await runProcess(
    process.execPath,
    ["-e", 'setInterval(()=>process.stdout.write("x".repeat(10000)),1)'],
    { ...opts, maxBytes: 1000 },
  );
  assert.equal(p.kind, "output_limit");
  assert.ok(p.stdout.length <= 1000);
});
test("atomic publication preserves previous file on cancellation/failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pym-publish-"));
  try {
    const dest = join(dir, "report.json");
    await atomicWrite(dest, "old");
    const c = new AbortController();
    c.abort();
    await assert.rejects(atomicWrite(dest, "new", c.signal));
    assert.equal(await readFile(dest, "utf8"), "old");
    await assert.rejects(atomicWrite(join(dir, "missing", "report"), "new"));
    assert.equal(await readFile(dest, "utf8"), "old");
    await atomicWrite(dest, "new");
    assert.equal(await readFile(dest, "utf8"), "new");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
