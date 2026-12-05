# Separate branches read from the store

Reproducer: the 10,001-checkpoint store from `revisions-uncapped.md` (3,911
checkpoints without recorded lineage) plus two recorded forks off an early
checkpoint, one reviewed against an ancestor of the current version. The old
in-memory rule (`branchReview` over every revision) against the new store
query (`branchPage`, state `all`):

```
old rule: 3913 branches; store query: 3913 ; identical (same order): true
counts: {"unreviewed":1,"unknown":3911,"reviewed":1}
forks: [fork-a, reviewed=false, recorded] [fork-b, reviewed=true, recorded]
```
