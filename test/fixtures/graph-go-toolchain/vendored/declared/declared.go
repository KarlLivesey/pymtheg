// Package declared depends on a vendored package whose declarations fail.
package declared

import "example.com/dep/broken"

func Run() string { return broken.Name() }
