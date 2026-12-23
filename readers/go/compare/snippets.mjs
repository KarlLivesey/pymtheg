// SPDX-License-Identifier: MIT
// Short files with shapes that Go's own source does not have. compare.mjs
// gives each to Go and to the reader; Go's answer is the right one, so none
// is written here.

/** A file that uses this text as a value. */
const value = (text) => `package p; var _ = ${text}\n`;

const numbers =
  "0 00 07 08 09 0_7 0_8 08.5 09e1 08i 0_ 1_ 1__2 _1 1_000 1_000.5_0 1_.5 1._5 .5 .5_ 5. 5.e1 .e1 . " +
  "1e2 1E+2 1e-2 1e 1e+ 1e_2 1_e2 1e1_0 1e1_ 1p2 1.5p2 1i 1.5i 1e2i 1_i 1a 1x " +
  "0x 0x_ 0xg 0x1 0X_1 0x1_ 0x_f_F 0x__1 0x1e2 0x1.8 0x1.8p 0x1p2 0x1P-2 0x1p1_0 0x1p_1 0x1_p1 0x.8p1 0x.p1 0x1.p1 0x1i 0x1p1i 0x1.8i " +
  "0b 0b1 0B_1 0b2 0b12 0b1_ 0b1e2 0b1p2 0b1.0 0b1i 0b2i 0o 0o7 0O_7 0o8 0o7E3 0o7.5 0o7i 0o8i 0_x1 0xe+1 1..2 1...";

const escapes = [
  ..."abfnrtv\\'\"`/?ez8 ",
  ...[
    "0",
    "07",
    "007",
    "377",
    "400",
    "777",
    "08",
    "008",
    "x",
    "x4",
    "x41",
    "xfff",
    "xg0",
    "X41",
  ],
  ...[
    "u",
    "u041",
    "u0041",
    "ud7ff",
    "ud800",
    "udfff",
    "ue000",
    "U0041",
    "U00000041",
    "U0010ffff",
    "U00110000",
    "Uffffffff",
  ],
].map((escape) => `\\${escape}`);

const literals = [
  ...[
    "''",
    "'a",
    "'ab'",
    "'\\'",
    "'\\''",
    "'''",
    "'\"'",
    "'é'",
    "'😀'",
    "'\n'",
    "'\t'",
    "'\r'",
    "'",
    "'a\n'",
  ],
  ...[
    '""',
    '"',
    '"\\"',
    '"a\nb"',
    '"a\tb"',
    '"\r"',
    '"é😀"',
    '"//"',
    '"/*"',
    '"`"',
  ],
  ...[
    "``",
    "`",
    "`a\nb`",
    "`a\r\nb`",
    "`\\`",
    "`//`",
    "`/*`",
    "`é\n`; var _ = 1",
  ],
];

const marks = [
  ..."# $ ? @ \\ “ ” … · × ² ½ Ⅷ Ⓐ ª é ß ا ٣ 文 ́ \u200b \u00a0 \u2028 \u0085 \v \f \x7f".split(
    " ",
  ),
  ...["xé", "x²", "x½", "xⅧ", "xⒶ", "x٣", "x́", "x_1", "x\u200b", "é1", "٣x"],
  ...[
    "x&^y",
    "x&^=y",
    "x&&^y",
    "x<<=1",
    "x<-y",
    "x<--y",
    "x...",
    "x..",
    "x.y",
    "x:=y",
    "x::=y",
    "x===y",
    "x!~y",
    "x+++y",
    "^x",
  ],
];

/** Characters that may stand nowhere, or only first. */
const forbidden = ["\0", "\ufeff"].flatMap((character) => [
  `${character}package p\n`,
  `\ufeff${character}package p\n`,
  `package p ${character}\n`,
  `package p // ${character}\n`,
  `package p /* ${character} */\n`,
  value(`"${character}"`),
  value(`\`${character}\``),
  value(`'${character}'`),
  value(`x${character}`),
  `package p\n${character}`,
]);

