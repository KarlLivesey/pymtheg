// edition 2024. Patch 0015 (C-112): attribute on a later element of a tuple expression (zerovec, sqlx `match (…)` shape)
pub fn f(v: Option<u8>) -> (u8, u8) {
    (
        1,
        #[allow(clippy::unwrap_used)]
        v.unwrap(),
    )
}
