# Saving past 10,000 checkpoints

Reproducer: a planning store holding 10,000 checkpoints (6,089 made by real
saves, topped up by copying existing checkpoint rows), then one normal
`saveStoreCheckpoint` call with each build.

```
main:        refused: Architecture has 10,000 retained checkpoints. Existing history was preserved.
this branch: saved; checkpoints now 10001
```

Observed while making the fixture: real saves on main averaged about 0.4 s
each on the loaded dev server and grew slower as history grew (6,089 saves in
40 minutes). Not addressed here; see the retained-bytes accounting follow-up.