/** Comments and line ends, and the semicolons they stand for. */
const lines = [
  ...[
    "",
    "\n",
    "package p",
    "package p\r\n",
    "package p;",
    "package p;;\n",
    "package p // a",
    "package p // a\n",
  ],
  ...[
    "package p /*a*/",
    "package p /*a*/\n",
    "package p /*a\nb*/",
    "package p /*a\nb\nc*/ // d\n",
    "package p /*a*/ /*b\n*/ /*c*/\n",
  ],
  ...[
    "package p /*a\r\nb*/\n",
    "package p /*",
    "package p /*/",
    "package p /**/",
    "package p /***/\n",
    "package p /* /* */ */\n",
    "package p /",
  ],
  ...[
    "break",
    "continue",
    "fallthrough",
    "return",
    "x++",
    "x--",
    ")",
    "]",
    "}",
    "1",
    "'a'",
    '"a"',
    "`a`",
    "x",
    "func",
    "go",
    "(",
    "+",
    ",",
  ].flatMap((last) => [
    `package p\n${last}\n\n`,
    `package p\n${last}`,
    `package p\n${last} /*\n*/ y\n`,
  ]),
  ...[
    "//line x.go:0",
    "//line x.go:1",
    "//line x.go:1:0",
    "/*line x.go:0*/",
    "//line :x",
    "//go:build x",
  ].map((comment) => `package p\n${comment}\n`),
];

/** The snippets of a text: one a line, or several with three blanks between. */
const list = (text, ...none) =>
  String.raw(text, ...none)
    .trim()
    .split(/\n\s*| {3}/)
    .map((item) => item.replaceAll("\\n", "\n").replaceAll("\\t", "\t"));
/** A file with these lines in a function. */
const inside = (text) => `package p\nfunc _() {\n${text}\n}\n`;
/** A file with this line after its package clause. */
const atTop = (text) => `package p\n${text}\n`;

/** Statements, right and wrong. */
const statements = list`
  ;   ;;   a   a;   ;a   a;;b   a b   a, b   {}   {};{}   {} {}   { a }   { a; }   { ; }
  a = 1   a, b = b, a   a = 1, 2   a, b := 1   a := 1, 2   a.b := 1   := 1   a, := 1   a += 1
  a, b += 1   a += 1, 2   a = b = c   a := b := c   a++   a++ + 1   ++a   a++, b   a--b   -a
  *a = 1   &a   <-a   a <- b   a <- b <- c   a, b <- c   a <-   a !b   return   return a
  return a, b   return a,   return (a, b)   return\na   return a b   return a := 1
  return var   break   break L   break 1   break L M   continue L   goto L   goto   goto 1
  fallthrough   fallthrough L   go f()   go f   go (f())   go func() {}()   go func() {}
  go f().g   defer f()   defer f().g()   defer   defer int(a)   defer a[b](c)   go <-a   L:
  L: a   L:\na   L: ;   L: ;;   L: }   L: M: a   a.b:   1:   L, M:   L: var a int   L: for {}
  L: {}   var a   var a int   var a, b int = 1, 2   var (a int; b = 1)   var (a int b int)
  var ()   var a int,   var = 1   var a = 1; b   var a, = 1   const a = 1   const a
  const (a = iota; b; c)   const a int   const (a int = 1; b)   const a, b = 1, 2
  const a := 1   type T int   type T = int   type (T int; U = T)   type T   type T int = 1
  type int   type T, U int   import "a"   func f() {}   package q   f := func() {}   func() {}
  func() {}()   struct{}{}   map[a]b{}
`;

