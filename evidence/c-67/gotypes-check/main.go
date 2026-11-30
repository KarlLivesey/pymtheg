// gotypes-check reads changed links as JSON lines on stdin ({file, range
// {start,end} in UTF-16 units, name, ...}) for one checkout root and prints,
// for each, the object go/types binds at the link's selector or identifier,
// in the graph's identity form: "(T).M", "(*T).M", "I.M", "T.f" or "Name",
// with the declaring file relative to the root.
//
//	go run . <root> < links.jsonl > checked.jsonl
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"golang.org/x/tools/go/packages"
)

type entry struct {
	pkg  *packages.Package
	file *ast.File
}

func byteOffset(src []byte, units int) int {
	n := 0
	for i := 0; i < len(src); {
		if n >= units {
			return i
		}
		r, size := utf8.DecodeRune(src[i:])
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
		i += size
	}
	return len(src)
}

func moduleRoot(root, file string) string {
	dir := filepath.Dir(filepath.Join(root, file))
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		if dir == root || dir == "/" {
			return root
		}
		dir = filepath.Dir(dir)
	}
}

func identity(obj types.Object) string {
	switch o := obj.(type) {
	case *types.Func:
		sig, _ := o.Type().(*types.Signature)
		if sig != nil && sig.Recv() != nil {
			t := sig.Recv().Type()
			star := ""
			if p, ok := t.(*types.Pointer); ok {
				star, t = "*", p.Elem()
			}
			if n, ok := t.(*types.Named); ok {
				if _, iface := n.Underlying().(*types.Interface); iface {
					return n.Obj().Name() + "." + o.Name()
				}
				return "(" + star + n.Obj().Name() + ")." + o.Name()
			}
			return "?." + o.Name()
		}
		return o.Name()
	case *types.Var:
		if o.IsField() {
			return "field." + o.Name()
		}
		return o.Name()
	}
	if obj == nil {
		return ""
	}
	return obj.Name()
}

func main() {
	root, _ := filepath.Abs(os.Args[1])
	var queries []map[string]any
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1<<20), 1<<26)
	for scanner.Scan() {
		var q map[string]any
		if json.Unmarshal(scanner.Bytes(), &q) == nil {
			queries = append(queries, q)
		}
	}
	files := map[string][]entry{}
	loaded := map[string]bool{}
	fset := token.NewFileSet()
	load := func(dir string) {
		if loaded[dir] {
			return
		}
		loaded[dir] = true
		cfg := &packages.Config{
			Mode:  packages.LoadSyntax,
			Dir:   dir,
			Tests: true,
			Fset:  fset,
		}
		pkgs, err := packages.Load(cfg, "./...")
		if err != nil {
			fmt.Fprintln(os.Stderr, "load", dir, err)
			return
		}
		for _, p := range pkgs {
			for _, f := range p.Syntax {
				// The file as written (a cgo file is compiled from a copy).
				name := fset.File(f.Pos()).Name()
				files[name] = append(files[name], entry{p, f})
			}
		}
	}
	out := json.NewEncoder(os.Stdout)
	for _, q := range queries {
		file, _ := q["file"].(string)
		rng, _ := q["range"].(map[string]any)
		load(moduleRoot(root, file))
		abs := filepath.Join(root, file)
		src, err := os.ReadFile(abs)
		result := map[string]any{"query": q}
		if err != nil || rng == nil {
			result["error"] = "no file or range"
			out.Encode(result)
			continue
		}
		start := byteOffset(src, int(rng["start"].(float64)))
		end := byteOffset(src, int(rng["end"].(float64)))
		var found []string
		for _, e := range files[abs] {
			tf := fset.File(e.file.Pos())
			if tf == nil {
				continue
			}
			lo, hi := tf.Pos(start), tf.Pos(end)
			var best *ast.Ident
			ast.Inspect(e.file, func(n ast.Node) bool {
				if n == nil {
					return true
				}
				if n.End() < lo || n.Pos() > hi {
					return false
				}
				switch x := n.(type) {
				case *ast.SelectorExpr:
					if x.Sel.End() <= hi && x.Sel.Pos() >= lo && (best == nil || x.Sel.End() > best.End()) {
						best = x.Sel
					}
				case *ast.Ident:
					if best == nil && x.Pos() >= lo && x.End() <= hi {
						best = x
					}
				}
				return true
			})
			if best == nil {
				continue
			}
			obj := e.pkg.TypesInfo.Uses[best]
			if obj == nil {
				obj = e.pkg.TypesInfo.Defs[best]
			}
			if obj == nil {
				found = append(found, "unbound")
				continue
			}
			pos := fset.Position(obj.Pos())
			rel, _ := filepath.Rel(root, pos.Filename)
			if obj.Pkg() != nil && !strings.HasPrefix(pos.Filename, root) {
				rel = "lib:" + obj.Pkg().Path()
			}
			found = append(found, rel+"#"+identity(obj))
		}
		seen := map[string]bool{}
		var distinct []string
		for _, f := range found {
			if !seen[f] {
				seen[f] = true
				distinct = append(distinct, f)
			}
		}
		result["gotypes"] = distinct
		out.Encode(result)
	}
}
