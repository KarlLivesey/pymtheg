# C-52 cold indexing at Node's default heap after C-64

The dev-server run combined C-52 `99a883b4` with main `86ca1f2b`
(tree `c994f01c0c1486438698553d85d10e3fd1e7b30e`). It indexed the
microsoft/TypeScript pin `21ba970871efd2766ee46813d0bb67253e7878fa`
using the TypeScript module and `tools/walk-probe.mjs`. The run used a
fresh checkout and store, Node 24.21.0, and the default JavaScript heap.
The pin's dependencies were not installed for this run.

The index finished at 4,967,356 KiB peak RSS (about 5.09 GB) in
4,855.8 seconds. Times and memory are observations. It visited 27,194
files and recorded 502,796 links and 12,683 failed files. The report had
no module analysis errors. A query of the stored files found zero
analysis placeholders. No link had `taint-budget-exhausted` or
`judge-budget-exhausted` as its stored reason, and 8,018 unresolved links
had `invalid-code`.

The core build and 36 failed-file walk and placeholder tests passed.
The production walk ran 49 times across program rebuilds. Some attempts
hit the checker's stack limit. Its budget counter reported zero
exhaustions, and the maximum observed step count was 7,094,943.

A second cold run used preview tree `9405b1ef6b1b97b8d29950a9e7a11d3ec35edc8e`
with C-46 and C-41, at module version 54. It finished at 4,946,356 KiB
peak RSS (about 5.07 GB) in 4,869.3 seconds. The file, link, failed-file,
placeholder, budget and maximum step counts matched the first run. This
preview predates the final C-41 receiver corrections.

The earlier installed corpus comparison in the change note was a
separate run.

The integration at `a1c4d68f`, after the final C-41 merge, passed the
core build, repository formatting and all 65 failed-file, placeholder
and build-output tests, with zero failures or skips.
