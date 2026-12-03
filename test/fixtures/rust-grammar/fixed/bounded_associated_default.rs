// edition 2024. nightly: an associated type default with a bound.
#![feature(associated_type_defaults)]

pub trait Bound {}
pub struct Value;
impl Bound for Value {}

pub trait Defaults {
    type Member: Bound = Value;
}