/** Heads and clauses of `if`, `for`, `switch` and `select`. */
const clauses = list`
  if a {}   if {}   if a   if a; {}   if ; a {}   if ;; a {}   if a; b {}   if a := 1; b {}
  if a := 1 {}   if a = 1 {}   if a++; b {}   if a; b; c {}   if a {} else {}
  if a {} else if b {} else {}   if a {}\nelse {}   if a {} else   if a {} else b
  if a {} else { b   if a\n{}   if (a) {}   if a, b {}   if var a = 1; a {}   for {}
  for a {}   for ;; {}   for ; ; {}   for a; b; c {}   for a := 0; a < 1; a++ {}   for a; b {}
  for a; {}   for ; a {}   for ; a; {}   for a;; {}   for ;;a {}   for ;;a := 1 {}
  for a := 1; {}   for a; b; c; d {}   for range a {}   for a = range b {}
  for a := range b {}   for a, b := range c {}   for a, b, c := range d {}
  for _ = range a {}   for a += range b {}   for a range b {}   for range {}
  for a := range {}   for a := range b, c {}   for range 10 {}   for a.b, c[d] = range e {}
  for a; range b {}   a := range b   for a := range b; c {}   switch {}   switch a {}
  switch a; {}   switch ; a {}   switch a; b {}   switch a := 1; b {}   switch a := 1 {}
  switch a, b {}   switch\n{}   switch a { b }   switch a { case }   switch a { case 1 }
  switch a { case 1: b; case 2, 3: default: c }   switch { default: default: }
  switch { case a: fallthrough; case b: }   switch { case a := 1: }   switch { case a, : }
  switch { case int: }   case a:   default:   switch a.(type) {}   switch b := a.(type) {}
  switch b, c := a.(type) {}   switch b = a.(type) {}   switch c; a.(type) {}
  switch c; b := a.(type) {}   switch a.b().(type) {}
  switch a.(type) { case int, *b.C, []d, nil, func(), map[e]f: }
  switch a.(type) { case G[int], G[H[int], J]: }   switch a.(type) { default: b }
  switch a.(type) { case interface{ f() }, struct{ a int }: }   select {}
  select { case <-a: }   select { case a <- b: c }   select { case a := <-b: default: }
  select { case a, b := <-c: }   select { case a, b = <-c: }   select { case a, b, c = <-d: }
  select { case a.b = <-c: }   select { case a = <-b, <-c: }   select { case a += <-b: }
  select { case a: }   select { case a++: }   select { case f(): }   select { case: }
  select a {}
`;

/** Braces after a name: a literal's, or those of a statement's body. */
const literalsInHeads = list`
  if a == T{} {}   if a == (T{}) {}   if (a == T{}) {}   if a == p.T{} {}   if a == []T{} {}
  if a == [2]T{{}, {}} {}   if a == [...]T{} {}   if a == map[b]c{} {}   if a == struct{}{} {}
  if a == G[T]{} {}   if a == G[T, U]{} {}   if a == &T{} {}   if f(T{}) {}   if a[T{}] {}
  if a[T{}.b:] {}   if f(func() { b := T{} }) {}   if func() bool { return a == T{} }() {}
  if a := (T{}); a.b {}   if a := []T{}; a {}   if a := T{}; a {}   if T{} == a {}
  if []T{}[0] == a {}   if [](T){} == a {}   for _, a := range []T{{1}, {2}} {}
  for _, a := range T{} {}   for a := range (T{}) {}   for a := (T{}); ; {}   for T{} {}
  switch T{} {}   switch (T{}) {}   switch a := (T{}); a {}   switch []T{}[0] { case T{}: }
  switch a { case T{}: b = T{} }   a = T{}   a = T{1}   a = T{1,}   a = T{,}   a = T{1,, 2}
  a = T{1 2}   a = T{\n1,\n}   a = T{\n1\n}   a = T{b: 1}   a = T{b: 1, 2}   a = T{b: c: d}
  a = T{b:}   a = T{: 1}   a = T{{1}, {b: 2}, c: {3}, {4}: 5}   a = T{b = 1}   a = T{b := 1}
  a = T{int}   a = (T){}   a = (T){1}   a = *T{}   a = f(){}   a = T{}{}   a = [...]T{}
  a = chan int{}   a = func(){}   a = interface{}{}   a = [n]T{}   a = []*T{{}, {}}
  a = map[T]U{{}: {}}
`;

