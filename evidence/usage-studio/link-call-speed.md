# requirement_links calls on one MCP connection

Command: one MCP connection on a copy of zustand (v5.1.0, `src/` only), the
calls below in order, main build against this branch, alternated twice in one
session on a loaded shared server (load average about 100). Timings are
observations, not a contract.

| call | main (run 1 / 2) | this branch (run 1 / 2) |
|---|---|---|
| requirement | 1778 / 1469 ms | 1554 / 1717 ms |
| add | 2697 / 1345 ms | 1030 / 1187 ms |
| list | 1214 / 1226 ms | 40 / 58 ms |
| check | 1094 / 1177 ms | 30 / 42 ms |
| list | 1183 / 1135 ms | 28 / 42 ms |
| check | 963 / 1280 ms | 27 / 37 ms |
| history | 325 / 375 ms | 7 / 9 ms |
| list (one record) | 1018 / 1127 ms | 26 / 41 ms |

What it shows: each call used to start a fresh worker thread that loaded the
link library and the graph store again (about 1 s here). The worker now stays
for the connection's next job. Creating a requirement is still slow: each
call re-indexes the architecture in two short-lived worker threads (not
changed here).
