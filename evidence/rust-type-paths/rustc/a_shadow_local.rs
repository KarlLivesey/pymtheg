// A plain `let x` written where `x` already means a `mut` local is a new
// binding: rustc finds the local before any item, even a macro-made unit struct.
macro_rules! gen { () => { #[allow(non_camel_case_types, dead_code)] struct y; } }
gen!();
fn f() -> u8 {
    let mut x = 1u8;
    x += 1;
    let x = x + 1;
    x
}
fn main() { let _ = f(); }
