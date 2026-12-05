// A derive and a written impl of `Default` for one type: E0119.
#[derive(Default)]
struct Cfg;
impl Default for Cfg { fn default() -> Self { Cfg } }
fn main() { let _ = Cfg::default(); }
