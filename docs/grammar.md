# Pymtheg grammar (current implementation)

Identifiers are ASCII, comments `//` through newline, strings JSON quoted,
integers arbitrary precision. Whitespace insignificant. Semicolons required.
Expression precedence: ||, &&, == !=, < <= > >=, << >>, + -, \* / %, unary ! -, postfix.
`Option<T>` is built in as the union `Some(T) | None`; a file that declares
its own `Option` uses that one.
`==` and `!=` compare a value with a variant of its type: `s == Planned`,
`m.get(k) == Some(v)`, `o != None`.
`Map<K, V>` is built in, with a String, Int, Nat or Bool key. `Map()` is the
empty map where a map type is known (`let m: Map<String, Nat> = Map();`);
`m.get(k)` is `Option<V>`, `m.insert(k, v)` and `m.remove(k)` give new maps,
and `m.size` is a Nat that `bound m <= N` limits. A method is called through
a record field too: `e.base.get(k)`.
`Set<T>` is built in, with String, Int, Nat or Bool elements. `Set()` is the
empty set where a set type is known; `s.has(x)` is a Bool, `s.insert(x)` and
`s.remove(x)` give new sets, and `s.size` is a Nat.
`/` and `%` are integer division and remainder (truncating, as in Rust and Go);
a divisor not shown to be nonzero is a checked finding (C010, C011).
`<<` and `>>` shift a Nat left or right by a Nat. `xs[i]` is a list's element
at a Nat position from 0, and `xs[a..b]` the elements from `a` up to `b`
(either bound may be left out); a position not shown to be within the list,
by a guard or a precondition such as `requires xs.count >= 2`, is a checked
finding (C013, C014), and running it fails.
Strings: `s.length` is a Nat counting Unicode code points, `a + b` joins
two Strings, and `<` `<=` `>` `>=` order Strings by code point.
On a String, `s.startsWith(t)`, `s.endsWith(t)` and `s.contains(t)`
are Bools, and `s.slice(from, to)` is the code points from `from` up to
`to`; bounds outside the String are checked as a list slice's are.
`xs + ys` joins two lists of one element type (`out = out + [x];` collects
results). A loop that only adds onto a local (`out = out + [x]`,
`n = n + 1`) leaves it a size bound for later loops: its size before plus
each run's addition times the iterations.
`x in xs` tests list membership. `all(x in xs, p)` and `any(x in xs, p)`
quantify over a list's elements, or over the indices below a Nat.
`T { a: 1, ..t }` is a copy of record `t` with `a` replaced, as in Rust.

