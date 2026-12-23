// SPDX-License-Identifier: MIT
// Imported first by an index worker that can be a process of its own. V8
// optimizes a function in earnest (TurboFan) after 3,000 calls, and each
// process does so again for the same TypeScript compiler: about a fifth of
// the work of a first index with workers. Only the hottest functions earn
// that back in a worker's short life; the others keep V8's quick optimizer.
//
// Set here rather than on the command line, where a Node.js that does not
// know the setting would not start: here it goes on without it. A thread
// would change the whole process it runs in, so there it stays as it is.
import { setFlagsFromString } from "node:v8";
import { isMainThread } from "node:worker_threads";

if (isMainThread) setFlagsFromString("--invocation-count-for-turbofan=100000");
