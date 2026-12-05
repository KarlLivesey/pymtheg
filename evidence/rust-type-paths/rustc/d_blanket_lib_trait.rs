// A trait in scope with a blanket impl for every type also supplies `make`: E0034.
struct Buffer;
mod a { pub trait Make { fn make() -> Self; } }
mod lib { pub trait Any2 { fn make() -> Self where Self: Sized { unimplemented!() } } impl<T> Any2 for T {} }
use a::Make;
use lib::Any2;
impl Make for Buffer { fn make() -> Self { Buffer } }
fn main() { let _ = Buffer::make(); }
