package stubs

// Add is implemented in assembly.
//
//go:noescape
func Add(a, b int) int

func Empty() {
	// Only a comment.
}

func Stub() int {
	panic("Not implemented")
}

func Other() {
	panic("unreachable")
}

func Ordinary(x int) int {
	return x + 1
}

type T struct{}

func (t *T) Method() string {
	panic(`not implemented yet`)
}
