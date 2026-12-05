// A block item between them makes the inner `let x` a constant pattern again
// (refutable: E0005), so the parser refuses the shortcut there.
fn f() -> u8 {
    let mut x = 1u8;
    x += 1;
    {
        #[allow(non_upper_case_globals)]
        const x: u8 = 2;
        let x = 3u8;
        x
    }
}
fn main() { let _ = f(); }
