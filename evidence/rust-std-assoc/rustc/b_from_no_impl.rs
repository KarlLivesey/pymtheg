// No impl applies to a `u16` argument: E0277 (the call stays withheld).
struct One(u8);
impl From<u8> for One { fn from(n: u8) -> Self { One(n) } }
impl From<&str> for One { fn from(_s: &str) -> Self { One(0) } }
fn main() { let wide: u16 = 1; let _ = One::from(wide); }
