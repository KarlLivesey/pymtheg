// use head supplied by a glob, while a macro generates a module of the same name
mod m { pub mod a { pub struct X; } }
use m::*;
macro_rules! gen { () => { mod a { pub struct X(pub u8); } } }
gen!();
use a::X;
fn main() { let _ = X(1); }
