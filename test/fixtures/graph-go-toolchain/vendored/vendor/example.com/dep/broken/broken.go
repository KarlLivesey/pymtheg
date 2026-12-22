// Package broken has a type error in a declaration.
package broken

var Size int = "three"

func Name() string { return "broken" }
