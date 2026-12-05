#!/bin/sh
# Compile each reproducer with the pinned rustc and print its error codes.
mkdir -p out
for f in *.rs; do
  code=$(rustc --edition 2021 --test --out-dir out "$f" 2>&1 | grep -o '^error\[E[0-9]*\]' | sort -u | tr '\n' ' ')
  echo "$f ${code:-compiles}"
done
