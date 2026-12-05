// A trait that is not in scope is not searched: E0599.
struct Buffer;
mod a { pub trait Make { fn make() -> Self; } impl Make for super::Buffer { fn make() -> Self { super::Buffer } } }
fn main() { let _ = Buffer::make(); }