/** Expressions, as a variable's value. */
const expressions = list`
  a.b.c   a.   a.1   a..b   .a   a.b()   a.(b)   a.(b).c   a.(*b.C)   a.([]b)   a.()
  a.(b, c)   a.type   a?b   a ? b : c   a -> b   a[b]   a[]   a[b   a[b:c]   a[:]   a[b:]
  a[:c]   a[b:c:d]   a[:c:d]   a[b::d]   a[b:c:]   a[::]   a[b:c:d:e]   a[b, c]   a[b,]
  a[b:c, d]   a[int:]   a[[]int:]   f()   f(a   f(a,   f(a b)   f(,)   f(a,)   f(a, b)
  f(a...)   f(a, b...)   f(a..., b)   f(a...,)   f(...a)   f(\na)   f(a\n)   f(a,\n)   f)
  f(a)(b)[c].d(e)   f(a := 1)   f(a = 1)   f(int)   f(func() {})   new(T)   (new)(T)   (new)([]T)   ((make))([]T, 1)   new([]T)   new(1)
  new(T, U)   make([]T, 1, 2)   make(chan T)   make([]T...)   new([]T{1})   new(*T)
  new(a.b.c)   new(G[T])   new(interface{})   new()   []byte(a)   []byte(a,)   (*T)(a)
  (T)(a)   (func())(a)   (<-chan T)(a)   <-chan T(a)   <-(chan T)(a)   chan T(a)   chan<- T(a)
  map[a]b(c)   interface{}(a)   struct{}(a)   (((T)))(a)   *(*T)(a)   (**T)(a)
  interface{ m() }.m   (*T).m   (*struct{ T }).m   struct{ T }.m
  (int)   ()   (a   a)   (a, b)   ((a))   a + b*c - d   a && b || !c   a == b == c
  a < b < c   a &^ b   a & ^b   a &&& b   a + + b   a - -b   a * * b   a **b   a = = b
  a <- b   a | b   a || | b   a +   +   a + ) b   a !   func() {}
  func(a int) int { return a }(1)   func(a, b int) (c int, d error) { return }   func f() {}
  func() }   func(a) { }   func(int) {}   func(a int, b) {}   func(a, b int, string) {}
`;

/** Type arguments, and what else brackets can mean. */
const generics = list`
  a = f[int]   a = f[int](b)   a = f[int, string](b)   a = f[int](b, c)   a = f[[]int](b)
  a = f[int]()   a = p.f[int, q.T](b)   a = a.b.f[int](c)   a = a.b.f[int, T](c)   a = f[]
  a = f[int](b...)   a = f[int][T](b)   a = f()[int](b)   a = f[*T](b)   a = f[g[T]](b)
  a = f[map[a]b](c)   a = f[func()](b)   a = f[chan int](b)   a = f[<-chan int](b)
  a = f[interface{}](b)   a = f[struct{}](b)   a = f[int | T](b)   a = f[a+1](b)
  a = (f[int])(b)   a = f[int].m()   a = f[int, T].m()   a, b = c < d, e > (f)
`;

/** Type parameters, and arrays that start like them. */
const genericDeclarations = list`
  type T[P any] int   type T[P any, Q int] struct{}   type T[P, Q any] int   type T[P] int
  type T[P any,] int   type T[] int   type T[P *C] int   type T[P *C,] int   type T[P (C)] int
  type T[P *struct{}] int   type T[P *C|Q] int   type T[P C|*Q] int   type T[P []C] int
  type T[P interface{}] int   type T[P ~int] int   type T[P ~int | ~string] int
  type T[P int | string,] int   type T[n]int   type T[n * 2]int   type T[n + f(1)]int
  type T[...]int   type T[P func()] int   type T[P map[K]V, K any] int
  type T[P G[Q], Q any] int   type T[P any] = U[P]   type T [n]U[P]   type T[P Q.R] int
  type T[P a[b]] int   func f[T any]() {}   func f[T any](a T) T { return a }   func f[]() {}
  func f[T]() {}   func f[K comparable, V ~int | string](m map[K]V) {}   func (r R[T]) m() {}
  func (r *R[T, U]) m() {}   func (r R[T]) m[U any]() {}   func (R[_]) m() {}
  func (r R[T],) m() {}   func (r (R)) m() {}   func (r *(R)) m() {}
`;

