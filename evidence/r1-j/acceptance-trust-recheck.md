# Clean-machine acceptance after D22

The release build and pack passed from product commit `86ca1f2b`. With
the unchanged harness, all nine container drivers failed to load because
the host isolation helper was absent inside the container. Removing that
import let the Node-only scenario finish. The write-location check then
flagged its two expected trust files.

With the two exact files allowed, the Node-only and Git scenarios passed
their write-location checks. The old Go scenario still reported no
toolchain because it wrote a binary path into project settings without
trusting the checkout.

The updated `c-node-go-rust` scenario passed with the same release
tarball (86 pass, 4 observed, 4 expected failures). It trusted the Go
fixture, named the binary in the checkout's local trust answer and
observed Go's environment check, helper build and helper execution. The
route upgraded one call. Disabling it restored the four source-only
definite callers and produced no Go invocation. Both write-location and
installed-package integrity checks passed.

The host script-isolation test rejected the container driver until the
test recognised its exact path. Both isolation tests pass with that
container-specific exception.