```ebnf
project = { import | type | resource | op | rule | flow | machine | interface | impl } ;
import = 'import' string ';' ;
type = 'type' name [ '<' name { ',' name } '>' ] '=' ( '{' fields '}' | alias | variant { '|' variant } ) ';' ;
alias = builtinTypeRef | name '<' typeRef { ',' typeRef } '>' ;
variant = name [ '(' typeRef ')' ] ;
typeRef = name [ '<' typeRef { ',' typeRef } '>' ] ;
resource = 'resource' name '{' 'states' names ';' 'initial' name ';'
           'terminal' names ';' { name '->' name ';' } '}' ;
params = '(' [ [ 'take' | 'borrow' [ 'mut' ] ] name ':' typeRef { ',' ... } ] ')' ;
op = 'op' name [ '<' name { ',' name } '>' ] params '->' typeRef metadata ';' ;
rule = 'rule' name params '->' typeRef metadata '=' expr ';' ;
flow = 'flow' name params '->' typeRef metadata block [ 'on' 'cancel' block ] ;
metadata = { 'effects' '(' [ names ] ')' | 'cost' metric ('exact'|'upper') expr
           | 'overhead' metric ('exact'|'upper') expr | 'budget' metric '<=' expr
           | 'bound' name '<=' integer | 'requires' expr
           | 'ensures' expr | 'settles' name 'on' '(' names ')' | 'stable'
           | 'creates' 'result' | 'atomic' | 'timeout' expr | 'deadline' expr
           | protocol } ;
protocol = 'protocol' name '{' 'submit' name ';'
           { 'outcome' expr 'when' expr ';' } '}' ;
block = '{' { statement } '}' ;
statement = 'let' ['mut'] name [ ':' typeRef ] '=' expr ['?'] ';' | name '=' expr ';' | 'call' name '(' args ')' ['as' name] ';'
          | 'if' expr block [ 'else' block ]
          | 'match' expr '{' { name ['(' name ')'] '=>' block } [ '_' '=>' block ] '}'
          | 'for' name 'in' expr block | 'retry' expr 'on' name
            [ 'backoff' expr [ '..' expr ] ] [ 'within' expr ] block
          | 'parallel' [ 'for' name 'in' expr ]
            '{' { 'call' name '(' args ')' ['as' name] ';' } '}'
          | 'parallel' '{' { 'branch' block } '}'
          | 'send' name '(' expr ')' ';' | 'close' name ';'
          | 'recv' name 'as' name ';'
          | 'select' '{' { ( 'recv' name 'as' name | 'send' name '(' expr ')' ) '=>' block } '}'
          | 'while' expr [ 'bound' expr ] block
          | 'return' expr ';' | 'propagate' expr ';' | 'assert' expr ';'
          | 'own' name ':' name ';' | 'move' name ';'
          | 'transition' name '->' name ';' | 'unknown' string ';' ;
args = [ ['take'|'borrow' ['mut']] expr { ',' ... } ] ;
expr = integer | string | 'true' | 'false' | 'unit' | name | expr '.' name
     | expr '[' expr ']' | expr '[' [expr] '..' [expr] ']'
     | name '(' args ')' | name '{' fieldsValues [ ',' '..' expr ] '}'
     | '[' [args] ']'
     | '(' expr ')' | unary expr | expr binary expr | 'unknown' string
     | 'if' expr '{' expr '}' 'else' ( '{' expr '}' | ifExpr )
     | 'match' expr '{' arm { ',' arm } [','] '}' ;
arm = ( name ['(' name ')'] | '_' ) '=>' expr ;
interface = 'interface' name '{' { 'op' name params '->' typeRef metadata ';' } '}' ;
impl = 'impl' name 'for' name '{' { 'op' name params '->' typeRef metadata ';' } '}' ;
(* call recv.m(args): dispatch through recv's interface, or Type.m for a value of an implementing type *)
machine = 'machine' name [ '(' name ':' 'Nat' '=' integer { ',' ... } ')' ]
          '{' { state | event | invariant } '}' ;
state = 'state' name [ '[' size ']' ] ':'
        ('Bool'|'Int'|'Nat'|'Duration'|enum|record)
        ['in' bound '..' bound] '=' expr ';' ;  bound = integer | duration ;
clock = 'clock' duration [ 'when' expr ] ';' ;
timer = 'timer' name [ '[' size ']' ] 'upto' duration [ '=' expr ] ';' ;
duration = integer ('ms'|'s'|'min'|'h'|'d') ;   (* no space: 30min *)
event = [ 'fair' ] 'event' name [ binders ] 'when' expr
        '{' { [ name '.' ] name [ '[' expr ']' ] '=' expr ';' } '}' ;
invariant = 'invariant' name [ binders ] '=' expr ';' ;
eventually = 'eventually' name [ binders ] [ 'after' expr ] '=' expr ';' ;
binders = '(' name 'in' size { ',' ... } ')' ;  size = integer | name ;
machineExpr = ... | name '[' expr ']' | ('all'|'any') '(' name 'in' size ',' expr ')' ;
```

