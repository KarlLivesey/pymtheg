// The argument's type selects the one written `From` impl that applies.
struct One(u8);
impl From<u8> for One { fn from(n: u8) -> Self { One(n) } }
impl From<&str> for One { fn from(_s: &str) -> Self { One(0) } }
fn main() {
    let small: u8 = 1;
    let a = One::from(small);
    let b = One::from("a");
    assert_eq!((a.0, b.0), (1, 0));
}
