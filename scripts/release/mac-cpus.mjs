// SPDX-License-Identifier: MIT
// Temporary: as if this Mac had eight CPUs.
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
const one = os.cpus()[0];
os.cpus = () => Array.from({ length: 8 }, () => one);
os.availableParallelism = () => 8;
syncBuiltinESMExports();
