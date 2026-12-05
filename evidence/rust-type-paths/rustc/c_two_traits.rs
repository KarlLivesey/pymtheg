// Two traits in scope give `Buffer` an associated `make`: E0034.
struct Buffer;
mod a { pub trait Make { fn make() -> Self; } }
mod b { pub trait Build { fn make() -> Self; } }
use a::Make;
use b::Build;
impl Make for Buffer { fn make() -> Self { Buffer } }
impl Build for Buffer { fn make() -> Self { Buffer } }
fn main() { let _ = Buffer::make(); }
