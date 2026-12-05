// glob import + macro-generated item of the same name
mod m { pub struct Foo; }
macro_rules! gen { () => { pub struct Foo; } }
use m::*;
gen!();
fn main() { let _ = Foo; }
