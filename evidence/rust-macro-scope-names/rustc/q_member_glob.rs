// `use n::Foo` where n has a glob providing Foo and a macro generating Foo
mod m { pub struct Foo; }
mod n {
    pub use super::m::*;
    macro_rules! gen { () => { pub struct Foo(pub u8); } }
    gen!();
}
use n::Foo;
fn main() { let _ = Foo(1); }
