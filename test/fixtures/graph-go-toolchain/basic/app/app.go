// Package app calls through interfaces, generics and promotion.
package app

import (
	"bytes"
	"fmt"
	"sync/atomic"

	"example.com/tc/store"
)

// Save dispatches through store.Writer.
func Save(w store.Writer) { w.Write(nil) }

func Use() {
	f := &store.File{}
	Save(f)
	files := []*store.File{f}
	store.First(files).Write(nil)
	b := store.NewBox(f)
	b.Get().Write(nil)
	c := store.Open()
	c.Close()
	m := map[string]*store.File{}
	for _, v := range m {
		v.Write(nil)
	}
	var l store.Logger
	l.Write("x")
}

// Fill's receiver has a library type that only the type checker sees; by name
// alone it could be either of the store's Write methods.
func Fill(buffer *atomic.Pointer[bytes.Buffer]) { buffer.Load().Write(nil) }

func Text[T fmt.Stringer](v T) string { return v.String() }