`for i in N` is a cardinality loop, not list iteration; `for i in list`
uses the list bound. Integer cardinality loops bind a Nat index; list loops bind an element. Bounded collection types and symbolic Nat
parameters use `bound parameter <= integer`, and a record parameter's Nat field
`bound c.max <= integer`. A callee's `ensures result.count <= E`
(or `result.field.count`) bounds loops over the value bound by `call … as x`.
An abstract op's `bound result <= N` sizes its List or Nat result; on a
`Result` it sizes the Ok payload, so `match x { Ok(items) => … }` bounds loops
over `items`. To size the Ok payload from the inputs, state it in a match:
`ensures match result { Ok(items) => items.count <= n, _ => true }`.
The `time` metric counts elapsed time in durations (`cost time upper 2s`,
`budget time <= 30s`); flows run their calls in sequence, so times add.
`timeout 5s` on an op is `cost time upper 5s` and its result must have a
`Timeout` outcome; `deadline 30s` on a flow is `budget time <= 30s`.
`retry N on Busy backoff 1s..30s { … }` waits 1s, doubling up to 30s,
before each later attempt; the waits count in `time` (exactly for a literal
N, at most N × cap otherwise).
`parallel { call a() as x; call b() as y; }` runs its calls at once and ends
when all have; results are used after the block, and no branch sees another's.
Branches may share a resource only by read borrow. `verify` explores every
order of the branches; a protocol call written in a branch takes its submit
and its answer as separate steps, interleaved with the other branches and the
machine, also from inside a flow the branch calls; `time` is the longest branch, other metrics add up.
`parallel for x in xs { call g(x) as r; }` calls g once per element (or index),
all at once; the list is read once, before any call. g returns Unit or
`Result<Unit, E>`, and r is Ok or the error of one failing call, after which
the remaining calls may be skipped or stopped (running their own cancellation
cleanup). `time` is one call's, other metrics are per element.
A protocol call in a `parallel for` is pending per element, as in a block.
`parallel { branch { … } branch { … } }` runs blocks of statements at once;
`verify` explores every order in which their steps interleave. A branch reads
the locals from before the block and keeps its own; it changes no outer local
and does not leave the flow. Branches share values through a channel:
`let q: Channel<T> = channel(4);` is a queue of at most 4 values (values, not
resources), used only inside branch blocks. `send q(v);` waits while it is
full, `close q;` ends it, and `for x in q { … }` receives until it is closed
and drained. `recv q as x;` takes one value: `x` is `Some(v)`, or `None` once
`q` is closed and drained. `select { recv a as x => { … } send b(v) => { … } }`
waits until one arm can go on and runs one such arm. Misuse is C015. A deadlock (every branch left waiting), a send after
close and a second close are violations. A receiving loop's work is bounded by the values
the block's branches send on the channel; a block's `time` is the sum of its
branches, since one may wait for another. Scaffolds emit channels as each
target's own bounded queue, with branches run at once: TypeScript async
functions, Go goroutines and buffered `chan`s, Rust scoped threads (a branch
calling a suspending operation is not emitted in Rust).
`within 15min` starts no attempt once 15min have passed: the retry then takes
at most 15min plus one attempt, and checking explores stopping at any attempt.
An op with any `cost` line costs 0 in the metrics it does not name. `if` and `match` are also expressions that choose a value; every branch
has one type and a match expression must handle every outcome. Neither may
choose or unpack an owned resource (O007); use the statement forms.
`while c bound N { … }` repeats while `c` holds. Its work is N iterations;
without `bound` it is unresolved, never a pass. Behaviour reports a
violation when the loop needs more than N iterations.
`let mut x = e;` declares a local that `x = e;` may replace with a value of
the same type; other locals and parameters stay immutable, and a second
`let` of the same name is still N001.
`let v = r?;` binds the Ok payload of a Result, or leaves the flow with
the error. `?` and `propagate` may pass an error into a wider error union
that has every one of its outcomes with the same payload; in a match arm
that cannot be Ok, `propagate r` passes only the error on.
A last `_ =>` arm handles every outcome no other arm names; it binds
nothing, so it cannot cover a variant carrying an owned resource.
Result errors are a named union;
Ok carries its success payload. Unit is `unit`. No implicit exceptions.
`type Id = String;` and `type Bytes = List<Nat>;` are transparent aliases: every
use has the target type, and contracts expand them. A bare user name
(`type A = B;`) is still a one-variant union; a warning says so when `B` is
also a declared type.
`type U32 = Nat in 0..4294967295;` names a range of an Int or Nat. Its
arithmetic with the same range or a literal keeps the range; a ranged value
widens to its base type freely, and is converted from another value with a
typed let (`let v: U32 = n;`). Each such result and conversion must stay in
the range: one that leaves it is a checked finding (C016), and one not shown
to stay in it, by a guard or precondition, is C017. Running one that leaves
its range fails there, before any later step. TypeScript, Rust and Go
scaffolds check it the same way.
`type Page<T> = { items: List<T>, next: Nat };` declares a generic record or
union; every use names its arguments (`Page<Nat>`). A record value takes its
arguments from the expected type or from its fields. An abstract operation may
be generic, `op first<T>(xs: List<T>) -> Maybe<T>;`: each call infers its type
arguments from its arguments, and a type argument cannot hold a resource.
Flows and rules take type parameters as operations do (`flow keep<T>(x: T) -> T`);
each call infers them from its arguments. Inside, a type parameter's values
can be passed, returned, kept in lists and records and compared with `==`,
nothing more; a generic flow is tried or verified through a flow that calls
it. Tuples are not built in: use a record with named fields.
Effects are qualified service tokens such as `remote.Payments` or `state.file`.
Resource parameters use `take f: File`; initial state is the resource's initial
state. `settles f on (Ok, ParseError, Cancelled)` is a trusted abstract contract.
Machine event guards and assignment RHSs use pre-state values; unassigned
variables keep their values. Enabled events are nondeterministic. Deadlock
stutters explicitly. Out-of-domain assignments are model errors,
not silently disabled events. Bounds must be supplied by the author.

