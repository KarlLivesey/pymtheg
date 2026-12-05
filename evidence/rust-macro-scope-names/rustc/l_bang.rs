// macro-expanded macro_rules named like a std macro, used after
macro_rules! gen { () => { macro_rules! assert_eq { ($a:expr, $b:expr) => { () } } } }
gen!();
fn main() { assert_eq!(1, 2); }
