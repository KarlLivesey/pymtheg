// explicit use + macro-generated item of the same name
mod m { pub struct Foo; }
macro_rules! gen { () => { pub struct Foo; } }
use m::Foo;
gen!();
fn main() { let _ = Foo; }
