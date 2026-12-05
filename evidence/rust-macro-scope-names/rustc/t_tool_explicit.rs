// a written `mod rustfmt` shadows the tool: the attribute becomes a path to it
#[allow(dead_code)]
mod rustfmt { }
#[rustfmt::skip]
fn f() {}
fn main() { f() }
