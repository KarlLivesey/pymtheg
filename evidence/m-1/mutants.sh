#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Mutation check of test/graph-go-toolchain-route.test.mjs: each line changes
# one rule of src/graph/languages/go/toolchain-route.ts, rebuilds and runs the
# focused tests, which must fail ("killed"). Run in a throwaway mirror:
#   pymtheg-dev --name <mirror> -- bash evidence/m-1/mutants.sh
set -u
[ -d node_modules ] || npm ci --no-audit --no-fund >/dev/null 2>&1
F=src/graph/languages/go/toolchain-route.ts
cp $F $PYM_SCRATCH/orig.ts
mut() { # name, perl substitution
  cp $PYM_SCRATCH/orig.ts $F
  perl -0pi -e "$2" $F
  if cmp -s $F $PYM_SCRATCH/orig.ts; then echo "$1: NOT APPLIED"; return; fi
  npx tsc -p . >/dev/null 2>&1 || { echo "$1: compile error"; return; }
  if node --import ./test/isolated-config.mjs --test test/graph-go-toolchain-route.test.mjs >/dev/null 2>&1; then echo "$1: SURVIVED"; else echo "$1: killed"; fi
}
mut narrowest 's/best\.range\.end - best\.range\.start\)\n      \)\n        best = symbol;\n    return best;\n  }\n\n  private outside/best.range.end - best.range.start + 1000)\n      )\n        best = symbol;\n    return best;\n  }\n\n  private outside/'
mut test-package 's/&&\n          !symbol\.name\.endsWith\("_test"\)//'
mut root-dir 's/fact\.dir === "\." \? "" : fact\.dir/fact.dir/'
mut keep-elsewhere 's/\.\.\.elsewhere,//'
mut iface-member 's/\|\|\n              \(method\.data as \{ interface\?: boolean \} \| undefined\)\?\.interface//'
mut method-value 's/source\.dispatch &&/!source.dispatch \&\&/'
mut external-only-project 's/\(sourceTarget \|\| from === "invalid"\)/true/'
mut from-invalid 's/source\.invalid\?\.length\n      \? "invalid"/false\n      ? "invalid"/'
mut library-sourceonly 's/upgrade: "library",\n      from,\n      \.\.\.\(sourceTarget \? \{ sourceOnly: this\.describe\(sourceTarget\) \} : \{\}\),/upgrade: "library",\n      from,/'
mut type-narrowest 's/(.*)symbol\.range\.start <\n/$1symbol.range.start >\n/s'
mut universe 's/if \(!universe\) return;//'
mut module-only 's/if \(file\.module !== this\.moduleId\) continue;//'
mut generic-kept 's/if \(generic\(link\.sourceId\) \|\| generic\(iface\)\) continue;//'
mut outside-mark 's/reason: "outside-configuration",/reason: "x",/'
mut dedupe 's/if \(seen\.has\(key\)\) continue;//'
mut pointer 's/pointerReceiver: how === "pointer"/pointerReceiver: how === "value"/'
cp $PYM_SCRATCH/orig.ts $F

