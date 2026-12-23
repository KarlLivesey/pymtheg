// SPDX-License-Identifier: MIT

// Prints every Go file under the given folders, one a line with tabs between:
// its path, a hash of where its tokens start, and what Go's own scanner or
// parser first says is wrong with it, or nothing.
package main

import (
	"bufio"
	"errors"
	"fmt"
	"go/parser"
	"go/scanner"
	"go/token"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
)

func main() {
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	for _, folder := range os.Args[1:] {
		err := filepath.WalkDir(folder, func(path string, entry fs.DirEntry, err error) error {
			if err != nil || !entry.Type().IsRegular() || !strings.HasSuffix(path, ".go") {
				return err
			}
			source, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			places, fault := scan(source)
			if fault == "" {
				fault = parse(source)
			}
			fmt.Fprintf(out, "%s\t%d\t%s\n", path, places, fault)
			return nil
		})
		if err != nil {
			log.Fatal(err)
		}
	}
}

func parse(source []byte) string {
	_, err := parser.ParseFile(token.NewFileSet(), "", source, parser.SkipObjectResolution)
	var faults scanner.ErrorList
	if errors.As(err, &faults) {
		for _, fault := range faults {
			if !directive(fault.Msg) {
				return fmt.Sprintf("line %d: %s", fault.Pos.Line, fault.Msg)
			}
		}
	}
	return ""
}

func scan(source []byte) (places uint64, fault string) {
	var s scanner.Scanner
	file := token.NewFileSet().AddFile("", -1, len(source))
	s.Init(file, source, func(at token.Position, message string) {
		if fault == "" && !directive(message) {
			fault = fmt.Sprintf("line %d: %s", at.Line, message)
		}
	}, 0)
	for {
		at, kind, _ := s.Scan()
		if kind == token.EOF {
			return places, fault
		}
		places = places*1_000_003 + uint64(file.Offset(at)) + 1
	}
}

// directive tells the faults of a wrong line directive: the reader keeps such
// a file (src/lexer.rs).
func directive(message string) bool {
	return strings.HasPrefix(message, "invalid line number") ||
		strings.HasPrefix(message, "invalid column number")
}