/** One line at a file's top level. */
const declarations = list`
  type T struct{}   type T struct{ a int }   type T struct{ a int, b int }
  type T struct{ a int b int }   type T struct{ a }   type T struct{ *a }
  type T struct{ *a.B }   type T struct{ a.B }   type T struct{ G[int] }
  type T struct{ a []int }   type T struct{ a [2]int }   type T struct{ a [n]G[int] }
  type T struct{ a.B.C }   type T struct{ (a) }   type T struct{ *(a) }
  type T struct{ a, int }   type T struct{ a int = 1 }   type T struct{ a int 't' }
  type T struct{ func f() }   type T struct{ a struct{ b struct{} } }
  type T struct\n{ a int }   type T struct{ []a }   type T struct{ ;a int }
  type T struct{ a, b }   type T struct { a: int }   type T interface{}
  type T interface{ m() }   type T interface{ m(); n(a int) (b, error); U; p.V }
  type T interface{ m }   type T interface{ int | ~string }   type T interface{ ~int; m() }
  type T interface{ func m() }   type T interface{ m() int; }   type T interface{ a int }
  type T interface{ *int }   type T interface{ []int }   type T interface{ G[int] }
  type T interface{ m[P any]() }   type T interface{ interface{ m() } }
  type T interface{ (U) }   type T interface{ m() {} }   type T interface{ a, b }
  type T func()   type T func(int, string) (a int, b error)
  type T func(a, b int, c ...string)   type T func(a int, string)
  type T func(...int, string)   type T func(a, b ...int)   type T func(a.B, *c, []d)
  type T func(a []int, b [2]int, c G[int])   type T func(a [n]int)
  type T func(G[int], H[a, b])   type T func() func() int   type T func() (int)
  type T func() ()   type T func(,)   type T func(a int,)   type T func(a b c)
  type T chan int   type T <-chan int   type T chan<- int   type T chan<- chan int
  type T chan (<-chan int)   type T chan   type T <-int   type T <-chan<- int   type T map[a]b
  type T map[a]   type T map[]b   type T []   type T *   type T (int)   type T ((int))
  type T ()   type T a.b.c   type T 1   type T map[a][]*chan b.C   func f() {}   func f()
  func f() int   func f() (int, error) {}   func f() int, error {}   func f {}   func () {}
  func f() {} g   func f()\n{}   func (r R) m() {}   func (R) m()   func () m() {}
  func (r R, s S) m() {}   func (r R) () {}   func f(a int) (a int) {}
  func f(a int b int) {}   func f(a int; b int) {}   func f(a, b, c) {}
  func f(a int, b, c) {}   func f(a) b {}   import "a"   import a "b"   import . "a"
  import _ "a"   import ("a"; b "c")   import ("a", "b")   import a   import ()   import ""
  import 'a'   import "a b"   import "a" "b"   var a int; import "a"   import "a"; import "b"
  import a.b "c"   var a int   a := 1   a = 1   f()   if a {}   for {}   return   {}   }   {
  ;   var a int;   var a int; ; var b int   package q   1   "a"   var a = func() { b := 1 }
  var a = 1 var b = 2
`;

