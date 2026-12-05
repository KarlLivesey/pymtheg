// macro-expanded macro_rules shadowing an earlier written macro_rules
macro_rules! foo { () => { 1 } }
macro_rules! gen { () => { macro_rules! foo { () => { 2 } } } }
gen!();
fn main() { let _: i32 = foo!(); }
