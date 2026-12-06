# Creating a requirement: worker threads and time per call

Reproducer: a fresh initialised project. Two `createRequirement` calls with
every `new Worker` logged; then five MCP `requirement_links requirement` calls
on one connection and three `pymtheg link requirement` CLI runs, main and this
branch alternated twice on the shared dev server (load average about 175, so
timings are noisy observations; the thread count is exact).

```
worker threads, two creations:  main 4   this branch 0

before1 MCP requirement ms: 4636 1891 2333 2041 1584 | CLI (whole process): 3001 2801 5475
after1  MCP requirement ms: 9886 3253 4288 1782 466  | CLI (whole process): 1513 1523 1634
before2 MCP requirement ms: 8512 1483 4281 2099 1536 | CLI (whole process): 3588 2546 3648
after2  MCP requirement ms: 1646  272  248  180 187  | CLI (whole process): 1348 1817 1596
```

Where the threads came from on main: the overview read used only for the
current revision ID re-indexed the head (1), the save path's separate store
handle re-indexed it again (2), and the new snapshot was prepared (3); each
thread loads its modules from scratch.
