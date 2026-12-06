// C-50 review: preloaded into the real CLI (`node --import`). In the CLI's
// graph worker it stops the run at PYM_TEST_STOP_POINT until the
// coordinator has set the shared cancel flag (SIGINT), and says so on
// stderr first:
//   after-completion  right after the index's completion record is written
//   before-post       as the worker posts its result, after its last
//                     checkpoint (Sol review)
//   after-metadata    at the command's metadata read after the run's finish
//                     (contextInventory; the indexer's own report reads
//                     counts, before an earlier checkpoint), so only the
//                     checkpoint ahead of the completion write remains
//   after-claim       right after the run's claim commits (before its first
//                     rows), until the file PYM_TEST_STOP_GO exists; this
//                     point is not cancelled, the run then goes on
// With PYM_TEST_STOP_GO as well, the stop also waits, after the flag, until
// that file exists: the test sends further signals first, so they land
// while the command still runs.
// In the main thread, with PYM_TEST_SAY_SIGNAL, the CLI's own SIGINT and
// SIGTERM handlers say "signal handled N" on stderr after each signal they
// took: Linux merges a standard signal that is still pending, so a test
// sends the next only after the CLI took the one before (Opus review).
// In the main thread, with PYM_TEST_INPLACE_GO, a link command's in-place
// store read stops until that file exists (the test sends SIGINT first).
import { existsSync } from "node:fs";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { storeHooks } from "../../../dist/graph/index.js";

const proto = storeHooks;
const point = process.env.PYM_TEST_STOP_POINT;
if (!isMainThread && point && workerData?.request && workerData?.control) {
  const control = new Int32Array(workerData.control);
  const stop = () => {
    process.stderr.write(`stop point ${point}\n`);
    // [0] of the control memory is the cancel flag.
    while (Atomics.load(control, 0) === 0) Atomics.wait(control, 0, 0);
    const go = process.env.PYM_TEST_STOP_GO;
    if (go) {
      const pause = new Int32Array(new SharedArrayBuffer(4));
      while (!existsSync(go)) Atomics.wait(pause, 0, 0, 5);
    }
  };
  if (point === "after-claim") {
    const claimed = proto.claimCommitted;
    proto.claimCommitted = function (...args) {
      claimed(...args);
      process.stderr.write(`stop point ${point}\n`);
      const pause = new Int32Array(new SharedArrayBuffer(4));
      while (!existsSync(process.env.PYM_TEST_STOP_GO))
        Atomics.wait(pause, 0, 0, 5);
    };
  } else if (point === "before-post") {
    const postMessage = parentPort.postMessage.bind(parentPort);
    parentPort.postMessage = (message, ...rest) => {
      if (message?.kind === "result") stop();
      return postMessage(message, ...rest);
    };
  } else if (point === "after-completion") {
    const complete = proto.completeGraphCommandState;
    proto.completeGraphCommandState = function (...args) {
      const written = complete(...args);
      stop();
      return written;
    };
  } else if (point === "after-metadata") {
    let finished = false;
    const finish = proto.finishIndexRun;
    proto.finishIndexRun = function (...args) {
      finished = true;
      return finish(...args);
    };
    const inventory = proto.contextInventory;
    let stopped = false;
    proto.contextInventory = function (...args) {
      if (finished && !stopped) {
        stopped = true;
        stop();
      }
      return inventory(...args);
    };
  }
}
// In the main thread, with PYM_TEST_SAY_DRAIN: when the CLI begins to drain
// its output (the `pymtheg-drain` event its drain emits in its `finally`, once
// the command has finished), say so on stderr. The test signals, or closes
// its reader, on that line, so the signal lands in the drain.
const wrapped = new Map();
if (isMainThread && process.env.PYM_TEST_SAY_SIGNAL) {
  let handled = 0;
  const on = process.on.bind(process);
  process.on = (event, listener, ...rest) => {
    if (
      (event !== "SIGINT" && event !== "SIGTERM") ||
      typeof listener !== "function"
    )
      return on(event, listener, ...rest);
    let wrapper = wrapped.get(listener);
    if (!wrapper) {
      wrapper = (...args) => {
        const result = listener(...args);
        process.stderr.write(`signal handled ${++handled}\n`);
        return result;
      };
      wrapped.set(listener, wrapper);
    }
    return on(event, wrapper, ...rest);
  };
}
{
  const removeListener = process.removeListener.bind(process);
  process.removeListener = (event, listener, ...rest) => {
    // And, with PYM_TEST_SAY_DRAIN, when the CLI removes its signal
    // handlers (after the drain), so a CLI that removes them without
    // draining is seen at once.
    if (isMainThread && process.env.PYM_TEST_SAY_DRAIN && event === "SIGINT")
      process.stderr.write("handlers removed\n");
    return removeListener(event, wrapped.get(listener) ?? listener, ...rest);
  };
}
if (isMainThread && process.env.PYM_TEST_SAY_DRAIN) {
  // Said from the CLI's drain itself (third Sol review: it no longer
  // writes to a stream with nothing buffered).
  process.stdout.once("pymtheg-drain", () =>
    process.stderr.write("drain started\n"),
  );
}
// In the main thread, with PYM_TEST_STDERR_GATE: after its first stderr
// write, the CLI waits until that file exists (the test closes stderr
// first), so every later stderr write meets a closed pipe.
const gate = process.env.PYM_TEST_STDERR_GATE;
if (isMainThread && gate) {
  const write = process.stderr.write.bind(process.stderr);
  let waited = false;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  process.stderr.write = (chunk, ...rest) => {
    const result = write(chunk, ...rest);
    if (!waited) {
      waited = true;
      write("stderr gate\n");
      while (!existsSync(gate)) Atomics.wait(pause, 0, 0, 5);
    }
    return result;
  };
}
const go = process.env.PYM_TEST_INPLACE_GO;
if (isMainThread && go) {
  const hasFile = proto.hasFile;
  let stopped = false;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  proto.hasFile = function (...args) {
    if (!stopped) {
      stopped = true;
      process.stderr.write("stop point in-place\n");
      // Polled: the test creates the file after it has sent the signal.
      while (!existsSync(go)) Atomics.wait(pause, 0, 0, 5);
    }
    return hasFile(...args);
  };
}