Machine parameters are fixed sizes (`machine Pool(workers: Nat = 3)`).
`state busy[workers]: Bool = false;` holds one element per index 0..size-1.
`event start(w in workers)` is one event per index; `invariant ok(a in n)`
must hold for every index; `all(o in n, e)`/`any(o in n, e)` are bounded
quantifiers. Indices must be fixed by binders and parameters, not by state.
Checking expands the machine (at most 4,096 states, event instances and
invariant terms) and reports a larger one as unsupported.
A machine may read and assign another machine's state as `M.s`. Checking it
composes it with every machine it reaches: their states, events and rules are
merged (named `M.s`, `M.e`, `M.rule`) and the events interleave. A machine
that another machine composes needs no rules of its own.
Machine state may also be an enum (a union whose variants carry no data,
compared and assigned by variant name) or a record whose fields are Bool,
Int, Nat or enums; its numeric fields share the state's `in` range. Read a
field as `r.a`, assign one as `r.a = e;` or the whole record with a record
literal. Records are compared field by field.
A machine `List` of Bool, Int, Nat or enum values declares its most elements:
`state waiting: List<Nat> in 0..7 max 4 = [];` (`in` ranges its elements). It
is read as `waiting.count` and `x in waiting`, and changed only by
`waiting = waiting + [x];` and `waiting = waiting[1..];`. Checking covers every
list up to that length, and checks that an append is not reached when it is
full or a removal when it is empty; where the event's guard rules that out at
every length, whatever the elements, it is established before any search.
Larger lists are not checked. An `x in w` guard on an append is copied into
each of its instances; a machine whose checked model would be longer than the
longest string Node holds is refused, naming that length.

A machine with `clock 5min;` counts time in whole clock steps (a duration
that is not a whole number of steps is refused). Time passes by an implicit
fair `clock tick` event, enabled while the clock's `when` guard holds, which
advances every `timer` by one step; events take no time. A timer `upto B`
stands for "more than B" after B, so it may only be compared with durations
up to B or reset to one. `Duration` state (for example a backoff delay) takes
`+`, `-`, `* Nat`, comparisons and `min`/`max`. `Duration` is also an
ordinary type for parameters, results and fields (literals such as `30s`).
`eventually done after p = q;` says that whenever p holds, q holds then or
later (without `after`, from the start); with binders it is one rule per
index. `verify` decides it on the complete state graph, assuming progress
(while an event is enabled one happens) and weak fairness only for events
marked `fair`. A failure is a replayed run that stops or loops fairly without
q; a trigger that is never reached, an unfinished search or `simulate` leaves
the rule unresolved.

`creates result` marks fresh direct/Result-wrapped owned resources from an abstract
operation; a created `List<R>` (with `bound result <= N`) is settled element by
element, like an owned `List<R>` parameter. A protocol links an abstract operation to an ordinary finite machine.
Its submit event occurs at the call; other machine events interleave, including
beyond cancellation/return. Enabled outcome guards permit response observation in
a separate step. Outcome guards and values read the machine state and the
call's arguments (a parameter may not share a state variable's name). A `take`
argument goes to the operation at the submit and is settled by its `settles`
contract for the answer's outcome; with `creates result`, `_` in an outcome's
value is the fresh resource it creates (`outcome Ok(_) when free > 0;`). One
shared instance per referenced machine. Protocol machine state is not visible to normal flow bodies.

`fmt` normalises indentation, trailing whitespace and line endings to LF. It
preserves tokens and comment text and retains at most one blank line between
source lines. It rejects syntax errors rather than rewriting recovery holes.
It does not reorder the AST; some spacing inside lines remains as authored.

An abstract operation with external service effects requires either a linked
protocol or the explicit `atomic` metadata before behavioural lowering. `atomic`
is a recorded modelling assumption, never an established implementation fact.
Resource handle creation/settlement contracts are the documented local exception.
