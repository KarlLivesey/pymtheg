// cdp-sample.mjs PORT SECONDS OUT
// Takes one CPU profile of a running Node process through its inspector
// (opened with SIGUSR1 on 127.0.0.1:PORT), for SECONDS, and writes it to
// OUT. The target keeps running. Also prints the top self-time functions.
import { writeFileSync } from "node:fs";
import { summarize } from "./summarize-profile.mjs";
const [port, seconds, out] = process.argv.slice(2);
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const socket = new WebSocket(targets[0].webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
let id = 0;
const pending = new Map();
socket.onmessage = (message) => {
  const data = JSON.parse(message.data);
  if (data.id && pending.has(data.id)) {
    pending.get(data.id)(data);
    pending.delete(data.id);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve) => {
    pending.set(++id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
await send("Profiler.enable");
await send("Profiler.setSamplingInterval", { interval: 10000 });
await send("Profiler.start");
await new Promise((resolve) => setTimeout(resolve, Number(seconds) * 1000));
const { result } = await send("Profiler.stop");
writeFileSync(out, JSON.stringify(result.profile));
console.log(summarize(result.profile));
socket.close();
process.exit(0);
