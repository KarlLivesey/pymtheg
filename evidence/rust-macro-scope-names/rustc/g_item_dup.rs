// own item + macro-generated item of the same name, same module
macro_rules! gen { () => { pub struct Foo; } }
gen!();
pub struct Foo;
fn main() { let _ = Foo; }