/** One or more for each kind that a search with damaged copies of Go's files found. */
const damaged = list`
  switch { case a: f() case b: }   switch { case a: f() default: }   switch { case a: {} case b: }
  switch { case a: return case b: }   select { case <-a: f() case <-b: }   L: case a:
  a = b[1,]   a = b[1,][c,]   b[1,] = a   a = b[1,](c)   a = b[1,,]   a = b[1:,]
  a = b[c, d:e]   a = b[c, d:]   a = b[c, :d]   a = b[c,:d]   a = b[[]c, d:]   if a := range b; a {}
  if range a {}   if a = range b; a {}   switch a := range b; a {}   switch a := range b {}
  for a; b; c := range d {}   for a; b := range c; {}   select { case a := range b: }
  a = (<-<-chan chan int)(nil)   a = <-<-b   a = <-(<-chan int)(b)   var a ~int   a = []~int{}
`;
const damagedAtTop = list`
  type T ~int   type T = ~int   type T [2]~int   type T map[a]~b   type T *~int   type T (~int)
  type T struct{ a ~int }   type T interface{ *~int }   type T interface{ (~int) }
  type T interface{ ~~int }   type T[P ~*int] int   func f(a ~int) {}   func f() ~int {}
  func (r ~R) m() {}   func f() (a, ...int) {}   func f() (a ...int) {}   func f() (...int) {}
  func f(a ...int, b int) {}   type T func() (...int)
  type T interface{ m() (...int) }   var a = func() (b ...int) {}   type T func(...int) (b int)
  type new struct{}; var _ = new{}   type make []int; var _ = make{1}   var _ = p.new{}
  type new[P any] struct{}; var _ = new[int]{}   type T G /* [ */ [int]   type T G[int /* ] */]
  type T p.G // [\n   var _ = G /* [ */ [int]{}   var _ = f /* [ */ [int, T](a, b)
`;

/** Statements as they are for a moment while somebody writes them. */
const halfWritten = list`
  f(   f(a, b\n\tc()   f(a\n\tb)   f(func() {\n\t\ta()\n\t}   a.\n\tb()   a.   a := f(
  a, := f()   := 1   a :=:= 1   a : = 1   var a := 1   if a   if a {   if a == {\n\t}
  if a = b {\n\t}   if a := f() {\n\t}   if err != nil\n\t{\n\t}
  if err != nil {\n\t\treturn\n\t}\n\telse {\n\t}   if a { b } else   if a &&\n\tb {\n\t}
  if a\n\t&& b {\n\t}   for i := 0; i < 10; i++   for i := 0; i < 10 {\n\t}
  for i := 0, i < 10, i++ {\n\t}   for i := range {\n\t}   for i in a {\n\t}   while a {\n\t}
  for (i := 0; i < 1; i++) {\n\t}   switch a {\n\tcase 1\n\t\tb()\n\t}
  switch a {\n\t\tb()\n\t}   return a +   return &T{   return &T{a: 1\n\t}
  return &T{\n\t\ta: 1\n\t}   return T{a: }   return "a   return 'a   a[   a[1   a[1:
  x := []int{1, 2   x := map[string   go   go func() {   defer func() {\n\t}   a = b ? c : d
  /* a   a() // b {   try { a() }   a() b()   let a = 1   int a = 1   a: int = 1
  <<<<<<< HEAD\n\ta()\n=======\n\tb()\n>>>>>>> x
`;

/** The same for declarations, with a sound one after most of them. */
const halfWrittenTop = list`
  func f() {\n\ta := 1\n\nfunc g() {}   func f() {\n\tif a {\n\t\tb()\n}\n\nfunc g() {}
  func f() {\n\ta()\n}\n}\n\nfunc g() {}   func f()\n\ta()\n}   func f(\n\nfunc g() {}
  func f(a int\n\nfunc g() {}   func \n\nfunc g() {}   func (r \n\nfunc g() {}
  type T struct {\n\ta int\n\nfunc g() {}   type T struct {\n\ta \n}
  type T struct {\n\ta int,\n\tb int,\n}   type \n\nfunc g() {}
  import (\n\t"a"\n\nfunc g() {}   import "a\nfunc g() {}   var a = \n\nfunc g() {}
  var a = []int{\n\t1,\n\t2\n}   var a = map[string]int{\n\t"a": 1,\n\t"b"\n}
  const (\n\ta = iota\n\tb   func f() { a := }
`;

