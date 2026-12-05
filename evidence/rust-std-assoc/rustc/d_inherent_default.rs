// An inherent `default` wins over the derived trait's.
#[derive(Default, Debug, PartialEq)]
struct Cfg(u8);
impl Cfg { fn default() -> Self { Cfg(7) } }
fn main() { assert_eq!(Cfg::default(), Cfg(7)); }
