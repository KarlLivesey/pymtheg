// probe-worker.mjs OUT_DIR EVERY_SECONDS SAMPLE_SECONDS BUILD ROOT LIMIT_SECONDS
// Runs probe.mjs in a worker_threads Worker with default options, as the
// production CLI runs graph analysis (src/cli/graph-runner.ts: no
// resourceLimits, so the default worker stack and heap). Every EVERY_SECONDS
// the main thread takes a CPU profile of the worker for SAMPLE_SECONDS
// through the inspector's NodeWorker domain, writes it to OUT_DIR and prints
// its summary. The worker keeps running while it is sampled.
import { Session } from "node:inspector/promises";
import { writeFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { summarize } from "./summarize-profile.mjs";
const [out, every, sampleSeconds, ...probeArgs] = process.argv.slice(2);
const started = Date.now();
const session = new Session();
session.connect();
let workerSession;
const replies = new Map();
let nextId = 0;
session.on("NodeWorker.attachedToWorker", ({ params }) => {
  workerSession = params.sessionId;
});
session.on("NodeWorker.receivedMessageFromWorker", ({ params }) => {
  const message = JSON.parse(params.message);
  if (message.id && replies.has(message.id)) {
    replies.get(message.id)(message);
    replies.delete(message.id);
  }
});
const inWorker = (method, extra = {}) =>
  new Promise((resolve) => {
    const id = ++nextId;
    replies.set(id, resolve);
    void session.post("NodeWorker.sendMessageToWorker", {
      sessionId: workerSession,
      message: JSON.stringify({ id, method, params: extra }),
    });
  });
await session.post("NodeWorker.enable", { waitForDebuggerOnStart: false });
const worker = new Worker(new URL("./probe.mjs", import.meta.url), {
  argv: probeArgs,
});
let sampling = false;
let count = 0;
const sample = async () => {
  if (!workerSession || sampling) return;
  sampling = true;
  const at = Math.round((Date.now() - started) / 1000);
  await inWorker("Profiler.enable");
  await inWorker("Profiler.setSamplingInterval", { interval: 10000 });
  await inWorker("Profiler.start");
  await new Promise((resolve) => setTimeout(resolve, Number(sampleSeconds) * 1000));
  const reply = await inWorker("Profiler.stop");
  const profile = reply.result?.profile;
  if (profile) {
    const file = `${out}/sample-${++count}-t${at}.cpuprofile`;
    writeFileSync(file, JSON.stringify(profile));
    console.log(`=== sample ${count} at t=${at}s (${sampleSeconds}s) ${file}`);
    console.log(summarize(profile));
  } else console.log(`=== sample at t=${at}s failed`, JSON.stringify(reply).slice(0, 300));
  sampling = false;
};
const timer = setInterval(() => void sample(), Number(every) * 1000);
worker.on("error", (error) => console.log("worker error", error?.stack ?? String(error)));
worker.on("exit", (code) => {
  clearInterval(timer);
  console.log(JSON.stringify({ event: "worker-exit", code, t: (Date.now() - started) / 1000 }));
  process.exit(0);
});
