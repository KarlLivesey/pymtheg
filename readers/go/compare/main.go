// SPDX-License-Identifier: MIT

// Prints every Go file under the given folders, one a line: its path, a tab,
// and what Go's own scanner first says is wrong with it, or nothing.
package main

import (
	"bufio"
	"fmt"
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
			fmt.Fprintf(out, "%s\t%s\n", path, fault(source))
			return nil
		})
		if err != nil {
			log.Fatal(err)
		}
	}
}

func fault(source []byte) string {
	first := ""
	var s scanner.Scanner
	file := token.NewFileSet().AddFile("", -1, len(source))
	s.Init(file, source, func(at token.Position, message string) {
		if first == "" {
			first = fmt.Sprintf("line %d: %s", at.Line, message)
		}
	}, 0)
	for {
		if _, kind, _ := s.Scan(); kind == token.EOF {
			return first
		}
	}
}
