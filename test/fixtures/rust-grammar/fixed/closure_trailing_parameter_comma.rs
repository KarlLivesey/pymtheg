// edition 2024. A closure parameter list can have a trailing comma.
fn one() -> usize { 1 }

pub fn f() -> usize {
    (|x: usize,| x + one())(3)
}