/** The ones whose blanks, quotes or escapes do not fit a row. */
const odd = [
  ...["", "a := ", "f(a, ", "a.\n", "var a int = ", 'a = "b" + '],
  ...["switch a {\n\tcase 1:\n", "return `a"],
].map(inside);
const oddAtTop = [
  "type T struct{ a, b int; c string `t` }",
  "type T struct{ a int `t` `u` }",
  "import `a`",
  'import "a\\\\b"',
].map(atTop);

/** Files without a package clause, or with a wrong one. */
const packages = [
  ...["package", "package\n", "package 1\n", "package p.q\n", "package p q\n"],
  ...[
    "package _\n",
    "package func\n",
    "package p, q\n",
    "package p; var a int",
  ],
  ...["var a int\n", "// a\n\npackage p\n", 'import "a"\npackage p\n'],
  "\npackage\n\np\n",
];

/** What the snippets below use, so that the compiler has nothing else to say. */
const declared =
  "package p; type T struct{ b struct{ c int } }; var a any; var n int; var s []int; " +
  "var t T; func f(...any) {}; func g[P any](P) {}; ";
const valueOfDeclared = (text) => `${declared}var _ = ${text}\n`;
const insideDeclared = (text) => `${declared}func _() { ${text} }\n`;

/** One of them the compiler accepts, so its refusals mean something. */
export const sound = valueOfDeclared("n");

/**
 * What the reader refuses and go/parser accepts, leaving it to the type
 * checker. The compiler must refuse each as well: compare.mjs asks it.
 */
export const stricter = {
  "a type as a value": [
    ...list`
      []int   ([]int)   f([]int)   f(func())   make([]int, []int)   s[:[]int]   []int + 1
      1 + []int   *[]int   -[]int   !struct{}   &[]int   <-[]int   &func()   []any{[]int}
      [2]int   func() []int
    `.map(valueOfDeclared),
    ...list`[]int   struct{}   switch { case []int: }`.map(insideDeclared),
  ],
  "a conversion of several values, or of none": list`
    []byte("a", "b")   []byte()   []int(s...)
  `.map(valueOfDeclared),
  "`.(type)` outside a type switch": [
    valueOfDeclared("a.(type)"),
    ...list`
      switch b := a.(type); n {}   switch (a.(type)) {}   switch a.(type).b {}
    `.map(insideDeclared),
  ],
  "a value as a type": [
    ...list`switch a.(type) { case 1: }   switch a.(type) { case t.b.c: }`.map(
      insideDeclared,
    ),
    ...list`switch a.(type) { case &T: }   switch a.(type) { case n * T: }`.map(
      insideDeclared,
    ),
    ...list`t.b.c{}   T{}.b{}   struct{ a [2] }{}`.map(valueOfDeclared),
  ],
  "`...` in a receiver": list`func (r ...T) m() {}   func (...T) m() {}`.map(
    (line) => `${declared}${line}\n`,
  ),
  "`~` outside a constraint": list`~n   g[~int](n)`.map(valueOfDeclared),
};

export const snippets = [
  ...numbers.split(" ").map(value),
  ...escapes.flatMap((escape) => [value(`'${escape}'`), value(`"${escape}"`)]),
  ...literals.map(value),
  ...marks.map(value),
  ...forbidden,
  ...lines,
  ...[...statements, ...clauses, ...literalsInHeads].map(inside),
  ...[...generics, ...damaged, ...halfWritten].map(inside),
  ...expressions.map(value),
  ...[
    ...genericDeclarations,
    ...declarations,
    ...damagedAtTop,
    ...halfWrittenTop,
  ].map(atTop),
  ...odd,
  ...oddAtTop,
  ...packages,
  sound,
  ...Object.values(stricter).flat(),
];
